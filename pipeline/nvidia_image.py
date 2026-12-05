#!/usr/bin/env python3
"""NVIDIA image provider for the Hindi renderer. Main model: Qwen-Image, NIM nvcr.io/nim/qwen/qwen-image:1.0.2-variant
(catalogue model qwen/qwen-image). Second NVIDIA model: FLUX.1 dev. Third: FLUX 3 Image Klein.

run_hindi.py calls install(render_hindi), which registers the provider name 'nvidia' in render_hindi.PROVIDERS. It is used only
when the image order (HINDI_IMAGE_ORDER, set from IMAGE_PROVIDER_ORDER by pipeline/run_shorts.py) names it.

Qwen-Image addresses. NVIDIA does not publish a hosted route for Qwen-Image. The documented routes belong to the downloadable NIM
container: POST /v1/infer ({"prompt","seed"} -> artifacts[0].base64) and POST /v1/images/generations ({"model":"qwen/qwen-image-2512",
"prompt","n":1,"response_format":"b64_json"} -> data[0].b64_json). The provider walks a list of (address, model id) pairs on the hosted
API (_qwen_candidates). A 404 whose body is a bare "404 page not found" means the gateway has no such route, so the whole address is
dropped; any other 404 (for example "model not found") drops only that model id. The first pair that makes an image is used for the
rest of the run ("Qwen-Image works at ..."). When every pair has answered 404, Qwen-Image is skipped for the rest of the run, one log
line says so, and the next NVIDIA model makes the pictures.

Why Qwen-Image answers 404 (NVIDIA forum reports): qwen/qwen-image is mainly a downloadable self-hosted NIM, not an active free-tier
serverless endpoint, and personal organisations often lack the "Public API Endpoints" scope, so every POST to
ai.api.nvidia.com/v1/genai/... answers 404 "Function not found for account" while GET integrate.api.nvidia.com/v1/models still works.
That is an account/catalogue limit, not a typo. To get the scope, email help@build.nvidia.com with the account email and the key prefix.
FLUX.1 dev (black-forest-labs/flux.1-dev) is the hosted route NVIDIA's own Qwen-Image API reference calls, with the same JSON shape.
A 404 on any hosted FLUX address is remembered for the run too, so a dead route costs one request, not one per scene.

Self-hosted Qwen-Image (a GPU machine, not a GitHub runner): docker run ... nvcr.io/nim/qwen/qwen-image:1.0.2-variant, then set
NVIDIA_IMAGE_URL=http://<host>:8000/v1/infer (or .../v1/images/generations). No key is needed.

Environment:
  NVIDIA_API_KEY, NVIDIA_API_KEY_2 ... _6   keys from build.nvidia.com (nvapi-...). A key that is refused or out of credits
                                            (HTTP 401/402/403) is skipped for that address for the rest of the run.
  NVIDIA_IMAGE_MODEL    optional. 'qwen-image' (default), 'flux-1-dev' or 'flux-3-image-klein'. Set it to flux-1-dev to skip Qwen-Image.
  NVIDIA_FALLBACK_MODEL optional. Comma list of the models tried after the main one, default 'flux-1-dev,flux-3-image-klein'
                        (FLUX.1 dev second, FLUX 3 Image Klein third). Set it to 'none' to use only one model.
  NVIDIA_QWEN_NIM       optional. The Qwen-Image NIM path, default nvcr.io/nim/qwen/qwen-image:1.0.2-variant.
  NVIDIA_IMAGE_URL      optional. Self-hosted NIM address for the MAIN model (e.g. http://my-gpu-host:8000/v1/infer).
  NVIDIA_QWEN_URL       optional. One exact hosted Qwen-Image address (skips the list of addresses).
  NVIDIA_QWEN_MODEL_ID  optional. Model id tried first on the OpenAI-style address (then qwen/qwen-image, qwen/qwen-image-2512, qwen-image).
  NVIDIA_QWEN_STEPS     optional, default 30 (Qwen-Image only).
  NVIDIA_QWEN_CFG       optional, default 4.0 (Qwen-Image guidance scale).
  NVIDIA_QWEN_NEGATIVE  optional, replaces NEGATIVE below (Qwen-Image only).
  NVIDIA_FLUX_DEV_STEPS optional, default 30 (FLUX.1 dev only).
  NVIDIA_IMAGE_STEPS    optional, default 16 (FLUX 3 Image Klein only, the distilled checkpoint's own setting).
  NVIDIA_RPM            optional, the hosted limit in requests per minute PER KEY (default 40).
  NVIDIA_RPM_MARGIN     optional, requests kept free below the limit as a safety margin (default 2, so 38 per minute per key).

Request shapes: the Qwen-Image body is sent in a short ladder, richest first, then simpler bodies, then the model's native size. The
first shape the API accepts is remembered for the rest of the run.

Content filter handling (NVIDIA answers finish reason CONTENT_FILTERED, or HTTP 422 on the OpenAI-style route, when it blocks a prompt):
  1. the prompt goes to the main model, then (when it is blocked) the same scene in a shorter style form (SOFT_STYLE + the scene text);
  2. the same two forms go to each further NVIDIA model;
  3. when every try is blocked, the scene is handed to the Cloudflare provider from inside this provider, so the renderer never sees
     a failure and keeps NVIDIA switched on for the other scenes. Black pictures are treated as blocked too.

Rate limit handling (40 requests per minute per key): a rolling 60 second window per key, several keys add up, a 429 answer rests only
that key (Retry-After, at least 15 s) and the request moves to another key, a 5xx or 202 answer rests the key for 5 s, up to 8 tries
per image and model.

Size: the reel shows the picture as a square (1024 x 1024 asked by the renderer) or, in the older layout, a portrait (720 x 1280). The
same shape is scaled to the largest size the FLUX 3 Klein API takes (512-1568 in steps of 16, at most 1,062,400 pixels). Qwen-Image is
first asked for that same size and, when the API refuses it, for its native size (1328 x 1328 square, 928 x 1664 portrait). FLUX.1 dev
takes 768-1344 in steps of 64; its last request shape is the plain 1024 x 1024 body.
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
FLUX_DEV_URL = 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-dev'
NAMES = {'qwen-image': 'Qwen-Image', 'flux-3-image-klein': 'FLUX 3 Image Klein', 'flux-1-dev': 'FLUX.1 dev'}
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


HOSTED = {'qwen-image': hosted_from_nim(_nim_path()), 'flux-3-image-klein': FLUX_URL, 'flux-1-dev': FLUX_DEV_URL}
OPENAI_URL = 'https://integrate.api.nvidia.com/v1/images/generations'
OPENAI_URL_AI = 'https://ai.api.nvidia.com/v1/images/generations'


def _qwen_model_ids():
    """Model ids to try on an OpenAI-style address. The NIM docs use qwen/qwen-image-2512 (the container's default version)."""
    ids = []
    for m in ((os.environ.get('NVIDIA_QWEN_MODEL_ID') or '').strip(), 'qwen/qwen-image', 'qwen/qwen-image-2512', 'qwen-image'):
        if m and m not in ids:
            ids.append(m)
    return ids


def _qwen_candidates():
    """Hosted Qwen-Image (address, kind, model id) triples to try, in order. The model id is None on /genai/ addresses.
    NVIDIA_QWEN_URL (one exact address) skips the list of addresses."""
    own = (os.environ.get('NVIDIA_QWEN_URL') or '').strip()
    if own:
        routes = [(own, 'openai' if own.rstrip('/').endswith('/images/generations') else 'genai')]
    else:
        g = HOSTED['qwen-image']
        routes = [(OPENAI_URL, 'openai'), (g, 'genai'), (g + '-2512', 'genai'),
                  ('https://ai.api.nvidia.com/v1/genai/qwen/qwen-image-2512', 'genai'), (OPENAI_URL_AI, 'openai')]
    seen, res = set(), []
    for u, k in routes:
        for m in (_qwen_model_ids() if k == 'openai' else [None]):
            if (u, m) not in seen:
                seen.add((u, m))
                res.append((u, k, m))
    return res


_lock = threading.Lock()
_dead = set()      # (address, key label) pairs that were refused or are out of credits
_used = {}         # key label -> deque of the send times (planned) of its most recent requests, at most `cap` long
_cool = {}         # key label -> time before which the key is left alone (after a 429 / 5xx answer)
_good = {}         # (model, url) -> index of the request shape that the API accepted last
_gone = set()      # (address, model id) pairs that answered 404; (address, '*') = the whole address has no route
_won = {}          # model -> (url, kind, model id) that made an image
_blocked = set()   # prompts that every NVIDIA try refused (a second renderer attempt goes straight to Cloudflare)
_said = False      # the "Qwen-Image is not served" line is logged once per run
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


def dev_size(w, h):
    """FLUX.1 dev size: same shape as asked, about one megapixel, each side 768-1344 in steps of 64."""
    w, h = float(w or 1024), float(h or 1024)
    scale = math.sqrt(1048576.0 / (w * h))

    def snap(v):
        return max(768, min(1344, int(round(v * scale / 64.0)) * 64))
    return snap(w), snap(h)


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


def _is_filter_text(text):
    t = (text or '').lower()
    return 'content_filtered' in t or 'content filter' in t or 'guardrail' in t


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
        d0 = ((data.get('data') or [{}])[0] or {})
        b64 = data.get('image') or d0.get('b64_json') or ''
        if not b64 and d0.get('url'):
            r = requests.get(d0['url'], timeout=120)
            r.raise_for_status()
            b64 = base64.b64encode(r.content).decode()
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


def _fallbacks(primary):
    """The NVIDIA models tried after the main one, in order (NVIDIA_FALLBACK_MODEL, comma list; 'none' = no fallback).
    Default: FLUX.1 dev second, FLUX 3 Image Klein third."""
    raw = os.environ.get('NVIDIA_FALLBACK_MODEL') or 'flux-1-dev,flux-3-image-klein'
    out = []
    for m in raw.split(','):
        m = m.strip().lower()
        if m in HOSTED and m != primary and m not in out:
            out.append(m)
    return out


def _url_for(model):
    override = (os.environ.get('NVIDIA_IMAGE_URL') or '').strip()
    if override and model == _primary():
        return override
    return HOSTED[model]


def _shapes(model, prompt, w, h, seed, gw, gh, kind='genai', mid=None):
    """The request bodies to try for a model, richest first. The API's 400/422 answer moves on to the next one."""
    p = prompt[:MAX_PROMPT]
    base = {'prompt': p, 'width': w, 'height': h}
    if model == 'flux-3-image-klein':
        return [dict(base, steps=_int_env('NVIDIA_IMAGE_STEPS', 16)), base]
    if model == 'flux-1-dev':
        dw, dh = dev_size(gw, gh)
        d = {'prompt': p, 'width': dw, 'height': dh}
        steps = _int_env('NVIDIA_FLUX_DEV_STEPS', 30)
        return [dict(d, mode='base', cfg_scale=3.5, steps=steps, seed=seed), dict(d, cfg_scale=3.5, steps=steps, seed=seed),
                dict(d, steps=steps, seed=seed), {'prompt': p, 'width': 1024, 'height': 1024, 'seed': seed},
                {'prompt': p, 'width': 1024, 'height': 1024}]
    nw, nh = native_size(gw, gh)
    steps = _int_env('NVIDIA_QWEN_STEPS', 30)
    cfg = _float_env('NVIDIA_QWEN_CFG', 4.0)
    neg = (os.environ.get('NVIDIA_QWEN_NEGATIVE') or NEGATIVE).strip()
    if kind == 'openai':
        mid = mid or _qwen_model_ids()[0]
        o = {'model': mid, 'prompt': p, 'n': 1, 'response_format': 'b64_json'}
        return [dict(o, size='%dx%d' % (nw, nh), negative_prompt=neg, seed=seed, steps=steps, cfg_scale=cfg),
                dict(o, size='%dx%d' % (nw, nh), seed=seed), dict(o, size='%dx%d' % (w, h)), dict(o, size='1024x1024'),
                {'model': mid, 'prompt': p, 'n': 1, 'response_format': 'b64_json'}, {'model': mid, 'prompt': p}]
    rich = dict(base, steps=steps, seed=seed, cfg_scale=cfg, negative_prompt=neg)
    return [rich, dict(base, steps=steps, seed=seed, cfg_scale=cfg), dict(base, steps=steps, seed=seed), dict(base, seed=seed), base,
            {'prompt': p, 'width': nw, 'height': nh, 'steps': steps, 'cfg_scale': cfg, 'negative_prompt': neg},
            {'prompt': p, 'width': nw, 'height': nh, 'steps': steps}, {'prompt': p, 'width': nw, 'height': nh},
            {'prompt': p, 'seed': seed}, {'prompt': p}]


class _Gone(RuntimeError):
    """The address answered 404. route=True: the gateway has no such route at all (bare '404 page not found')."""

    def __init__(self, msg, route=False):
        RuntimeError.__init__(self, msg)
        self.route = route


def _is_gone(c):
    u, _, m = c
    return (u, '*') in _gone or (u, m) in _gone


def _qwen_exhausted():
    """True when hosted Qwen-Image cannot work this run: every address answered 404 (and no self-hosted address is set)."""
    if _primary() != 'qwen-image' or (os.environ.get('NVIDIA_IMAGE_URL') or '').strip():
        return False
    cands = _qwen_candidates()
    with _lock:
        return bool(cands) and not _won.get('qwen-image') and all(_is_gone(c) for c in cands)


def _note_exhausted():
    global _said
    if not _qwen_exhausted():
        return
    with _lock:
        if _said:
            return
        _said = True
    fbs = _fallbacks('qwen-image')
    log('Qwen-Image is not served at any hosted NVIDIA address for these keys (every address answered 404). Skipping it for the '
        'rest of this run; ' + (' then '.join(NAMES[f] for f in fbs) + ' make the pictures. ' if fbs else '') +
        'To use Qwen-Image, set NVIDIA_IMAGE_URL to a self-hosted NIM or NVIDIA_QWEN_URL to an address that works.')


def _call(model, prompt, gw, gh):
    """One picture from one NVIDIA model, trying each known address for it. Raises Blocked or RuntimeError."""
    url = _url_for(model)
    if url.rstrip('/') != HOSTED[model] or model != 'qwen-image':
        with _lock:
            dead_route = (url, '*') in _gone
        if dead_route:
            # this route already answered 404 in this run (not hosted for this account): skip it at no cost
            raise _Gone('NVIDIA HTTP 404 from ' + NAMES[model] + ' at ' + url + ' (answered 404 earlier in this run)', route=True)
        try:
            return _call_at(model, prompt, gw, gh, url, 'openai' if url.rstrip('/').endswith('/images/generations') else 'genai')
        except _Gone:
            with _lock:
                first = (url, '*') not in _gone
                _gone.add((url, '*'))
            if first:
                log(NAMES[model] + ': ' + url + ' answered 404 (not hosted for this account), leaving it out for the rest of the run')
            raise
    with _lock:
        won = _won.get(model)
        cands = [won] if won else [c for c in _qwen_candidates() if not _is_gone(c)]
    last = 'no working Qwen-Image address (every address answered 404); set NVIDIA_QWEN_URL or NVIDIA_IMAGE_URL'
    for c in cands:
        u, kind, mid = c
        try:
            im = _call_at(model, prompt, gw, gh, u, kind, mid)
        except _Gone as e:
            with _lock:
                _gone.add((u, '*') if e.route else (u, mid))
            log(NAMES[model] + ': ' + u + (' (model ' + mid + ')' if mid else '') + ' answered 404 [' + str(e)[-120:] +
                '], trying the next address')
            last = str(e)
            continue
        except Blocked:
            raise
        except RuntimeError as e:
            if won:
                raise
            log(NAMES[model] + ': ' + u + (' (model ' + mid + ')' if mid else '') + ' did not work (' + str(e)[:120] +
                '), trying the next address')
            last = str(e)
            continue
        with _lock:
            if model not in _won:
                _won[model] = c
                log(NAMES[model] + ' works at ' + u + (' with model ' + mid if mid else '') + ', using it for the rest of the run')
        return im
    _note_exhausted()
    raise RuntimeError(last)


def _call_at(model, prompt, gw, gh, url, kind, mid=None):
    self_hosted = bool(url) and url == (os.environ.get('NVIDIA_IMAGE_URL') or '').strip()
    keys = api_keys()
    if not keys and not self_hosted:
        raise RuntimeError('NVIDIA_API_KEY not set')
    if not keys:
        keys = [('self-hosted NIM', '')]
    w, h = size_for(gw, gh)
    shapes = _shapes(model, prompt, w, h, random.randint(1, 2147483646), gw, gh, kind, mid)
    vi = min(_good.get((model, url), 0), len(shapes) - 1)
    last = ''
    tries = 0
    while tries < MAX_TRIES:
        tries += 1
        with _lock:
            live = [k for k in keys if (url, k[0]) not in _dead]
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
                _good[(model, url)] = vi
            log(label + ' made an image with ' + NAMES[model] + ' (' + str(body.get('width', body.get('size', 'default'))) + 'x' + str(body.get('height', '')) + ', shape ' + str(vi + 1) + ')')
            return im
        text = r.text[:200]
        if r.status_code == 404:
            body404 = (r.text or '').strip()
            raise _Gone('NVIDIA HTTP 404 from ' + NAMES[model] + ' at ' + url + ': ' + body404[:100],
                        route=(not body404) or body404.lower().startswith('404 page not found'))
        if r.status_code in (400, 422) and _is_filter_text(r.text):
            raise Blocked('NVIDIA content filter blocked this prompt (HTTP ' + str(r.status_code) + ')')
        if r.status_code in (401, 402, 403):
            with _lock:
                _dead.add((url, label))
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
    models = [primary] + _fallbacks(primary)
    if primary == 'qwen-image' and _qwen_exhausted():
        models = [m for m in models if m != 'qwen-image']   # every hosted Qwen-Image address answered 404 this run: skip it quietly
        if not models:
            raise RuntimeError('NVIDIA has no working image model (Qwen-Image has no hosted address and no second model is set)')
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
    fbs = _fallbacks(primary)
    url = (os.environ.get('NVIDIA_IMAGE_URL') or '').strip()
    where = (' from NIM ' + _nim_path() + ', hosted addresses tried in turn' if primary == 'qwen-image' and not url else '')
    log('provider "nvidia" installed (' + NAMES[primary] + where +
        (', ' + ' then '.join(NAMES[f] for f in fbs) + ' as fallback' if fbs else '') + ', ' +
        ('self-hosted NIM' if url else 'hosted API') + ', ' + str(len(api_keys())) + ' key(s), ' + str(_cap()) + ' requests per minute per key)')
