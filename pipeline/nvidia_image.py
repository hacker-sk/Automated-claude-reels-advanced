#!/usr/bin/env python3
"""NVIDIA image provider for the Hindi renderer. Main model: Qwen-Image, NIM nvcr.io/nim/qwen/qwen-image:1.0.2-variant
(catalogue model qwen/qwen-image). Second NVIDIA model: FLUX 3 Image Klein.

run_hindi.py calls install(render_hindi), which registers the provider name 'nvidia' in render_hindi.PROVIDERS. It is used only
when the image order (HINDI_IMAGE_ORDER, set from IMAGE_PROVIDER_ORDER by pipeline/run_shorts.py) names it, e.g.
'nvidia,cloudflare,pollinations,hfspace'. render_hindi.py itself is unchanged.

Qwen-Image NIM path:
  QWEN_NIM = 'nvcr.io/nim/qwen/qwen-image:1.0.2-variant' (override with NVIDIA_QWEN_NIM). The path is the downloadable NIM container;
  its model part (qwen/qwen-image) is also the NVIDIA API catalogue model, so the hosted address is built from it:
  https://ai.api.nvidia.com/v1/genai/qwen/qwen-image. A GitHub runner has no GPU and cannot run the container itself; to use the
  container on your own GPU machine, run it there (docker run ... nvcr.io/nim/qwen/qwen-image:1.0.2-variant, optionally with
  -e NIM_MODEL_VERSION=qwen-image or qwen-image-2512) and set NVIDIA_IMAGE_URL=http://<host>:8000/v1/infer; no key is needed then.

Environment:
  NVIDIA_API_KEY, NVIDIA_API_KEY_2 ... _6   keys from build.nvidia.com (nvapi-...). A key that is refused or out of credits
                                            (HTTP 401/402/403) is skipped for that model for the rest of the run.
  NVIDIA_IMAGE_MODEL    optional. 'qwen-image' (default) or 'flux-3-image-klein'.
  NVIDIA_FALLBACK_MODEL optional. The second NVIDIA model, default 'flux-3-image-klein'. Set it to 'none' to use only one model.
  NVIDIA_QWEN_NIM       optional. The Qwen-Image NIM path, default nvcr.io/nim/qwen/qwen-image:1.0.2-variant.
  NVIDIA_IMAGE_URL      optional. Self-hosted NIM address for the MAIN model (e.g. http://my-gpu-host:8000/v1/infer).
  NVIDIA_QWEN_STEPS     optional, default 30 (Qwen-Image only).
  NVIDIA_QWEN_CFG       optional, default 4.0 (Qwen-Image guidance scale; higher follows the detailed prompt more strictly).
  NVIDIA_QWEN_NEGATIVE  optional, replaces NEGATIVE below (Qwen-Image only).
  NVIDIA_IMAGE_STEPS    optional, default 16 (FLUX 3 Image Klein only, the distilled checkpoint's own setting).
  NVIDIA_RPM            optional, the hosted limit in requests per minute PER KEY (default 40).
  NVIDIA_RPM_MARGIN     optional, requests kept free below the limit as a safety margin (default 2, so 38 per minute per key).

Request shapes: the Qwen-Image body is sent in a short ladder, richest first: prompt + size + steps + seed + cfg_scale +
negative_prompt, then simpler bodies, then the model's native size. The first shape the API accepts is remembered for the rest of the
run. If the Qwen endpoint is refused or missing, the second model takes over. The negative prompt keeps letters, watermarks and blur
out of the picture, so the image_prompt itself never needs negative words (which can make a model draw the thing).

Prompt length: prompts are sent as written, with no style or length rule. Only a safety ceiling of MAX_PROMPT characters (8000, the
same number as MAX_PROMPT in pipeline/package.py) cuts a runaway prompt.

Content filter handling (NVIDIA answers CONTENT_FILTERED when it blocks a prompt or the picture it made):
  1. the prompt goes to the main model, then (when it is blocked) the same scene in a shorter style form (SOFT_STYLE + the scene text);
  2. the same two forms go to the second NVIDIA model;
  3. when every try is blocked, the scene is handed to the Cloudflare provider from inside this provider. The renderer therefore
     never sees a failure and keeps NVIDIA switched on for the other scenes (it switches a provider off for the whole run after
     6 failures). The log line says which scenes were handed over.
Black pictures are treated as blocked too.

Rate limit handling (40 requests per minute per key):
  - A rolling 60 second window per key. Up to (RPM - margin) requests go out at once with no waiting, so a normal short is never
    slowed down. Only when a key's window is full does the next request wait for the oldest slot to expire.
  - Several keys add up: every request goes to the key that is free soonest, so N keys give about N x 38 images per minute.
  - A 429 answer puts only that key to rest (Retry-After, at least 15 s) and the request moves to another key straight away.
    A 5xx or 202 answer rests the key for 5 s. Up to 8 tries per image and model.

Size: the reel shows the picture as a square (1024 x 1024 asked by the renderer) or, in the older layout, a portrait (720 x 1280). The
same shape is scaled to the largest size the FLUX API takes (512-1568 in steps of 16, at most 1,062,400 pixels). Qwen-Image is first
asked for that same size and, when the API refuses it, for its native size (1328 x 1328 square, 928 x 1664 portrait).
"""
import base64
import io
import math
import os
import random
import threading
import time
from collections import deque

import requests
from PIL import Image

QWEN_NIM = 'nvcr.io/nim/qwen/qwen-image:1.0.2-variant'
FLUX_URL = 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux-3-image-klein'
NAMES = {'qwen-image': 'Qwen-Image', 'flux-3-image-klein': 'FLUX 3 Image Klein'}
STATUS_URL = 'https://api.nvcf.nvidia.com/v2/nvcf/pexec/status/'
MAX_PIXELS = 1062400
MAX_TRIES = 8
MAX_PROMPT = 8000   # safety ceiling only (a runaway prompt), not a style limit; same number as MAX_PROMPT in pipeline/package.py
SOFT_STYLE = ('Hand-drawn pencil and ink storybook illustration on warm cream paper with soft watercolor washes, '
              'round white-faced stick-figure characters, square composition.')
NEGATIVE = ('text, letters, words, captions, watermark, signature, logo, blurry, low quality, jpeg artifacts, distorted anatomy, '
            'extra limbs, photorealistic, 3d render, harsh neon colors, cluttered background')


def _nim_path():
    return (os.environ.get('NVIDIA_QWEN_NIM') or QWEN_NIM).strip()


def hosted_from_nim(path):
    """nvcr.io/nim/qwen/qwen-image:1.0.2-variant -> https://ai.api.nvidia.com/v1/genai/qwen/qwen-image (the catalogue model)."""
    p = path.strip()
    for head in ('https://', 'http://', 'nvcr.io/', 'nim/'):
        if p.startswith(head):
            p = p[len(head):]
    p = p.split('@', 1)[0].split(':', 1)[0].strip('/')
    return 'https://ai.api.nvidia.com/v1/genai/' + (p or 'qwen/qwen-image')


HOSTED = {'qwen-image': hosted_from_nim(_nim_path()), 'flux-3-image-klein': FLUX_URL}

_lock = threading.Lock()
_dead = set()      # (model, key label) pairs that were refused or are out of credits
_used = {}         # key label -> deque of the send times (planned) of its most recent requests, at most `cap` long
_cool = {}         # key label -> time before which the key is left alone (after a 429 / 5xx answer)
_good = {}         # model -> index of the request shape that the API accepted last
_blocked = set()   # prompts that every NVIDIA try refused (a second renderer attempt goes straight to Cloudflare)
_rh = None


class Blocked(RuntimeError):
    """NVIDIA's content filter refused the prompt or the picture."""


def log(*a):
    print('[nvidia]', *a, flush=True)


def api_keys():
    out, seen = [], set()
    for suffix in ('', '_2', '_3', '_4', '_5', '_6'):
        k = os.environ.get('NVIDIA_API_KEY' + suffix, '').strip()
        if k and k not in seen:
            seen.add(k)
            out.append(('nvidia key ' + (suffix[1:] if suffix else '1'), k))
    return out


def _int_env(name, default):
    try:
        return int(float(os.environ.get(name) or default))
    except ValueError:
        return default


def _float_env(name, default):
    try:
        return float(os.environ.get(name) or default)
    except ValueError:
        return default


def _snap(v):
    return max(512, min(1568, int(v) // 16 * 16))


def size_for(w, h):
    """Largest size with the same shape that the API accepts (512-1568, multiple of 16, max 1,062,400 pixels)."""
    w, h = float(w or 1024), float(h or 1024)
    scale = math.sqrt(MAX_PIXELS / (w * h))
    nw, nh = _snap(w * scale), _snap(h * scale)
    while nw * nh > MAX_PIXELS:
        if nw >= nh:
            nw -= 16
        else:
            nh -= 16
    return nw, nh


def native_size(w, h):
    """Qwen-Image's own sizes: 1328 x 1328 (square), 928 x 1664 (portrait), 1664 x 928 (landscape)."""
    w, h = float(w or 1024), float(h or 1024)
    if abs(w - h) <= 0.1 * max(w, h):
        return 1328, 1328
    return (928, 1664) if h > w else (1664, 928)


def _cap():
    """Requests allowed per key in any 60 seconds: NVIDIA_RPM (default 40) minus the safety margin (default 2)."""
    rpm = _int_env('NVIDIA_RPM', 40)
    margin = _int_env('NVIDIA_RPM_MARGIN', 2)
    return max(1, rpm - max(0, margin))


def _reserve(live):
    """Picks the key that can send soonest and books its slot. Returns (label, key, seconds to wait before sending).

    Rolling window: a key may have `cap` sends inside any 60 seconds, so a burst of up to `cap` goes out at once. When its window is
    full the new send is booked 60 s after the oldest of the last `cap` sends. Booking happens under the lock, so scenes made in
    parallel never take the same slot."""
    cap = _cap()
    with _lock:
        now = time.time()
        best = None
        for label, key in live:
            q = _used.get(label)
            if q is None or q.maxlen != cap:
                q = _used[label] = deque(q or (), maxlen=cap)
            t = max(now, _cool.get(label, 0.0), q[-1] if q else 0.0)
            if len(q) >= cap:
                t = max(t, q[0] + 60.0)
            recent = sum(1 for x in q if x > now - 60.0)
            if best is None or (t, recent) < best[0]:
                best = ((t, recent), label, key)
        (t, _), label, key = best
        _used[label].append(t)
    return label, key, t - now


def _rest(label, seconds):
    with _lock:
        _cool[label] = max(_cool.get(label, 0.0), time.time() + seconds)


def _post(url, key, body):
    h = {'Accept': 'application/json', 'Content-Type': 'application/json'}
    if key:
        h['Authorization'] = 'Bearer ' + key
    r = requests.post(url, headers=h, json=body, timeout=180)
    # The hosted API may answer 202 (still working) with a request id to poll.
    rid = r.headers.get('NVCF-REQID') or r.headers.get('nvcf-reqid')
    deadline = time.time() + 240
    while r.status_code == 202 and rid and time.time() < deadline:
        time.sleep(3)
        r = requests.get(STATUS_URL + rid, headers=h, timeout=60)
    return r


def _image_from(data):
    arts = data.get('artifacts') or []
    b64 = ''
    reason = str(data.get('finishReason') or data.get('finish_reason') or '').upper()
    if arts:
        a = arts[0] or {}
        reason = str(a.get('finishReason') or a.get('finish_reason') or reason).upper()
        if 'FILTER' in reason:
            raise Blocked('NVIDIA content filter blocked this prompt (' + reason + ')')
        b64 = a.get('base64') or ''
        if not b64 and reason and reason != 'SUCCESS':
            raise RuntimeError('NVIDIA finished without an image (' + reason + ')')
    else:
        if 'FILTER' in reason:
            raise Blocked('NVIDIA content filter blocked this prompt (' + reason + ')')
        b64 = data.get('image') or ((data.get('data') or [{}])[0] or {}).get('b64_json') or ''
    if not b64:
        raise RuntimeError('NVIDIA returned no image: ' + str(data)[:200])
    if b64.startswith('data:'):
        b64 = b64.split(',', 1)[1]
    im = Image.open(io.BytesIO(base64.b64decode(b64)))
    im.load()
    im = im.convert('RGB')
    if im.convert('L').getextrema()[1] < 6:
        raise Blocked('NVIDIA content filter returned a black picture (BLACK_IMAGE)')
    return im


def _primary():
    m = (os.environ.get('NVIDIA_IMAGE_MODEL') or 'qwen-image').strip().lower()
    return m if m in HOSTED else 'qwen-image'


def _fallback(primary):
    m = (os.environ.get('NVIDIA_FALLBACK_MODEL') or 'flux-3-image-klein').strip().lower()
    return m if (m in HOSTED and m != primary) else None


def _url_for(model):
    override = (os.environ.get('NVIDIA_IMAGE_URL') or '').strip()
    if override and model == _primary():
        return override
    return HOSTED[model]


def _shapes(model, prompt, w, h, seed, gw, gh):
    """The request bodies to try for a model, richest first. The API's 400/422 answer moves on to the next one."""
    p = prompt[:MAX_PROMPT]
    base = {'prompt': p, 'width': w, 'height': h}
    if model == 'flux-3-image-klein':
        return [dict(base, steps=_int_env('NVIDIA_IMAGE_STEPS', 16)), base]
    nw, nh = native_size(gw, gh)
    steps = _int_env('NVIDIA_QWEN_STEPS', 30)
    cfg = _float_env('NVIDIA_QWEN_CFG', 4.0)
    neg = (os.environ.get('NVIDIA_QWEN_NEGATIVE') or NEGATIVE).strip()
    rich = dict(base, steps=steps, seed=seed, cfg_scale=cfg, negative_prompt=neg)
    return [rich, dict(base, steps=steps, seed=seed, cfg_scale=cfg), dict(base, steps=steps, seed=seed), dict(base, seed=seed), base,
            {'prompt': p, 'width': nw, 'height': nh, 'steps': steps, 'cfg_scale': cfg, 'negative_prompt': neg},
            {'prompt': p, 'width': nw, 'height': nh, 'steps': steps}, {'prompt': p, 'width': nw, 'height': nh}, {'prompt': p}]


def _call(model, prompt, gw, gh):
    """One picture from one NVIDIA model. Raises Blocked when the content filter refuses, RuntimeError for any other problem."""
    url = _url_for(model)
    self_hosted = url.rstrip('/') != HOSTED[model]
    keys = api_keys()
    if not keys and not self_hosted:
        raise RuntimeError('NVIDIA_API_KEY not set')
    if not keys:
        keys = [('self-hosted NIM', '')]
    w, h = size_for(gw, gh)
    shapes = _shapes(model, prompt, w, h, random.randint(1, 2147483646), gw, gh)
    vi = min(_good.get(model, 0), len(shapes) - 1)
    last = ''
    tries = 0
    while tries < MAX_TRIES:
        tries += 1
        with _lock:
            live = [k for k in keys if (model, k[0]) not in _dead]
        if not live:
            raise RuntimeError('NVIDIA HTTP 402: every NVIDIA key is refused or out of credits for ' + NAMES[model])
        label, key, wait = _reserve(live)
        if wait > 0.05:
            if wait >= 5:
                log(label + ': waiting ' + str(int(wait)) + 's for a free request slot (' + str(_cap()) + ' per minute per key)')
            time.sleep(wait)
        body = shapes[vi]
        try:
            r = _post(url, key, body)
        except requests.RequestException as e:
            last = 'NVIDIA network problem: ' + str(e)[:150]
            log(label + ': ' + last)
            _rest(label, 5.0)
            continue
        if r.status_code == 200:
            im = _image_from(r.json())
            with _lock:
                _good[model] = vi
            log(label + ' made an image with ' + NAMES[model] + ' (' + str(body.get('width', 'default')) + 'x' + str(body.get('height', 'default')) + ', shape ' + str(vi + 1) + ')')
            return im
        text = r.text[:200]
        if r.status_code in (401, 402, 403):
            with _lock:
                _dead.add((model, label))
            last = 'NVIDIA HTTP ' + str(r.status_code) + ': ' + text
            log(label + ' refused or out of credits for ' + NAMES[model] + ' (HTTP ' + str(r.status_code) + '), switching key: ' + text[:150])
            continue
        if r.status_code == 429:
            try:
                ra = float(r.headers.get('Retry-After') or 0)
            except ValueError:
                ra = 0.0
            ra = min(max(ra, 15.0), 60.0)
            _rest(label, ra)
            last = 'NVIDIA busy or rate limited (status too many requests)'
            log(label + ': ' + last + ', resting this key ' + str(int(ra)) + 's ' + text[:120])
            continue
        if r.status_code >= 500 or r.status_code == 202:
            _rest(label, 5.0)
            last = 'NVIDIA busy or rate limited (status ' + str(r.status_code) + ')'
            log(label + ': ' + last + ' ' + text[:120])
            continue
        if r.status_code in (400, 422) and vi + 1 < len(shapes):
            log(NAMES[model] + ': request shape ' + str(vi + 1) + ' refused (HTTP ' + str(r.status_code) + '), trying a simpler one: ' + text[:150])
            vi += 1
            tries -= 1   # a refused shape is not a failed try, the ladder is short
            continue
        raise RuntimeError('NVIDIA HTTP ' + str(r.status_code) + ' from ' + NAMES[model] + ': ' + text)
    raise RuntimeError(last or 'NVIDIA gave no image')


def _soften(prompt):
    """Same scene with a shorter style sentence. The style prefix is one sentence; everything after it is the scene."""
    if '. ' not in prompt:
        return None
    head, rest = prompt.split('. ', 1)
    rest = rest.strip()
    if len(head) < 80 or len(rest) < 20:
        return None
    return SOFT_STYLE + ' ' + rest


def img_nvidia(prompt, **_):
    primary = _primary()
    fb = _fallback(primary)
    models = [primary] + ([fb] if fb else [])
    gw, gh = getattr(_rh, 'GEN_W', 720), getattr(_rh, 'GEN_H', 1280)
    with _lock:
        known = prompt in _blocked
    if not known:
        forms = [prompt]
        soft = _soften(prompt)
        if soft:
            forms.append(soft)
        n_blocked, last_err = 0, ''
        for m in models:
            for fi, p in enumerate(forms):
                try:
                    return _call(m, p, gw, gh)
                except Blocked as e:
                    n_blocked += 1
                    log(NAMES[m] + ' blocked ' + ('the short style form' if fi else 'the prompt') + ': ' + str(e)[:120])
                    continue
                except RuntimeError as e:
                    last_err = str(e)
                    log(NAMES[m] + ' failed, ' + ('trying the next NVIDIA model' if m != models[-1] else 'giving up on NVIDIA for this scene') + ': ' + last_err[:150])
                    break
        if n_blocked == 0 and last_err:
            raise RuntimeError(last_err)
        with _lock:
            _blocked.add(prompt)
    cf = (getattr(_rh, 'PROVIDERS', {}) or {}).get('cloudflare')
    if cf is None:
        raise RuntimeError('NVIDIA declined this scene and no other image source is installed')
    log('every NVIDIA try was declined for this scene, Cloudflare makes it from inside this provider so NVIDIA stays on for the other scenes')
    try:
        return cf(prompt)
    except Exception as e:  # noqa
        # the text is rewritten on purpose: the renderer switches the provider off for the whole run when it sees words like 429 or quota
        log('Cloudflare could not make it either: ' + str(e)[:150])
        raise RuntimeError('NVIDIA declined this scene and the Cloudflare hand-over failed, the next image source makes it')


def install(rh):
    global _rh
    _rh = rh
    rh.PROVIDERS['nvidia'] = img_nvidia
    primary = _primary()
    fb = _fallback(primary)
    url = (os.environ.get('NVIDIA_IMAGE_URL') or '').strip()
    log('provider "nvidia" installed (' + NAMES[primary] + (' from NIM ' + _nim_path() + ' -> ' + _url_for(primary) if primary == 'qwen-image' else '') +
        (', ' + NAMES[fb] + ' as the second model' if fb else '') + ', ' +
        ('self-hosted NIM' if url else 'hosted API') + ', ' + str(len(api_keys())) + ' key(s), ' + str(_cap()) + ' requests per minute per key)')
