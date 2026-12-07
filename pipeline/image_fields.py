#!/usr/bin/env python3
"""Model-aware image input for the Hindi renderer (installed by run_hindi.py).

A package scene describes its picture with FIELDS (pipeline/package.py): framing, characters, action, setting, light, mood, style and an
optional negative. Every image model gets those fields in the form it takes:
  - a model that takes PLAIN TEXT (FLUX.2 [klein] 4B on Cloudflare, FLUX.1 schnell, FLUX.1 dev, FLUX 3 Image Klein) gets ONE text: the fields
    merged in FIELD_ORDER, one sentence each. FLUX.2 klein weighs what comes first most, so the picture (framing, who is in it, what they do)
    comes first and the art style sentence comes last. The negative, refs, ref_note, kind, label and take fields are never part of that text;
  - a model that takes SEVERAL FIELDS (Qwen-Image: prompt + negative_prompt) gets the merged text and the other fields as their own
    request fields (the package negative is added in front of the provider's default negative prompt).

REFERENCE IMAGES (Cloudflare FLUX.2 klein takes up to 4, as input_image_0 .. input_image_3, each smaller than 512 px on a side).
How klein uses them: the API has ONE text field. A reference image has no text of its own, so the prompt is the only place that says what each
image is for ("Image 0 is ..., image 1 is ..."; images are numbered from 0 in the order they are sent). Without that sentence the model copies
everything a reference shows: pose, background, number of figures and style. So this module writes that sentence itself (the REFERENCE NOTE)
from the description every reference carries, and the scene text then only has to say what is new (pose, action, place, light).

  - the package carries "reference_sheets": {id: {fields}}, one picture per recurring character, animal, object or place. They are made FIRST
    (same providers, same fields as a scene), only when a scene uses them, and kept in memory, shrunk to REF_SIDE px. Each sheet may carry three
    description fields (never part of the picture text):
        kind   character | animal | object | place   (guessed from the sheet text when missing; a sheet that shows several figures is
                                                       'group' and is NEVER attached, because the model copies the lineup)
        label  what the picture shows, as a short noun phrase: "the guide", "the lion", "the forest clearing" (guessed when missing)
        take   what to take from it ("its look (face, body shape, clothes)"); a default per kind when missing
  - a scene lists the references it wants: "refs": ["guide", "forest", "scene:8|the tree and the light"]. An entry is a sheet id, or
    "scene:N" = the picture of an EARLIER scene (N counted from 1), optionally followed by | and what to take from it (no commas in it).
    A "scene:N" entry is used only when N is the scene right before this one (the same cast and camera continuing), because the model copies the
    whole earlier picture, dead characters included; set REF_SCENE_ANY=on to allow any earlier scene.
  - the REFERENCE PLAN is applied at run time to whatever the scene lists: group sheets are dropped, subjects (characters, animals, objects)
    come first, then the place, then an earlier scene picture; at most REF_SUBJECTS subjects and REF_MAX images in all; an image that is not
    available (its sheet failed) is skipped and the rest are renumbered, so the note never points at the wrong picture. A scene that waits for
    an earlier scene picture starts when that picture is ready (the other scenes keep running meanwhile).
  - the REFERENCE NOTE is put in front of the text: "Image 0 is the guide: take only its look (face, body shape, clothes). Image 1 is the forest:
    take only the look of the place (trees, ground, colors). The pose, action, place and number of figures come from the text below." When the
    text is long, a compact note ("Image 0: the guide. Image 1: the forest. Pose and place come from the text.") is used so the 2000 character
    limit never cuts the art style sentence. A ref_note written in the package is accepted but ignored: the note is built from the sheets;
  - providers that take no reference images (every other provider) ignore refs.

How it is wired, without changing the big renderer file:
  - the picture prompt travels as a FieldPrompt: a str (the merged text, so every plain-text provider and every old code path works as before)
    that also carries .fields (the package fields) and .scene_no. pipeline/package.py puts the fields on every scene as image_fields;
  - install(rh) wraps rh.make_images and rh.generate_image so a scene with fields hands a FieldPrompt to the providers, the reference sheets
    are made before the scenes, and every finished scene picture is kept for later "scene:N" references;
  - install(rh) replaces the 'cloudflare' provider with one that calls the model in CF_IMAGE_MODEL (default FLUX.2 [klein] 4B,
    @cf/black-forest-labs/flux-2-klein-4b). The FLUX.2 models take multipart form data (prompt, width, height, input images; the 4 steps are
    fixed), the older flux-1-schnell takes JSON (prompt, steps). The account rotation and the daily-limit handling are the same as before;
  - install(rh) also wraps pipeline/nvidia_image._shapes so Qwen-Image gets the package negative as its own negative_prompt field.
The reference sheets are read from the PACKAGE environment variable (the package JSON the workflow exports).

DEBUG FILES (for the next round of improving prompts and instructions): every finished picture is saved in full size under work/debug and the
workflow uploads that folder as the "run-debug" artifact (the reference sheets are also kept in work/refs):
  work/debug/sheets/<id>.png + <id>.json    the reference sheet picture, its fields and its kind / label / take
  work/debug/scenes/NN.png + NN.json        the scene picture, the package fields, the text really sent to Cloudflare, the references really used

Environment (all optional):
  CF_IMAGE_MODEL   Cloudflare model id, default @cf/black-forest-labs/flux-2-klein-4b (set @cf/black-forest-labs/flux-1-schnell to go back)
  CF_PROMPT_MAX    longest prompt sent to Cloudflare in characters, default 2000. A longer prompt is cut at the last full sentence
                   that fits.
  CF_STEPS         steps for the JSON model flux-1-schnell only, default 6 (the FLUX.2 klein models are fixed at 4)
  REF_SIDE         longest side in pixels of a reference image, default 480 (Cloudflare takes less than 512)
  REF_WAIT         seconds a scene waits for an earlier scene picture it uses as a reference, default 420
  REF_MAX          most reference images in one picture, default 3 (the model takes 4)
  REF_SUBJECTS     most character / animal / object references in one picture, default 2 (more of them blend into the same face)
  REF_SCENE_ANY    on = a "scene:N" reference may point at any earlier scene, default off (only the scene right before)
"""
import base64
import io
import os
import re
import threading
import time

FIELD_ORDER = ('framing', 'characters', 'action', 'setting', 'light', 'mood', 'style')
NEGATIVE_KEY = 'negative'
REFS_KEY = 'refs'
REF_NOTE_KEY = 'ref_note'
SHEET_KEYS = ('kind', 'label', 'take')               # description of a reference sheet
NON_TEXT = (NEGATIVE_KEY, REFS_KEY, REF_NOTE_KEY) + SHEET_KEYS   # fields that are never merged into the prompt text
MAX_REFS = 4
CF_DEFAULT_MODEL = '@cf/black-forest-labs/flux-2-klein-4b'
CF_PROMPT_MAX = 2000
KINDS = ('character', 'animal', 'object', 'place')
SUBJECT_KINDS = ('character', 'animal', 'object')
DEFAULT_TAKE = {
    'character': 'its look (face, body shape, clothes)',
    'animal': 'its look (fur, mane, face, body shape)',
    'object': 'its shape, materials and colors',
    'place': 'the look of the place (trees, ground, colors)',
    'scene': 'the place, the light and the art style, not its figures',
}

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
_PARSE_SHEETS = None   # the sheets of the package being checked (set by ref_problem)
_SHEET_META = {}    # sheet id -> {'kind', 'label', 'take'} of the package being rendered (set in make_images)


def log(*a):
    print('[image-fields]', *a, flush=True)


def _s(v):
    if isinstance(v, (list, tuple)):
        v = ', '.join(str(x).strip() for x in v if str(x).strip())
    return str(v if v is not None else '').strip()


def _env_int(name, default, lo, hi):
    try:
        return max(lo, min(hi, int(os.environ.get(name) or default)))
    except ValueError:
        return default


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
    given, one sentence each. The negative, refs, ref_note, kind, label and take fields are not part of it."""
    parts, done = [], set()
    for k in FIELD_ORDER:
        if fields.get(k):
            parts.append(_sentence(fields[k]))
            done.add(k)
    for k, v in fields.items():
        if k not in done and k not in NON_TEXT and v:
            parts.append(_sentence(v))
    return ' '.join(parts)


# ----------------------------------------------------------------------------- reference plan
def parse_ref_items(value):
    """[(id, take)] from a list or from the comma text the field cleaning makes of it. 'scene:8|the tree and the light' gives
    ('scene:8', 'the tree and the light'); a sheet id may carry a take the same way."""
    items = [str(x) for x in value] if isinstance(value, (list, tuple)) else str(value or '').replace(';', ',').split(',')
    out, seen = [], set()
    for x in items:
        rid, _, take = x.strip().partition('|')
        rid, take = rid.strip(), take.strip()
        if rid and rid not in seen:
            seen.add(rid)
            out.append((rid, take))
    return out


def parse_refs(value):
    """['guide', 'forest', 'scene:8'] (ids only)."""
    return [rid for rid, _ in parse_ref_items(value)]


_FIGS = re.compile(r'\bexactly\s+(two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:\w+\s+)?(?:figures|characters|people|friends)\b', re.I)


def _guess_kind(sid, f):
    t = (f.get('characters') or '').strip().lower()
    if 'group' in sid.lower() or _FIGS.search(t):
        return 'group'
    if t.startswith('one animal') or t.startswith('the animal'):
        return 'animal'
    if t.startswith('one object') or t.startswith('one subject'):
        return 'object'
    if 'scenery' in t or 'empty clearing' in t or 'no figure' in t or not t:
        return 'place'
    return 'character'


def _guess_label(sid, f, kind):
    t = (f.get('characters') or '').strip()
    m = re.match(r'^(?:one|a|an)\s+(?:figure|animal|object|subject)\s*[,:]\s*([^,]{3,70})', t, re.I)
    if m and kind != 'place':
        return m.group(1).strip().rstrip('.')
    return 'the ' + sid.replace('_', ' ').replace('-', ' ').strip()


def sheet_meta(sheets):
    """{sheet id: {'kind', 'label', 'take'}} from the reference sheets: what the package wrote, else a guess from the sheet text."""
    out = {}
    for sid, f in (sheets or {}).items():
        kind = _s(f.get('kind')).lower()
        if kind not in KINDS and kind != 'group':
            kind = _guess_kind(sid, f)
        label = _s(f.get('label')) or _guess_label(sid, f, kind)
        take = _s(f.get('take')) or DEFAULT_TAKE.get(kind, DEFAULT_TAKE['character'])
        out[sid] = {'kind': kind, 'label': label[:70], 'take': take, 'chars': (f.get('characters') or '').lower()}
    return out


def ref_candidates(items, meta, scene_no=None, scene_chars=''):
    """The references a scene asked for, in the order they should be tried: subjects first (the listed order), then the place, then an
    earlier scene picture. A group sheet is not attached (the model copies the lineup); it is replaced by the single-figure sheets of the
    characters it shows, ordered by who the scene text mentions first, after the subjects the scene listed itself. Unknown ids are dropped; an
    earlier scene picture is kept only when it is the scene right before this one (or REF_SCENE_ANY is on).
    Returns (candidates, dropped reasons)."""
    cands, dropped = [], []
    any_scene = (os.environ.get('REF_SCENE_ANY') or '').strip().lower() in ('1', 'on', 'true', 'yes')
    listed = set(rid for rid, _ in items)
    text = (scene_chars or '').lower()
    expanded = []
    for rid, take in items:
        m = meta.get(rid)
        if m and m['kind'] == 'group':
            for sid2, m2 in meta.items():
                if sid2 in listed or sid2 in [e[0] for e in expanded] or m2['kind'] not in SUBJECT_KINDS:
                    continue
                pos = m['chars'].find(m2['label'].lower())
                if pos >= 0:
                    seen = text.find(m2['label'].lower())
                    expanded.append((sid2, seen if seen >= 0 else 10 ** 6 + pos, m2))
    expanded.sort(key=lambda e: e[1])
    for rid, take in items:
        if rid.startswith('scene:'):
            try:
                n = int(rid[6:])
            except ValueError:
                continue
            if scene_no and not any_scene and n != scene_no - 1:
                dropped.append(rid + ' (not the scene right before)')
                continue
            cands.append({'id': rid, 'kind': 'scene', 'label': 'an earlier picture', 'take': take or DEFAULT_TAKE['scene']})
            continue
        m = meta.get(rid)
        if not m:
            dropped.append(rid + ' (unknown sheet)')
            continue
        if m['kind'] == 'group':
            dropped.append(rid + ' (group sheet: replaced by single-figure sheets)')
            continue
        cands.append({'id': rid, 'kind': m['kind'], 'label': m['label'], 'take': take or m['take']})
    for sid2, _, m2 in expanded:
        cands.append({'id': sid2, 'kind': m2['kind'], 'label': m2['label'], 'take': m2['take']})
    rank = {'character': 0, 'animal': 0, 'object': 0, 'place': 1, 'scene': 2}
    cands.sort(key=lambda c: rank.get(c['kind'], 1))
    return cands, dropped


def can_add(chosen, cand):
    cap = _env_int('REF_MAX', 3, 1, MAX_REFS)
    subj = _env_int('REF_SUBJECTS', 2, 1, MAX_REFS)
    if len(chosen) >= cap:
        return False
    if cand['kind'] in SUBJECT_KINDS and sum(1 for c in chosen if c['kind'] in SUBJECT_KINDS) >= subj:
        return False
    return True


def build_note(refs, compact=False):
    """The sentence that tells the model what each reference image is for (images are numbered from 0 in the order they are sent)."""
    if not refs:
        return ''
    if compact:
        return ' '.join('Image %d: %s.' % (i, r['label']) for i, r in enumerate(refs)) + ' Pose and place come from the text.'
    return ' '.join('Image %d is %s: take only %s.' % (i, r['label'], r['take']) for i, r in enumerate(refs)) + \
        ' The pose, action, place and number of figures come from the text below.'


def compose(body, refs, limit):
    """(text to send, references to send): the reference note in front of the scene text, in its full form when it fits, else compact; when even the
    compact note does not fit, no reference is sent and the text goes alone (the 2000 character cut never takes the art style sentence)."""
    if not refs:
        return body, []
    for compact in (False, True):
        note = build_note(refs, compact)
        if len(note) + 1 + len(body) <= limit:
            return note + ' ' + body, refs
    return body, []


def sent_len(fields, sheets=None):
    """Characters sent to a model that takes reference images: the merged text plus the reference note that goes in front of it (the note is
    built the way the renderer builds it when every reference is available; compact when the full note does not fit)."""
    body = merge(fields)
    items = parse_ref_items(fields.get(REFS_KEY))
    if not items:
        return len(body)
    if sheets is None:
        sheets = _PARSE_SHEETS
    meta = sheet_meta(sheets) if sheets is not None else {}
    cands, _ = ref_candidates(items, meta, None, fields.get('characters', ''))
    chosen = []
    for c in cands:
        if can_add(chosen, c):
            chosen.append(c)
    if sheets is None:      # no sheet information: assume the full note of the listed images
        return len(body) + 40 + 100 * len(items)
    if not chosen:
        return len(body)
    full = len(build_note(chosen)) + 1 + len(body)
    return full if full <= CF_PROMPT_MAX else len(build_note(chosen, True)) + 1 + len(body)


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
    """'' when the refs of scene idx (counted from 0) are usable, else a short reason. Used by pipeline/package.py before a run starts.
    The reference note is built by the renderer from the sheets, so a scene needs no ref_note."""
    global _PARSE_SHEETS
    _PARSE_SHEETS = sheets      # sent_len() of the same scene (package.py calls it next) uses these sheets to build the note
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
    return ''


class FieldPrompt(str):
    """A prompt text (the merged fields, plus any style prefix the renderer put in front) that also carries the package fields and the
    number of its scene (counted from 1, None for a reference sheet)."""

    def __new__(cls, text, fields=None, scene_no=None):
        obj = str.__new__(cls, text)
        obj.fields = dict(fields or {})
        obj.scene_no = scene_no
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
        return max(64, min(500, int(os.environ.get('REF_SIDE') or 480)))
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


def collect_one(rid):
    """The PNG bytes of one reference id, or None when it is not available. Waits for an earlier scene picture that is still being made."""
    try:
        wait = float(os.environ.get('REF_WAIT') or 420)
    except ValueError:
        wait = 420.0
    ev = _REF_EVENTS.get(rid)
    if ev is not None and not ev.is_set():
        ev.wait(wait)
    with _REF_LOCK:
        return _REFS.get(rid)


def collect_refs(ids):
    """Kept for older callers: the PNG bytes of every id in order, or None when one of them is not available."""
    blobs = []
    for rid in ids:
        b = collect_one(rid)
        if b is None:
            return None
        blobs.append(b)
    return blobs


def package_from_env():
    import json
    raw = (os.environ.get('PACKAGE') or '').strip()
    if not raw:
        return {}
    try:
        b = json.loads(raw)
    except ValueError:
        return {}
    return b if isinstance(b, dict) else {}


def sheets_from_env():
    """The package's reference sheets, read from the PACKAGE environment variable (the workflow exports the package JSON there)."""
    b = package_from_env()
    return sheet_fields(b.get('reference_sheets'), clean(b.get('image_defaults')))


def used_sheet_ids(field_list, meta):
    """Sheet ids that at least one scene would really attach (a sheet no scene uses, or a group sheet, is not made: it costs allowance)."""
    used = set()
    for f in field_list:
        if not f:
            continue
        cands, _ = ref_candidates(parse_ref_items(f.get(REFS_KEY)), meta, None, f.get('characters', ''))
        for c in cands:
            if not c['id'].startswith('scene:'):
                used.add(c['id'])
    return used


_SENT = {}    # scene number -> {'text', 'refs'} of what the Cloudflare provider really sent (kept for the debug files)


def debug_dir(rh, *parts):
    """work/debug/... folder, uploaded by the workflow as the "run-debug" artifact. Never raises."""
    folder = os.path.join(getattr(rh, 'WORK', 'work'), 'debug', *parts)
    try:
        os.makedirs(folder, exist_ok=True)
    except OSError:
        pass
    return folder


def save_debug(rh, name, im, info, folder_parts=('scenes',)):
    """Saves one picture (png) and a small json next to it: the fields, the text really sent, the references used, the provider."""
    try:
        import json as _json
        folder = debug_dir(rh, *folder_parts)
        if im is not None:
            im.convert('RGB').save(os.path.join(folder, name + '.png'))
        with open(os.path.join(folder, name + '.json'), 'w', encoding='utf-8') as fh:
            _json.dump(info, fh, ensure_ascii=False, indent=1, default=str)
    except Exception as e:  # noqa
        log('debug file not saved: ' + str(e)[:120])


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
        info = {'sheet': sid, 'provider': name, 'text': text, 'meta': _SHEET_META.get(sid), 'fields': f}
        save_debug(rh, sid.replace('/', '_'), im, info, ('sheets',))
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


def pick_refs(fields, scene_no, meta=None, rh=None):
    """The references that will really be sent for one picture: [{'id','kind','label','take','blob'}]. Applies the reference plan (group sheets
    dropped, subjects first, caps) and skips an image that is not available, so the numbering of the note always fits the images sent."""
    items = parse_ref_items(fields.get(REFS_KEY))
    if not items:
        return []
    cands, dropped = ref_candidates(items, _SHEET_META if meta is None else meta, scene_no, fields.get('characters', ''))
    chosen = []
    for c in cands:
        if not can_add(chosen, c):
            dropped.append(c['id'] + ' (over the reference limit)')
            continue
        blob = collect_one(c['id'])
        if blob is None:
            dropped.append(c['id'] + ' (not available)')
            continue
        chosen.append(dict(c, blob=blob))
    if dropped and rh is not None:
        rh.log('scene ' + str(scene_no) + ' references skipped: ' + '; '.join(dropped))
    return chosen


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
        body = model_input(model, prompt)['prompt']
        limit = cf_prompt_max()
        blobs, used = None, []
        if parse_ref_items(fields.get(REFS_KEY)) and 'flux-2' in model:
            refs = pick_refs(fields, getattr(prompt, 'scene_no', None), rh=rh)
            text, used = compose(body, refs, limit)
            if refs and not used:
                rh.log('reference note does not fit the ' + str(limit) + ' character limit, this picture is made from the text alone')
            blobs = [r['blob'] for r in used] or None
        else:
            text = body
        full = text
        text = _cut(full, limit)
        _SENT[getattr(prompt, 'scene_no', None) or ('sheet:' + str(abs(hash(text)) % 10**8))] = {
            'text': text, 'refs': [r2['id'] for r2 in used]}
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
                body_txt = r.text[:300]
                low = body_txt.lower()
                daily = (r.status_code != 429) or ('daily' in low) or ('4006' in low) or ('neurons' in low)
                rh.log('cloudflare ' + label + ' HTTP ' + str(r.status_code) + ': ' + body_txt[:200])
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
                   (', references: ' + ', '.join(r2['id'] for r2 in used) if used else '') + ')')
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
            _SHEET_META.clear()
            _SHEET_META.update(sheet_meta(sheets))
            for sid, m in _SHEET_META.items():
                rh.log('reference sheet "' + sid + '": ' + m['kind'] + ', ' + m['label'])
            wanted = used_sheet_ids(state['fields'], _SHEET_META)
            todo = dict((sid, f) for sid, f in sheets.items() if sid in wanted)
            skipped = [sid for sid in sheets if sid not in todo]
            if skipped:
                rh.log('reference sheets not made (group sheet or used by no scene): ' + ', '.join(skipped))
            if todo and order:
                rh.log('making ' + str(len(todo)) + ' reference sheets first: ' + ', '.join(todo))
                make_sheets(rh, todo, orig_gen, list(order), len(scenes))
        except Exception as e:  # noqa
            rh.log('reference sheets skipped: ' + str(e)[:200])
        return orig_make(scenes, *a, **kw)

    def generate_image(idx, prompt, compact, order):
        fl = state['fields']
        f = fl[idx] if 0 <= idx < len(fl) else None
        if f and isinstance(f, dict):
            prompt = FieldPrompt(prompt, f, idx + 1)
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
                sent = _SENT.get(idx + 1) or {}
                save_debug(rh, '%02d' % (idx + 1), im, {
                    'scene': idx + 1, 'provider': name, 'fields': f, 'sent_text': sent.get('text'),
                    'refs_sent': sent.get('refs'), 'prompt_text': str(prompt)})
            ev = _REF_EVENTS.get(key)
            if ev is not None:
                ev.set()
        return im, name

    rh.make_images = make_images
    rh.generate_image = generate_image
    patched = 'Cloudflare ' + cf_model().split('/')[-1] + ' (prompt limit ' + str(cf_prompt_max()) + ' characters, up to ' + \
        str(_env_int('REF_MAX', 3, 1, MAX_REFS)) + ' reference images with a built note)'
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
