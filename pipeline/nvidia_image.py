#!/usr/bin/env python3
"""NVIDIA image provider for the Hindi renderer: FLUX 3 Image Klein (black-forest-labs/flux-3-image-klein, distilled, 16 steps).

run_hindi.py calls install(render_hindi), which registers the provider name 'nvidia' in render_hindi.PROVIDERS. It is used only
when the image order (HINDI_IMAGE_ORDER, set from IMAGE_PROVIDER_ORDER by pipeline/run_shorts.py) names it, e.g.
'nvidia,cloudflare,pollinations,hfspace'. render_hindi.py itself is unchanged.

Environment:
  NVIDIA_API_KEY, NVIDIA_API_KEY_2 ... _6   keys from build.nvidia.com (nvapi-...). A key that is refused or out of credits
                                            (HTTP 401/402/403) is skipped for the rest of the run.
  NVIDIA_IMAGE_URL     optional. Default is the hosted API https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux-3-image-klein.
                       Set it to a self-hosted NIM (container nvcr.io/nim/black-forest-labs/flux-3-image-klein:1.0.0-variant,
                       e.g. http://my-gpu-host:8000/v1/infer) to use your own GPU; no key is needed then.
  NVIDIA_IMAGE_STEPS   optional, default 16 (the distilled checkpoint's own setting).
  NVIDIA_RPM           optional, the hosted limit in requests per minute PER KEY (default 40).
  NVIDIA_RPM_MARGIN    optional, requests kept free below the limit as a safety margin (default 2, so 38 per minute per key).

Prompt length: prompts are sent as written, with no style or length rule. Only a safety ceiling of MAX_PROMPT characters (8000, the
same number as MAX_PROMPT in pipeline/package.py) cuts a runaway prompt.

Rate limit handling (40 requests per minute per key):
  - A rolling 60 second window per key. Up to (RPM - margin) requests go out at once with no waiting, so a normal short (about 5 to 20
    scenes) is never slowed down. Only when a key's window is full does the next request wait for the oldest slot to expire.
  - Several keys add up: every request goes to the key that is free soonest (the least used one when several are free), so N keys
    give about N x 38 images per minute.
  - A 429 answer puts only that key to rest (Retry-After, at least 15 s) and the request moves to another key straight away.
    A 5xx or 202 answer rests the key for 5 s. Up to 8 tries per image, then the renderer falls back to Cloudflare for that scene.

Size: the renderer asks for 720 x 1280 (portrait) or 1024 x 1024 (square layout). The API takes 512-1568 in steps of 16 with at most
1,062,400 pixels, so the same shape is scaled to the largest size that fits (768 x 1360 portrait, 1024 x 1024 square).
Failures never stop the video: the renderer moves on to the next provider (Cloudflare) for that scene. A busy / rate-limited answer is
retried here with a wait, and its error text avoids the words that make the renderer switch the provider off for the whole run.
"""
import base64
import io
import math
import os
import threading
import time
from collections import deque

import requests
from PIL import Image

HOSTED_URL = 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux-3-image-klein'
STATUS_URL = 'https://api.nvcf.nvidia.com/v2/nvcf/pexec/status/'
MAX_PIXELS = 1062400
MAX_TRIES = 8
MAX_PROMPT = 8000   # safety ceiling only (a runaway prompt), not a style limit; same number as MAX_PROMPT in pipeline/package.py

_lock = threading.Lock()
_dead = set()
_used = {}   # key label -> deque of the send times (planned) of its most recent requests, at most `cap` long
_cool = {}   # key label -> time before which the key is left alone (after a 429 / 5xx answer)
_rh = None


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


def _cap():
    """Requests allowed per key in any 60 seconds: NVIDIA_RPM (default 40) minus the safety margin (default 2)."""
    try:
        rpm = int(float(os.environ.get('NVIDIA_RPM') or 40))
    except ValueError:
        rpm = 40
    try:
        margin = int(float(os.environ.get('NVIDIA_RPM_MARGIN') or 2))
    except ValueError:
        margin = 2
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
    if arts:
        a = arts[0] or {}
        reason = str(a.get('finishReason') or '').upper()
        if 'FILTER' in reason:
            raise RuntimeError('NVIDIA content filter blocked this prompt (' + reason + ')')
        b64 = a.get('base64') or ''
        if not b64 and reason and reason != 'SUCCESS':
            raise RuntimeError('NVIDIA finished without an image (' + reason + ')')
    else:
        b64 = data.get('image') or ((data.get('data') or [{}])[0] or {}).get('b64_json') or ''
    if not b64:
        raise RuntimeError('NVIDIA returned no image: ' + str(data)[:200])
    if b64.startswith('data:'):
        b64 = b64.split(',', 1)[1]
    im = Image.open(io.BytesIO(base64.b64decode(b64)))
    im.load()
    return im.convert('RGB')


def img_nvidia(prompt, **_):
    url = (os.environ.get('NVIDIA_IMAGE_URL') or HOSTED_URL).strip()
    self_hosted = url.rstrip('/') != HOSTED_URL
    keys = api_keys()
    if not keys and not self_hosted:
        raise RuntimeError('NVIDIA_API_KEY not set')
    if not keys:
        keys = [('self-hosted NIM', '')]
    w, h = size_for(getattr(_rh, 'GEN_W', 720), getattr(_rh, 'GEN_H', 1280))
    try:
        steps = int(os.environ.get('NVIDIA_IMAGE_STEPS') or 16)
    except ValueError:
        steps = 16
    body = {'prompt': prompt[:MAX_PROMPT], 'width': w, 'height': h, 'steps': steps}
    last = ''
    for attempt in range(MAX_TRIES):
        with _lock:
            live = [k for k in keys if k[0] not in _dead]
        if not live:
            raise RuntimeError('NVIDIA HTTP 402: every NVIDIA key is refused or out of credits')
        label, key, wait = _reserve(live)
        if wait > 0.05:
            if wait >= 5:
                log(label + ': waiting ' + str(int(wait)) + 's for a free request slot (' + str(_cap()) + ' per minute per key)')
            time.sleep(wait)
        try:
            r = _post(url, key, body)
        except requests.RequestException as e:
            last = 'NVIDIA network problem: ' + str(e)[:150]
            log(label + ': ' + last)
            _rest(label, 5.0)
            continue
        if r.status_code == 200:
            im = _image_from(r.json())
            log(label + ' made an image (' + str(w) + 'x' + str(h) + ', ' + str(steps) + ' steps)')
            return im
        text = r.text[:200]
        if r.status_code in (401, 402, 403):
            with _lock:
                _dead.add(label)
            last = 'NVIDIA HTTP ' + str(r.status_code) + ': ' + text
            log(label + ' refused or out of credits (HTTP ' + str(r.status_code) + '), switching key: ' + text[:150])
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
        raise RuntimeError('NVIDIA HTTP ' + str(r.status_code) + ': ' + text)
    with _lock:
        alive = [k for k in keys if k[0] not in _dead]
    if not alive:
        raise RuntimeError('NVIDIA HTTP 402: every NVIDIA key is refused or out of credits')
    raise RuntimeError(last or 'NVIDIA gave no image')


def install(rh):
    global _rh
    _rh = rh
    rh.PROVIDERS['nvidia'] = img_nvidia
    url = (os.environ.get('NVIDIA_IMAGE_URL') or HOSTED_URL).strip()
    log('provider "nvidia" installed (FLUX 3 Image Klein, ' + ('hosted API' if url.rstrip('/') == HOSTED_URL else 'self-hosted NIM') +
        ', ' + str(len(api_keys())) + ' key(s), ' + str(_cap()) + ' requests per minute per key)')
