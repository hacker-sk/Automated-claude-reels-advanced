#!/usr/bin/env python3
"""Model-aware image input for the Hindi renderer (installed by run_hindi.py).

A package scene describes its picture with FIELDS (pipeline/package.py): style, framing, characters, action, setting, light, mood and an
optional negative. Every image model gets those fields in the form it takes:
  - a model that takes PLAIN TEXT (FLUX.2 [klein] 4B on Cloudflare, FLUX.1 schnell, FLUX.1 dev, FLUX 3 Image Klein) gets ONE text: the fields
    merged in the fixed order above, one sentence each. The negative field is left out of that text, because negative words inside a
    positive prompt make a model draw them;
  - a model that takes SEVERAL FIELDS (Qwen-Image: prompt + negative_prompt) gets the merged text and the other fields as their own
    request fields (the package negative is added in front of the provider's default negative prompt).
MODEL_INPUT below says which way each model is fed. A model that is not listed is fed plain text.

How it is wired, without changing the big renderer file:
  - the picture prompt travels as a FieldPrompt: a str (the merged text, so every plain-text provider and every old code path works as before)
    that also carries .fields (the package fields). pipeline/package.py puts the fields on every scene as image_fields;
  - install(rh) wraps rh.make_images and rh.generate_image so a scene with fields hands a FieldPrompt to the providers;
  - install(rh) replaces the 'cloudflare' provider with one that calls the model in CF_IMAGE_MODEL (default FLUX.2 [klein] 4B,
    @cf/black-forest-labs/flux-2-klein-4b). The FLUX.2 models take multipart form data (prompt, width, height; the 4 steps are fixed),
    the older flux-1-schnell takes JSON (prompt, steps). The account rotation and the daily-limit handling are the same as before;
  - install(rh) also wraps pipeline/nvidia_image._shapes so Qwen-Image gets the package negative as its own negative_prompt field.

Environment (all optional):
  CF_IMAGE_MODEL   Cloudflare model id, default @cf/black-forest-labs/flux-2-klein-4b (set @cf/black-forest-labs/flux-1-schnell to go back)
  CF_PROMPT_MAX    longest prompt sent to Cloudflare in characters, default 2000. A longer prompt is cut at the last full sentence
                   that fits (the style, framing, characters and action fields come first, so light and mood are cut first).
  CF_STEPS         steps for the JSON model flux-1-schnell only, default 6 (the FLUX.2 klein models are fixed at 4)
"""
import base64
import io
import os
import time

FIELD_ORDER = ('style', 'framing', 'characters', 'action', 'setting', 'light', 'mood')
NEGATIVE_KEY = 'negative'
CF_DEFAULT_MODEL = '@cf/black-forest-labs/flux-2-klein-4b'
CF_PROMPT_MAX = 2000

# How each image model takes its input. 'text': one merged prompt text. 'fields': the merged prompt plus the listed package fields,
# each sent under the request field name on the right.
MODEL_INPUT = {
    'qwen-image': {'mode': 'fields', 'send': {'negative': 'negative_prompt'}},
    'flux-1-dev': {'mode': 'text'},
    'flux-3-image-klein': {'mode': 'text'},
    '@cf/black-forest-labs/flux-2-klein-4b': {'mode': 'text'},
    '@cf/black-forest-labs/flux-2-klein-9b': {'mode': 'text'},
    '@cf/black-forest-labs/flux-1-schnell': {'mode': 'text'},
}


def log(*a):
    print('[image-fields]', *a, flush=True)


def _s(v):
    if isinstance(v, (list, tuple)):
        v = ', '.join(str(x).strip() for x in v if str(x).strip())
    return str(v if v is not None else '').strip()


def clean(raw):
    """{field: text} with empty values dropped and whitespace tidied. Anything that is not a dict gives {}."""
    out = {}
    if isinstance(raw, dict):
        for k, v in raw.items():
            key = _s(k).lower().replace(' ', '_')
            val = ' '.join(_s(v).split())
            if key and val:
                out[key] = val
    return out


def scene_fields(scene, defaults=None):
    """The image fields of one package scene (scene['image'], or a dict in image_fields / image_prompt), on top of the package defaults.
    None when the scene has no fields (an older package with one image_prompt text)."""
    raw = None
    if isinstance(scene, dict):
        for key in ('image', 'image_fields', 'image_prompt'):
            if isinstance(scene.get(key), dict):
                raw = scene[key]
                break
    if raw is None:
        return None
    fields = dict(defaults or {})
    fields.update(clean(raw))
    return fields or None


def _sentence(t):
    t = ' '.join(str(t).split())
    if t and t[-1] not in '.!?':
        t += '.'
    return t


def merge(fields):
    """All the fields as ONE text, for a model that takes plain text: the known fields in FIELD_ORDER, then any extra field in the order
    given, one sentence each. The negative field is not part of it."""
    parts, done = [], set()
    for k in FIELD_ORDER:
        if fields.get(k):
            parts.append(_sentence(fields[k]))
            done.add(k)
    for k, v in fields.items():
        if k not in done and k != NEGATIVE_KEY and v:
            parts.append(_sentence(v))
    return ' '.join(parts)


class FieldPrompt(str):
    """A prompt text (the merged fields, plus any style prefix the renderer put in front) that also carries the package fields."""

    def __new__(cls, text, fields=None):
        obj = str.__new__(cls, text)
        obj.fields = dict(fields or {})
        return obj


def fields_of(prompt):
    return getattr(prompt, 'fields', None) or None


def model_input(model, prompt):
    """The request fields for a model: {'prompt': text} for a plain-text model, and for a multi-field model also the other package fields
    under the names that model takes."""
    spec = MODEL_INPUT.get(model) or {'mode': 'text'}
    out = {'prompt': str(prompt)}
    fields = fields_of(prompt)
    if fields and spec.get('mode') == 'fields':
        for src, dst in (spec.get('send') or {}).items():
            if fields.get(src):
                out[dst] = fields[src]
    return out


# ----------------------------------------------------------------------------- Cloudflare
def cf_model():
    return (os.environ.get('CF_IMAGE_MODEL') or CF_DEFAULT_MODEL).strip()


def cf_prompt_max():
    try:
        return max(200, int(os.environ.get('CF_PROMPT_MAX') or CF_PROMPT_MAX))
    except ValueError:
        return CF_PROMPT_MAX


def _cut(text, limit):
    """At most `limit` characters, ending at the last full sentence that fits (the hard cut only when no sentence end is near)."""
    if len(text) <= limit:
        return text
    head = text[:limit]
    i = max(head.rfind('. '), head.rfind('! '), head.rfind('? '))
    return head[:i + 1] if i > limit * 0.6 else head


def _cf_size(rh):
    w = int(getattr(rh, 'GEN_W', 1024) or 1024)
    h = int(getattr(rh, 'GEN_H', 1024) or 1024)

    def snap(v):
        return max(256, min(1920, int(round(v / 16.0)) * 16))
    return snap(w), snap(h)


def cloudflare_provider(rh):
    import requests
    from PIL import Image

    def post(model, acct, tok, text, w, h):
        url = 'https://api.cloudflare.com/client/v4/accounts/' + acct + '/ai/run/' + model
        head = {'Authorization': 'Bearer ' + tok}
        if 'flux-2' in model:
            # the FLUX.2 models take multipart form data, even for a prompt alone; steps are fixed at 4
            form = {'prompt': (None, text), 'width': (None, str(w)), 'height': (None, str(h))}
            return requests.post(url, headers=head, files=form, timeout=180)
        steps = int(os.environ.get('CF_STEPS') or 6)
        return requests.post(url, headers=head, json={'prompt': text, 'steps': steps}, timeout=120)

    def img_cloudflare(prompt, **_):
        cf_rate_limited = False
        accts = rh.cf_accounts()
        if not accts:
            raise RuntimeError('Cloudflare keys not set')
        model = cf_model()
        full = model_input(model, prompt)['prompt']
        text = _cut(full, cf_prompt_max())
        if len(text) < len(full):
            rh.log('cloudflare prompt cut from ' + str(len(full)) + ' to ' + str(len(text)) + ' characters')
        w, h = _cf_size(rh)
        with rh._lock:
            live = [a for a in accts if a[0] not in rh._cf_dead]
            turn = rh._cf_turn[0]
            rh._cf_turn[0] += 1
        if not live:
            raise RuntimeError('Cloudflare HTTP 429: every account is out of its daily allowance')
        for k in range(len(live)):
            label, acct, tok = live[(turn + k) % len(live)]
            r = post(model, acct, tok, text, w, h)
            if r.status_code in (401, 403, 429):
                body = r.text[:300]
                low = body.lower()
                daily = (r.status_code != 429) or ('daily' in low) or ('4006' in low) or ('neurons' in low)
                rh.log('cloudflare ' + label + ' HTTP ' + str(r.status_code) + ': ' + body[:200])
                if daily:
                    with rh._lock:
                        if label not in rh._cf_dead:
                            rh._cf_dead.add(label)
                            rh.log('cloudflare ' + label + ' is used up or blocked, switching to the next account')
                else:
                    cf_rate_limited = True
                    time.sleep(3)
                continue
            if r.status_code != 200:
                raise RuntimeError('Cloudflare HTTP ' + str(r.status_code) + ': ' + r.text[:200])
            ctype = (r.headers.get('content-type') or '').lower()
            if ctype.startswith('image/'):
                im = Image.open(io.BytesIO(r.content))
            else:
                data = r.json()
                res = data.get('result')
                b64 = res.get('image') if isinstance(res, dict) else data.get('image')
                if not b64:
                    raise RuntimeError('Cloudflare returned no image: ' + str(data)[:200])
                im = Image.open(io.BytesIO(base64.b64decode(b64)))
            im.load()
            rh.log('cloudflare ' + label + ' made an image (' + model.split('/')[-1] + ', ' + str(w) + 'x' + str(h) + ')')
            return im
        with rh._lock:
            alive = [x for x in accts if x[0] not in rh._cf_dead]
        if not alive:
            raise RuntimeError('Cloudflare HTTP 429: every account is out of its daily allowance')
        if cf_rate_limited:
            raise RuntimeError('Cloudflare was busy for a moment, will retry')
        raise RuntimeError('Cloudflare was busy for a moment, will retry')

    return img_cloudflare


# ----------------------------------------------------------------------------- install
def install(rh):
    """Wires the fields into the renderer module rh (render_hindi). Call it after nvidia_image.install(rh)."""
    rh.PROVIDERS['cloudflare'] = cloudflare_provider(rh)
    state = {'fields': []}
    orig_make = rh.make_images
    orig_gen = rh.generate_image

    def make_images(scenes, *a, **kw):
        state['fields'] = [(s.get('image_fields') if isinstance(s, dict) else None) for s in scenes]
        n = sum(1 for f in state['fields'] if f)
        rh.log('image fields: ' + str(n) + ' of ' + str(len(scenes)) + ' scenes carry fields, the others use their single prompt text')
        return orig_make(scenes, *a, **kw)

    def generate_image(idx, prompt, compact, order):
        fl = state['fields']
        f = fl[idx] if 0 <= idx < len(fl) else None
        if f and isinstance(f, dict):
            prompt = FieldPrompt(prompt, f)
        return orig_gen(idx, prompt, compact, order)

    rh.make_images = make_images
    rh.generate_image = generate_image
    patched = 'Cloudflare ' + cf_model().split('/')[-1] + ' (prompt limit ' + str(cf_prompt_max()) + ' characters)'
    try:
        from pipeline import nvidia_image as nv
        orig_shapes = nv._shapes

        def shapes(model, prompt, *a, **kw):
            bodies = orig_shapes(model, prompt, *a, **kw)
            extra = model_input(model, prompt)
            for dst, val in extra.items():
                if dst == 'prompt':
                    continue
                for b in bodies:
                    if dst in b:
                        b[dst] = val + ', ' + str(b[dst])
            return bodies

        nv._shapes = shapes
        patched += ', NVIDIA Qwen-Image negative field'
    except Exception as e:  # noqa
        log('NVIDIA field mapping not installed: ' + str(e)[:150])
    log('installed: ' + patched + '; plain-text models get the merged fields as one text')
