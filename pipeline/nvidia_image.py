#!/usr/bin/env python3
"""NVIDIA image provider for the Hindi renderer: FLUX 3 Image Klein (black-forest-labs/flux-3-image-klein, distilled, 16 steps).

run_hindi.py calls install(render_hindi), which registers the provider name 'nvidia' in render_hindi.PROVIDERS. It is used only
when the image order (HINDI_IMAGE_ORDER, set from IMAGE_PROVIDER_ORDER by pipeline/run_shorts.py) names it, e.g.
'nvidia,cloudflare,pollinations,hfspace'. render_hindi.py itself is unchanged.

Environment:
  NVIDIA_API_KEY, NVIDIA_API_KEY_2 ... _6   keys from build.nvidia.com (nvapi-...). Used in turn; a key that is refused or out of
                                            credits (HTTP 401/402/403) is skipped for the rest of the run.
  NVIDIA_IMAGE_URL     optional. Default is the hosted API https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux-3-image-klein.
                       Set it to a self-hosted NIM (container nvcr.io/nim/black-forest-labs/flux-3-image-klein:1.0.0-variant,
                       e.g. http://my-gpu-host:8000/v1/infer) to use your own GPU; no key is needed then.
  NVIDIA_IMAGE_STEPS   optional, default 16 (the distilled checkpoint's own setting).
  NVIDIA_RPM           optional, requests per minute per key (default 35, the hosted trial allows about 40).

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

import requests
from PIL import Image

HOSTED_URL = 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux-3-image-klein'
STATUS_URL = 'https://api.nvcf.nvidia.com/v2/nvcf/pexec/status/'
MAX_PIXELS = 1062400

_lock = threading.Lock()
_dead = set()
_turn = [0]
_next_slot = {}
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


def _wait_turn(label):
    """Keeps each key under its per-minute limit even with several scenes made at the same time."""
    try:
        rpm = float(os.environ.get('NVIDIA_RPM') or 35)
    except ValueError:
        rpm = 35.0
    gap = 60.0 / max(1.0, rpm)
    with _lock:
        now = time.time()
        t = max(now, _next_slot.get(label, 0.0))
        _next_slot[label] = t + gap
    if t > now:
        time.sleep(t - now)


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
    body = {'prompt': prompt[:3000], 'width': w, 'height': h, 'steps': steps}
    last = ''
    for rnd in range(4):
        with _lock:
            live = [k for k in keys if k[0] not in _dead]
            turn = _turn[0]
            _turn[0] += 1
        if not live:
            raise RuntimeError('NVIDIA HTTP 402: every NVIDIA key is refused or out of credits')
        busy = False
        for i in range(len(live)):
            label, key = live[(turn + i) % len(live)]
            _wait_turn(label)
            try:
                r = _post(url, key, body)
            except requests.RequestException as e:
                busy = True
                last = 'NVIDIA network problem: ' + str(e)[:150]
                log(label + ': ' + last)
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
            if r.status_code == 429 or r.status_code >= 500 or r.status_code == 202:
                busy = True
                last = 'NVIDIA busy or rate limited (status ' + ('too many requests' if r.status_code == 429 else str(r.status_code)) + ')'
                log(label + ': ' + last + ' ' + text[:120])
                continue
            raise RuntimeError('NVIDIA HTTP ' + str(r.status_code) + ': ' + text)
        if not busy:
            break
        wait = 10 * (rnd + 1)
        log('NVIDIA busy, waiting ' + str(wait) + 's (round ' + str(rnd + 1) + ' of 4)')
        time.sleep(wait)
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
        ', ' + str(len(api_keys())) + ' key(s))')
