#!/usr/bin/env python3
"""Model-aware image input for the Hindi renderer (installed by run_hindi.py).

A package scene describes its picture with FIELDS (pipeline/package.py): framing, characters, action, setting, light, mood, style and an
optional negative. Every image model gets those fields in the form it takes:
  - a model that takes PLAIN TEXT (FLUX.2 [klein] 4B on Cloudflare, FLUX.1 schnell, FLUX.1 dev, FLUX 3 Image Klein) gets ONE text: the fields
    merged in FIELD_ORDER, one sentence each. FLUX.2 klein weighs what comes first most, so the picture (framing, who is in it, what they do)
    comes first and the art style sentence comes last. The negative, refs and ref_note fields are never part of that text;
  - a model that takes SEVERAL FIELDS (Qwen-Image: prompt + negative_prompt) gets the merged text and the other fields as their own
    request fields (the package negative is added in front of the provider's default negative prompt).

REFERENCE IMAGES (Cloudflare FLUX.2 klein takes up to 4, as input_image_0 .. input_image_3, each at most 512 px on a side):
  - the package may carry "reference_sheets": {id: {fields}}, one picture per recurring character, animal, object or place. They are made
    FIRST (same providers, same fields as a scene) and kept in memory, shrunk to REF_SIDE px;
  - a scene lists the references it wants in its image fields: "refs": ["guide", "forest", "scene:8"] (a sheet id, or "scene:N" = the picture
    of an EARLIER scene, N counted from 1) and a "ref_note" that says what each image is, in the order of refs ("Image 0 is the guide ...").
    At most 4 refs. The note is put in front of the text only when ALL the references could be attached; otherwise the picture is made
    from the text alone, which is why every prompt still describes everything it shows. A scene that waits for an earlier scene picture
    starts when that picture is ready (the other scenes keep running meanwhile);
  - providers that take no reference images (every other provider) ignore refs and ref_note.

How it is wired, without changing the big renderer file:
  - the picture prompt travels as a FieldPrompt: a str (the merged text, so every plain-text provider and every old code path works as before)
    that also carries .fields (the package fields). pipeline/package.py puts the fields on every scene as image_fields;
  - install(rh) wraps rh.make_images and rh.generate_image so a scene with fields hands a FieldPrompt to the providers, the reference sheets
    are made before the scenes, and every finished scene picture is kept for later "scene:N" references;
  - install(rh) replaces the 'cloudflare' provider with one that calls the model in CF_IMAGE_MODEL (default FLUX.2 [klein] 4B,
    @cf/black-forest-labs/flux-2-klein-4b). The FLUX.2 models take multipart form data (prompt, width, height, input images; the 4 steps are
    fixed), the older flux-1-schnell takes JSON (prompt, steps). The account rotation and the daily-limit handling are the same as before;
  - install(rh) also wraps pipeline/nvidia_image._shapes so Qwen-Image gets the package negative as its own negative_prompt field.
The reference sheets are read from the PACKAGE environment variable (the package JSON the workflow exports).

Environment (all optional):
  CF_IMAGE_MODEL   Cloudflare model id, default @cf/black-forest-labs/flux-2-klein-4b (set @cf/black-forest-labs/flux-1-schnell to go back)
  CF_PROMPT_MAX    longest prompt sent to Cloudflare in characters, default 2000. A longer prompt is cut at the last full sentence
                   that fits.
  CF_STEPS         steps for the JSON model flux-1-schnell only, default 6 (the FLUX.2 klein models are fixed at 4)
  REF_SIDE         longest side in pixels of a reference image, default 480 (Cloudflare takes at most 512)
  REF_WAIT         seconds a scene waits for an earlier scene picture it uses as a reference, default 420
"""
import base64
import io
import os
import threading
import time

FIELD_ORDER = ('framing', 'characters', 'action', 'setting', 'light', 'mood', 'style')
NEGATIVE_KEY = 'negative'
REFS_KEY = 'refs'
REF_NOTE_KEY = 'ref_note'
NON_TEXT = (NEGATIVE_KEY, REFS_KEY, REF_NOTE_KEY)   # fields that are never merged into the prompt text
MAX_REFS = 4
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

_REFS = {}          # reference id ('guide', 'scene:8') -> PNG bytes
_REF_EVENTS = {}    # 'scene:N' -> Event, set when the attempts for that scene are over
_REF_LOCK = threading.Lock()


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
    given, one sentence each. The negative, refs and ref_note fields are not part of it."""
    parts, done = [], set()
    for k in FIELD_ORDER:
        if fields.get(k):
            parts.append(_sentence(fields[k]))
            done.add(k)
    for k, v in fields.items():
        if k not in done and k not in NON_TEXT and v:
            parts.append(_sentence(v))
    return ' '.join(parts)


def parse_refs(value):
    """['guide', 'forest', 'scene:8'] from a list or from the comma text the field cleaning makes of it."""
    items = [str(x) for x in value] if isinstance(value, (list, tuple)) else str(value or '').replace(';', ',').split(',')
    out = []
    for x in items:
        x = x.strip()
        if x and x not in out:
            out.append(x)
    return out


def sent_len(fields):
    """Characters sent to a model that takes reference images: the merged text plus the ref_note that goes in front of it."""
    n = len(merge(fields))
    if parse_refs(fields.get(REFS_KEY)) and fields.get(REF_NOTE_KEY):
        n += len(_sentence(fields[REF_NOTE_KEY])) + 1
    return n


def sheet_fields(raw, defaults=None):
    """{sheet id: fields} from the package's reference_sheets, each on top of the package defaults."""
    out = {}
    if isinstance(raw, dict):
        for sid, val in raw.items():
            sid = _s(sid)
            f = dict(defaults or {})
            f.update(clean(val))
            f.pop(REFS_KEY, None)
            f.pop(REF_NOTE_KEY, None)
            if sid and merge(f):
                out[sid] = f
    return out


def ref_problem(fields, idx, sheets):
    """'' when the refs of scene idx (counted from 0) are usable, else a short reason. Used by pipeline/package.py before a run starts."""
    ids = parse_refs(fields.get(REFS_KEY))
    if not ids:
        return ''
    if len(ids) > MAX_REFS:
        return 'asks for %d reference images, the model takes %d' % (len(ids), MAX_REFS)
    for rid in ids:
        if rid.startswith('scene:'):
            try:
                n = int(rid[6:])
            except ValueError:
                return 'has a bad reference "%s"' % rid
            if not 1 <= n <= idx:
                return 'reference "%s" must be an earlier scene (scenes count from 1)' % rid
        elif rid not in sheets:
            return 'reference "%s" is not in reference_sheets' % rid
    if not fields.get(REF_NOTE_KEY):
        return 'has refs but no ref_note (say what each image is, in the order of refs)'
    return ''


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


# ----------------------------------------------------------------------------- reference images
def ref_side():
    try:
        return max(64, min(512, int(os.environ.get('REF_SIDE') or 480)))
    except ValueError:
        return 480


def png_bytes(im):
    """PNG bytes of a picture shrunk so its longest side is at most REF_SIDE pixels."""
    from PIL import Image
    im = im.convert('RGB')
    w, h = im.size
    side = ref_side()
    if max(w, h) > side:
        k = side / float(max(w, h))
        im = im.resize((max(1, int(w * k)), max(1, int(h * k))), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, 'PNG')
    return buf.getvalue()


def collect_refs(ids):
    """The PNG bytes of every reference id in order, or None when one of them is not available (then no reference is sent at all, so the
    image numbers in the ref_note never point at the wrong picture). Waits for an earlier scene picture that is still being made."""
    try:
        wait = float(os.environ.get('REF_WAIT') or 420)
    except ValueError:
        wait = 420.0
    blobs = []
    for rid in ids:
        ev = _REF_EVENTS.get(rid)
        if ev is not None and not ev.is_set():
            ev.wait(wait)
        with _REF_LOCK:
            b = _REFS.get(rid)
        if b is None:
            return None
        blobs.append(b)
    return blobs


def sheets_from_env():
    """The package's reference sheets, read from the PACKAGE environment variable (the workflow exports the package JSON there)."""
    import json
    raw = (os.environ.get('PACKAGE') or '').strip()
    if not raw:
        return {}
    try:
        b = json.loads(raw)
    except ValueError:
        return {}
    if not isinstance(b, dict):
        return {}
    return sheet_fields(b.get('reference_sheets'), clean(b.get('image_defaults')))


def make_sheets(rh, sheets, gen, order, n_scenes):
    """Makes every reference sheet once, before the scenes, with the normal providers. A sheet that cannot be made is skipped: the scenes
    that want it are then made from their text alone."""
    from concurrent.futures import ThreadPoolExecutor
    folder = os.path.join(getattr(rh, 'WORK', 'work'), 'refs')
    try:
        os.makedirs(folder, exist_ok=True)
    except OSError:
        pass

    def one(item):
        k, sid = item
        f = sheets[sid]
        text = merge(f)
        compact = 'illustration, no text. ' + ' '.join(text.split()[:42])
        try:
            im, name = gen(n_scenes + k, FieldPrompt(text, f), compact, order)
        except Exception as e:  # noqa
            rh.log('reference sheet "' + sid + '" failed: ' + str(e)[:150])
            return
        if im is None:
            rh.log('reference sheet "' + sid + '" could not be made, scenes that use it are made from their text')
            return
        with _REF_LOCK:
            _REFS[sid] = png_bytes(im)
        try:
            im.convert('RGB').save(os.path.join(folder, sid.replace('/', '_') + '.png'))
        except Exception:  # noqa
            pass
        rh.log('reference sheet "' + sid + '" ready via ' + str(name))

    with ThreadPoolExecutor(max_workers=3) as ex:
        list(ex.map(one, list(enumerate(sheets))))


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

    def post(model, acct, tok, text, w, h, blobs=None):
        url = 'https://api.cloudflare.com/client/v4/accounts/' + acct + '/ai/run/' + model
        head = {'Authorization': 'Bearer ' + tok}
        if 'flux-2' in model:
            # the FLUX.2 models take multipart form data, even for a prompt alone; steps are fixed at 4.
            # Reference pictures go in as input_image_0 .. input_image_3 (binary).
            form = {'prompt': (None, text), 'width': (None, str(w)), 'height': (None, str(h))}
            for i, b in enumerate(blobs or []):
                form['input_image_' + str(i)] = ('ref' + str(i) + '.png', b, 'image/png')
            return requests.post(url, headers=head, files=form, timeout=180)
        steps = int(os.environ.get('CF_STEPS') or 6)
        return requests.post(url, headers=head, json={'prompt': text, 'steps': steps}, timeout=120)

    def img_cloudflare(prompt, **_):
        cf_rate_limited = False
        accts = rh.cf_accounts()
        if not accts:
            raise RuntimeError('Cloudflare keys not set')
        model = cf_model()
        fields = fields_of(prompt) or {}
        ids = parse_refs(fields.get(REFS_KEY))[:MAX_REFS]
        blobs = None
        if ids and 'flux-2' in model:
            blobs = collect_refs(ids)
            if blobs is None:
                rh.log('reference images not all available (' + ', '.join(ids) + '), this picture is made from the text alone')
        full = model_input(model, prompt)['prompt']
        if blobs and fields.get(REF_NOTE_KEY):
            full = _sentence(fields[REF_NOTE_KEY]) + ' ' + full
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
            r = post(model, acct, tok, text, w, h, blobs)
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
            rh.log('cloudflare ' + label + ' made an image (' + model.split('/')[-1] + ', ' + str(w) + 'x' + str(h) +
                   (', ' + str(len(blobs)) + ' reference images' if blobs else '') + ')')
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
        order = kw.get('order') if 'order' in kw else (a[2] if len(a) > 2 else None)
        with _REF_LOCK:
            _REFS.clear()
            _REF_EVENTS.clear()
            for i in range(len(scenes)):
                _REF_EVENTS['scene:' + str(i + 1)] = threading.Event()
        try:
            sheets = sheets_from_env()
            if sheets and order:
                rh.log('making ' + str(len(sheets)) + ' reference sheets first: ' + ', '.join(sheets))
                make_sheets(rh, sheets, orig_gen, list(order), len(scenes))
        except Exception as e:  # noqa
            rh.log('reference sheets skipped: ' + str(e)[:200])
        return orig_make(scenes, *a, **kw)

    def generate_image(idx, prompt, compact, order):
        fl = state['fields']
        f = fl[idx] if 0 <= idx < len(fl) else None
        if f and isinstance(f, dict):
            prompt = FieldPrompt(prompt, f)
        im, name = None, None
        try:
            im, name = orig_gen(idx, prompt, compact, order)
        finally:
            key = 'scene:' + str(idx + 1)
            if im is not None:
                try:
                    with _REF_LOCK:
                        _REFS[key] = png_bytes(im)
                except Exception:  # noqa
                    pass
            ev = _REF_EVENTS.get(key)
            if ev is not None:
                ev.set()
        return im, name

    rh.make_images = make_images
    rh.generate_image = generate_image
    patched = 'Cloudflare ' + cf_model().split('/')[-1] + ' (prompt limit ' + str(cf_prompt_max()) + ' characters, up to ' + str(MAX_REFS) + ' reference images)'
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
