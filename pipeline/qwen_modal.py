#!/usr/bin/env python3
"""Qwen-Image-2512 image provider (own Modal API, hacker-sk/qwen-image-modal) for the Hindi renderer.

run_hindi.py calls install(render_hindi), which registers the provider name 'qwenmodal' in render_hindi.PROVIDERS. It is used only when the
image order (HINDI_IMAGE_ORDER, set from IMAGE_PROVIDER_ORDER by pipeline/run_shorts.py) names it. shorts.yml puts it FIRST by default.

The API: POST <QWEN_API_URL>/generate with the header Authorization: Bearer <QWEN_API_TOKEN> and response_format "png" (the answer is the
raw PNG). The Modal app follows its saved LoRA selection (set once with the lora-setup workflow of the qwen-image-modal repo): Toon-Tacular
style LoRA + Lightning speed LoRA, which needs 8 steps and guidance 1.0 (the API refuses anything else with a Lightning LoRA active).

Environment:
  QWEN_API_URL        required. Endpoint, e.g. https://<workspace>--qwen-image-2512-lora-api-api.us-east.modal.run (no trailing /generate)
  QWEN_API_TOKEN      required. Same value as API_TOKEN in the Modal secret qwen-api-secret
  QWEN_PROMPT_PREFIX  optional. LoRA trigger word put in front of every prompt (default 't00n' = Toon-Tacular). Set it to '-' for none.
  QWEN_STEPS          optional, default 8 (Lightning). Use 30-50 only when the saved selection has no Lightning LoRA.
  QWEN_CFG            optional, default 1.0 (Lightning). Use 4.0 with no Lightning LoRA.
  QWEN_LORA           optional. 'saved' (default, follow the saved selection) or 'off' (no LoRA at all, send lora_enabled false).
  QWEN_TRIES          optional, default 4 tries per picture (the first request of a cold container waits for the GPU and the model load).
  QWEN_TIMEOUT        optional, seconds to wait for one answer, default 900.

One request at a time (the Modal GPU runs one picture at a time anyway). A cold start (about 45 s plus the model load) is paid once per run.
"""
import io
import math
import os
import random
import threading
import time

import requests
from PIL import Image

NAME = 'qwenmodal'
# the sizes the API accepts (name -> width, height), see config.RESOLUTIONS in the qwen-image-modal repo
PRESETS = {'square': (1328, 1328), 'landscape': (1664, 928), 'portrait': (928, 1664), 'landscape_4_3': (1472, 1104),
           'portrait_3_4': (1104, 1472), 'landscape_3_2': (1584, 1056), 'portrait_2_3': (1056, 1584)}
MAX_PROMPT = 4000      # the API's own limit (MAX_PROMPT_CHARS)

_lock = threading.Semaphore(1)
_rh = None
_dead = False          # the API is not set up or refused our token: skip it quietly for the rest of the run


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


def _with_prefix(text):
    prefix = _env('QWEN_PROMPT_PREFIX', 't00n')
    if prefix and prefix != '-' and not text.lower().startswith(prefix.lower()):
        text = prefix + ', ' + text
    if len(text) > MAX_PROMPT:
        log('warning: the prompt is %d characters, the API takes %d, the end is cut' % (len(text), MAX_PROMPT))
        text = text[:MAX_PROMPT]
    return text


def img_qwenmodal(prompt, **_):
    global _dead
    base = _env('QWEN_API_URL').rstrip('/')
    token = _env('QWEN_API_TOKEN')
    if _dead:
        raise RuntimeError('Qwen Modal API is switched off for this run (see the first [qwenmodal] message)')
    if not base or not token:
        _dead = True
        raise RuntimeError('Qwen Modal API not set up (QWEN_API_URL and QWEN_API_TOKEN secrets are missing)')
    if base.endswith('/generate'):
        base = base[:-len('/generate')]
    gw, gh = getattr(_rh, 'GEN_W', 1024), getattr(_rh, 'GEN_H', 1024)
    body = {'prompt': _with_prefix(_text(prompt)), 'size': preset_for(gw, gh), 'num_inference_steps': _int_env('QWEN_STEPS', 8),
            'guidance_scale': _float_env('QWEN_CFG', 1.0), 'seed': random.randint(0, 2147483646), 'response_format': 'png'}
    if _env('QWEN_LORA', 'saved').lower() == 'off':
        body['lora_enabled'] = False
    headers = {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Accept': 'image/png'}
    tries = max(1, _int_env('QWEN_TRIES', 4))
    timeout = _int_env('QWEN_TIMEOUT', 900)
    last = ''
    with _lock:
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
                log('made a picture (%s, %d steps, %.0f s, X-LoRA %s)' % (body['size'], body['num_inference_steps'], time.time() - t0,
                                                                          r.headers.get('X-LoRA', '?')))
                return im.convert('RGB')
            text = (r.text or '')[:200].replace('\n', ' ')
            last = 'HTTP %d: %s' % (r.status_code, text)
            if r.status_code in (401, 403):
                _dead = True
                raise RuntimeError('Qwen Modal API refused the token (' + last + '). Check the QWEN_API_TOKEN secret.')
            if r.status_code in (404, 422):
                # a wrong address, or a request the API refuses (e.g. steps/guidance that do not fit the active LoRA): retrying cannot help
                raise RuntimeError('Qwen Modal API refused the request (' + last + ')')
            log('try %d/%d: %s' % (n, tries, last))
            time.sleep(min(60, 10 * n))
    raise RuntimeError('Qwen Modal API gave no picture after %d tries (%s)' % (tries, last))


def install(rh):
    global _rh
    _rh = rh
    rh.PROVIDERS[NAME] = img_qwenmodal
    log('provider "%s" installed (%s, %s steps, guidance %s, prefix "%s", %s)' % (
        NAME, _env('QWEN_API_URL') or 'QWEN_API_URL not set', _int_env('QWEN_STEPS', 8), _float_env('QWEN_CFG', 1.0),
        _env('QWEN_PROMPT_PREFIX', 't00n'), 'LoRA off' if _env('QWEN_LORA', 'saved').lower() == 'off' else 'saved LoRA selection'))
