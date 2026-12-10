#!/usr/bin/env python3
"""Qwen-Image-2512 image provider (own Modal API, hacker-sk/qwen-image-modal) for the Hindi renderer.

run_hindi.py calls install(render_hindi), which registers the provider name 'qwenmodal' in render_hindi.PROVIDERS. It is used only when the
image order (HINDI_IMAGE_ORDER, set from IMAGE_PROVIDER_ORDER by pipeline/run_shorts.py) names it. shorts.yml puts it FIRST by default.

The API: POST <QWEN_API_URL>/generate with the header Authorization: Bearer <QWEN_API_TOKEN> and response_format "png" (the answer is the
raw PNG).

MODES (pipeline/qwen_settings.json, committed in the repo; change "mode" there with a small commit, or set the env QWEN_MODE). The chosen mode
decides the LoRA, steps, guidance and trigger prefix and OVERRIDES the older env values below:
  quality  base model with NO LoRA, 30 steps, guidance 4.0 (about 48 s and $0.04 per picture): the richest pictures, real negative prompt
  fast     Lightning 8-step speed LoRA ALONE (the saved style LoRA is not used), 8 steps, guidance 1.0 (about 7 s and $0.01 per picture)
  toon     the saved LoRA selection (Toon-Tacular + Lightning), 8 steps, guidance 1.0, trigger 't00n' (the 90s TV cartoon look)
With no settings file (or an unknown mode) the env values are used.

PREFETCH (Shorts Batch only, pipeline/qwen_prefetch.py + pipeline/qwen_cache.py): when QWEN_CACHE_DIR is set, a worker makes the pictures of
every batch reel ahead of time while the reels are voiced and assembled, so the GPU never waits for the video work. Before calling the API this
provider looks for the same request (same text, size, steps, guidance, LoRA) in that cache and waits for it while the worker is making it.
Without QWEN_CACHE_DIR (every normal run) nothing changes. build_body() and request() are shared with the worker, so both send the same.

Environment:
  QWEN_API_URL        required. Endpoint, e.g. https://<workspace>--qwen-image-2512-lora-api-api.us-east.modal.run (no trailing /generate)
  QWEN_API_TOKEN      required. Same value as API_TOKEN in the Modal secret qwen-api-secret
  QWEN_MODE           optional. A mode name from the settings file.
  QWEN_PROMPT_PREFIX  env fallback (no mode): LoRA trigger word put in front of every prompt (default 't00n'). '-' for none.
  QWEN_STEPS / QWEN_CFG  env fallback (no mode): default 8 / 1.0 (Lightning). Use 30-50 steps and 4.0 with no Lightning LoRA.
  QWEN_LORA           env fallback (no mode): 'saved' (default, the saved selection), 'off' (no LoRA) or 'speed' (Lightning alone).
  QWEN_SPEED_REPO     optional, the Lightning repo for 'speed' (default lightx2v/Qwen-Image-2512-Lightning, installed by the lora-setup workflow).
  QWEN_TRIES          optional, default 4 tries per picture (the first request of a cold container waits for the GPU and the model load).
  QWEN_TIMEOUT        optional, seconds to wait for one answer, default 900.
  QWEN_CACHE_DIR      optional, set by the Shorts Batch workflow only: the prefetch cache folder (see PREFETCH).

One request at a time per process (the Modal GPU runs one picture at a time anyway).
The text really sent is kept in image_fields._SENT, so the run-debug-scenes json of every scene shows it as sent_text.
"""
import io
import json
import math
import os
import random
import threading
import time

import requests
from PIL import Image

NAME = 'qwenmodal'
HERE = os.path.dirname(os.path.abspath(__file__))
SETTINGS_FILE = os.path.join(HERE, 'qwen_settings.json')
SPEED_REPO = 'lightx2v/Qwen-Image-2512-Lightning'
# the sizes the API accepts (name -> width, height), see config.RESOLUTIONS in the qwen-image-modal repo
PRESETS = {'square': (1328, 1328), 'landscape': (1664, 928), 'portrait': (928, 1664), 'landscape_4_3': (1472, 1104),
           'portrait_3_4': (1104, 1472), 'landscape_3_2': (1584, 1056), 'portrait_2_3': (1056, 1584)}
MAX_PROMPT = 4000      # the API's own limit (MAX_PROMPT_CHARS)

_lock = threading.Semaphore(1)
_rh = None
_dead = False          # the API is not set up or refused our token: skip it quietly for the rest of the run


class Refused(RuntimeError):
    """The API cannot be used at all (not set up, token refused): no later request can work either."""


def log(*a):
    print('[qwenmodal]', *a, flush=True)


def _env(name, default=''):
    return (os.environ.get(name) or default).strip()


def _int_env(name, default):
    try:
        return int(float(_env(name) or default))
    except ValueError:
        return default


def _float_env(name, default):
    try:
        return float(_env(name) or default)
    except ValueError:
        return default


def mode_settings():
    """(mode name, settings dict) from pipeline/qwen_settings.json, or ('', {}) when there is no usable mode."""
    try:
        with open(SETTINGS_FILE, encoding='utf-8') as fh:
            data = json.load(fh)
        name = _env('QWEN_MODE') or str(data.get('mode') or '').strip()
        m = (data.get('modes') or {}).get(name)
        if isinstance(m, dict):
            return name, m
    except Exception:  # noqa
        pass
    return '', {}


def effective():
    """The settings of this run: mode first, then the env values."""
    name, m = mode_settings()
    prefix = m['prefix'] if 'prefix' in m else _env('QWEN_PROMPT_PREFIX', 't00n')
    if prefix == '-':
        prefix = ''
    try:
        steps = int(m['steps']) if 'steps' in m else _int_env('QWEN_STEPS', 8)
        cfg = float(m['cfg']) if 'cfg' in m else _float_env('QWEN_CFG', 1.0)
    except (TypeError, ValueError):
        steps, cfg = _int_env('QWEN_STEPS', 8), _float_env('QWEN_CFG', 1.0)
    lora = str(m.get('lora') or _env('QWEN_LORA', 'saved')).lower()
    return {'mode': name or 'env', 'prefix': str(prefix).strip(), 'steps': steps, 'cfg': cfg, 'lora': lora,
            'speed_repo': str(m.get('speed_repo') or _env('QWEN_SPEED_REPO', SPEED_REPO))}


def preset_for(gw, gh):
    """The API size whose shape is closest to the shape the renderer asks for."""
    r = math.log(float(gw or 1024) / float(gh or 1024))
    return min(PRESETS, key=lambda k: abs(math.log(PRESETS[k][0] / PRESETS[k][1]) - r))


def _text(prompt):
    """The prompt as one text: a plain string stays as it is, scene fields (dict) are merged the way the other providers do it."""
    if isinstance(prompt, dict):
        from pipeline import image_fields as IF
        return IF.merge(IF.clean(prompt))
    return str(prompt or '')


def _with_prefix(text, prefix):
    if prefix and not text.lower().startswith(prefix.lower()):
        text = prefix + ', ' + text
    if len(text) > MAX_PROMPT:
        log('warning: the prompt is %d characters, the API takes %d, the end is cut' % (len(text), MAX_PROMPT))
        text = text[:MAX_PROMPT]
    return text


def _keep_sent(prompt, text):
    """Remember the text really sent for this scene, so the debug json (work/debug/scenes/NN.json) shows it as sent_text."""
    sn = getattr(prompt, 'scene_no', None)
    if not sn:
        return
    try:
        from pipeline import image_fields as IF
        IF._SENT[sn] = {'text': text, 'refs': [], 'detail': []}
    except Exception:  # noqa
        pass


def build_body(text, gw, gh):
    """(request body, settings) for one picture: the same in the renderer and in the prefetch worker."""
    s = effective()
    body = {'prompt': _with_prefix(text, s['prefix']), 'size': preset_for(gw, gh), 'num_inference_steps': s['steps'],
            'guidance_scale': s['cfg'], 'seed': random.randint(0, 2147483646), 'response_format': 'png'}
    if s['lora'] == 'off':
        body['lora_enabled'] = False
    elif s['lora'] == 'speed':
        body.update({'lora_enabled': True, 'lora_repo_id': s['speed_repo'], 'lora_strength': 1.0})
    return body, s


def request(body, s):
    """One picture from the API (PIL RGB). Raises Refused when the API cannot be used at all, RuntimeError on other failures."""
    base = _env('QWEN_API_URL').rstrip('/')
    token = _env('QWEN_API_TOKEN')
    if not base or not token:
        raise Refused('Qwen Modal API not set up (QWEN_API_URL and QWEN_API_TOKEN secrets are missing)')
    if base.endswith('/generate'):
        base = base[:-len('/generate')]
    headers = {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Accept': 'image/png'}
    tries = max(1, _int_env('QWEN_TRIES', 4))
    timeout = _int_env('QWEN_TIMEOUT', 900)
    last = ''
    for n in range(1, tries + 1):
        t0 = time.time()
        try:
            r = requests.post(base + '/generate', headers=headers, json=body, timeout=(30, timeout))
        except requests.RequestException as e:
            last = 'network problem: ' + str(e)[:150]
            log('try %d/%d: %s' % (n, tries, last))
            time.sleep(min(60, 10 * n))
            continue
        ctype = (r.headers.get('content-type') or '').lower()
        if r.status_code == 200 and 'image' in ctype:
            im = Image.open(io.BytesIO(r.content))
            im.load()
            log('made a picture (mode %s, %s, %d steps, guidance %s, %.0f s, X-LoRA %s)' % (
                s['mode'], body['size'], body['num_inference_steps'], body['guidance_scale'], time.time() - t0, r.headers.get('X-LoRA', '?')))
            return im.convert('RGB')
        text = (r.text or '')[:200].replace('\n', ' ')
        last = 'HTTP %d: %s' % (r.status_code, text)
        if r.status_code in (401, 403):
            raise Refused('Qwen Modal API refused the token (' + last + '). Check the QWEN_API_TOKEN secret.')
        if r.status_code in (404, 422):
            # a wrong address, or a request the API refuses (e.g. steps/guidance that do not fit the active LoRA, or a LoRA that is not installed):
            # retrying cannot help
            raise RuntimeError('Qwen Modal API refused the request in mode ' + s['mode'] + ' (' + last + ')')
        log('try %d/%d: %s' % (n, tries, last))
        time.sleep(min(60, 10 * n))
    raise RuntimeError('Qwen Modal API gave no picture after %d tries (%s)' % (tries, last))


def img_qwenmodal(prompt, **_):
    global _dead
    if _dead:
        raise RuntimeError('Qwen Modal API is switched off for this run (see the first [qwenmodal] message)')
    gw, gh = getattr(_rh, 'GEN_W', 1024), getattr(_rh, 'GEN_H', 1024)
    body, s = build_body(_text(prompt), gw, gh)
    _keep_sent(prompt, body['prompt'])
    try:
        from pipeline import qwen_cache
        hit = qwen_cache.lookup(body, log)
        if hit is not None:
            return hit
    except Exception as e:  # noqa
        log('prefetch cache not used: ' + str(e)[:150])
    with _lock:
        try:
            return request(body, s)
        except Refused:
            _dead = True
            raise


def install(rh):
    global _rh
    _rh = rh
    rh.PROVIDERS[NAME] = img_qwenmodal
    s = effective()
    log('provider "%s" installed (%s, mode %s: %d steps, guidance %s, LoRA %s, prefix "%s")' % (
        NAME, _env('QWEN_API_URL') or 'QWEN_API_URL not set', s['mode'], s['steps'], s['cfg'], s['lora'], s['prefix']))
