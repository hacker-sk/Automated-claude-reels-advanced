#!/usr/bin/env python3
"""Model-aware image input for the Hindi renderer (installed by run_hindi.py).

A package scene describes its picture with FIELDS (pipeline/package.py): framing, characters, action, setting, light, mood, style and an
optional negative. Every image model gets those fields in the form it takes:
  - a model that takes PLAIN TEXT (FLUX.2 [klein] 4B on Cloudflare, FLUX.1 schnell, FLUX.1 dev, FLUX 3 Image Klein) gets ONE text: the fields
    merged in FIELD_ORDER, one sentence each. FLUX.2 klein weighs what comes first most, so the picture (framing, who is in it, what they do)
    comes first and the art style sentence comes last. The negative, refs, ref_note, kind, label, take and aka fields are never part of that text;
  - a model that takes SEVERAL FIELDS (Qwen-Image: prompt + negative_prompt) gets the merged text and the other fields as their own
    request fields (the package negative is added in front of the provider's default negative prompt).

PROMPT LENGTH (v2): a package scene may be as long as the picture needs, up to CF_PROMPT_MAX = 3500 characters of merged text (pipeline/package.py
stops the run above that). Qwen-Image gets the whole text. Cloudflare FLUX.2 klein takes at most CF_SEND_MAX = 2000, so the text is TRIMMED just
before it is sent there (trim_text): the mood goes first, then the setting and the light are shortened sentence by sentence and clause by clause;
framing, characters, action and the art style sentence are kept. Only if even that is not enough, the head of the text is cut at a sentence end
and the style sentence is put back at the end. The authored package is never changed.

REFERENCE IMAGES (Cloudflare FLUX.2 klein takes up to 4, as input_image_0 .. input_image_3, each smaller than 512 px on a side).
How klein uses them: the API has ONE text field. A reference image has no text of its own, so the prompt is the only place that says what each
image is for ("Image 0 is ..., image 1 is ..."; images are numbered from 0 in the order they are sent). Without that sentence the model copies
everything a reference shows: pose, background, number of figures and style. So this module writes that sentence itself (the REFERENCE NOTE)
from the description every reference carries, and the scene text then only has to say what is new (pose, action, place, light).

  - the package carries "reference_sheets": {id: {fields}}, one picture per recurring character, animal, object or place. They are made FIRST
    (same providers, same fields as a scene), only when a scene uses them, and kept in memory, shrunk to REF_SIDE px. Each sheet may carry
    description fields (never part of the picture text):
        kind   character | animal | object | place   (guessed from the sheet text when missing; a sheet that shows several figures is
                                                       'group' and is NEVER attached, because the model copies the lineup)
        label  what the picture shows, as a short noun phrase: "the guide", "the lion", "the forest clearing" (guessed when missing)
        take   what to take from it ("its look (face, body shape, clothes)"); a default per kind when missing
        aka    other names the scene text may use for it, comma separated ("the bucket, the clay jar"); optional
  - a scene lists the references it wants: "refs": ["guide", "forest", "scene:8|the tree and the light"]. An entry is a sheet id, or
    "scene:N" = the picture of an EARLIER scene (N counted from 1), optionally followed by | and what to take from it (no commas in it).
    A "scene:N" entry is used only when N is the scene right before this one (the same cast and camera continuing), because the model copies the
    whole earlier picture, dead characters included; set REF_SCENE_ANY=on to allow any earlier scene.
  - NO FIXED COUNT. The only limit is what the model takes (4 images). Inside it the number follows what the picture needs:
      1. AUTO-ATTACH: every character, animal or object sheet whose label (or aka) is named in the scene's characters or action text is attached
         even when the scene did not list it (an object named in the text and not attached gets invented: the grey pots of the last run).
         Places are never auto-attached: a scene lists the place sheet it wants. REF_AUTO=off turns this off.
      2. group sheets are dropped (replaced by the single-figure sheets of the characters they show);
      3. when more than 4 are wanted, one slot is kept for the place and one for an earlier scene picture when listed, and the subjects that
         the scene text names first win the other slots; the rest are dropped and written to the debug record with the reason;
      4. an image that is not available (its sheet failed) is skipped and the rest are renumbered, so the note never points at the wrong picture.
    A scene that waits for an earlier scene picture starts when that picture is ready (the other scenes keep running meanwhile).
  - the REFERENCE NOTE is put in front of the text: "Image 0 is the guide: take only its look (face, body shape, clothes). Image 1 is the forest:
    take only the look of the place (trees, ground, colors). The pose, action, place and number of figures come from the text below." When the
    text is long, a compact note is used; when even that does not fit, the last references are dropped one by one until it fits. The scene text
    is trimmed (see PROMPT LENGTH) to leave room for the note, so the references are kept and the art style sentence is never cut. A ref_note
    written in the package is accepted but ignored: the note is built from the sheets; providers that take no reference images ignore refs.
  - IMAGE NUMBERS IN THE TEXT (pipeline/ref_binding.py, wraps compose): the first mention of every figure, animal or object that has a reference
    gets its image number behind it ("the river spirit (image 0), a tall blank white ..."), so the look, the name and the image sit in the same
    clause. REF_BIND=off turns it off. REF_NOTE_SHORT=on uses the compact note instead of the full one (for an A/B run).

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

DEBUG FILES (for the next round of improving prompts and instructions): every finished picture is saved under work/debug and the workflow
uploads that folder as the "run-debug-sheets" and "run-debug-scenes" artifacts:
  work/debug/sheets/<id>.png + <id>.json    the reference sheet picture, its fields and its kind / label / take
  work/debug/scenes/NN.png + NN.json        the scene picture, the package fields, the text really sent (after any trimming) and the REFERENCE RECORD:
      refs_requested   what the package listed
      refs_auto_added  what the renderer added because the text names it
      refs_dropped     what was left out and why (group sheet, not the scene right before, not available, over the 4 image limit)
      refs_detail      what was really sent: [{image: 0, id, kind, label, take, src}] in the order of the model's input_image_N
      refs_sent        the ids of refs_detail
      ref_warnings     a sheet named in the scene text that was NOT attached

Environment (all optional):
  CF_IMAGE_MODEL   Cloudflare model id, default @cf/black-forest-labs/flux-2-klein-4b (set @cf/black-forest-labs/flux-1-schnell to go back)
  CF_PROMPT_MAX    longest text sent to Cloudflare in characters, default 2000 (CF_SEND_MAX). A longer scene text is trimmed, see PROMPT LENGTH.
  CF_STEPS         steps for the JSON model flux-1-schnell only, default 6 (the FLUX.2 klein models are fixed at 4)
  REF_SIDE         longest side in pixels of a reference image, default 480 (Cloudflare takes less than 512)
  REF_WAIT         seconds a scene waits for an earlier scene picture it uses as a reference, default 420
  REF_MAX          most reference images in one picture, default 4 = the limit of the model (set 3 or 2 only to test a smaller number)
  REF_AUTO         off = do not attach a sheet the scene text names but the scene did not list, default on
  REF_SCENE_ANY    on = a "scene:N" reference may point at any earlier scene, default off (only the scene right before)
  REF_BIND         off = no image numbers behind the first mention of each figure or object in the scene text, default on (pipeline/ref_binding.py)
  REF_NOTE_SHORT   on = compact reference note instead of the full one, default off (pipeline/ref_binding.py)
"""
import base64
import io
import os
import re
import sys
import threading
import time

FIELD_ORDER = ('framing', 'characters', 'action', 'setting', 'light', 'mood', 'style')
NEGATIVE_KEY = 'negative'
REFS_KEY = 'refs'
REF_NOTE_KEY = 'ref_note'
SHEET_KEYS = ('kind', 'label', 'take', 'aka')        # description of a reference sheet
NON_TEXT = (NEGATIVE_KEY, REFS_KEY, REF_NOTE_KEY) + SHEET_KEYS   # fields that are never merged into the prompt text
MAX_REFS = 4
CF_DEFAULT_MODEL = '@cf/black-forest-labs/flux-2-klein-4b'
CF_PROMPT_MAX = 3500   # the longest merged text of one scene a package may carry (pipeline/package.py reads this name as IMAGE_MAX)
CF_SEND_MAX = 2000     # the most Cloudflare FLUX.2 klein gets: a longer scene text is trimmed before it is sent there (trim_text)
KINDS = ('character', 'animal', 'object', 'place')
SUBJECT_KINDS = ('character', 'animal', 'object')
NOT_FOUND = 10 ** 6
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
_SHEET_META = {}    # sheet id -> {'kind', 'label', 'take', 'keys'} of the package being rendered (set in make_images)
_PLAN = {}          # scene number -> reference record of the last attempt (kept for the debug files)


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


def ref_cap():
    """Most reference images in one picture: the model's own limit unless REF_MAX asks for fewer."""
    return _env_int('REF_MAX', MAX_REFS, 1, MAX_REFS)


def auto_on():
    return (os.environ.get('REF_AUTO') or 'on').strip().lower() not in ('0', 'off', 'false', 'no')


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
    given, one sentence each. The negative, refs, ref_note, kind, label, take and aka fields are not part of it."""
    parts, done = [], set()
    for k in FIELD_ORDER:
        if fields.get(k):
            parts.append(_sentence(fields[k]))
            done.add(k)
    for k, v in fields.items():
        if k not in done and k not in NON_TEXT and v:
            parts.append(_sentence(v))
    return ' '.join(parts)


def scene_text(fields):
    """The part of a scene that says WHO and WHAT is in the picture (used to find the references it needs and to order them)."""
    return ' '.join(str((fields or {}).get(k) or '') for k in ('characters', 'action'))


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


def _keys(label, aka):
    """The phrases that name a sheet in a scene text: its label without the leading 'the', plus every aka (at least 4 characters each)."""
    out = []
    for p in [label] + [x for x in re.split(r'[,;]', aka or '')]:
        p = p.strip().lower()
        p = re.sub(r'^(the|a|an)\s+', '', p)
        if len(p) >= 4 and p not in out:
            out.append(p)
    return out


def sheet_meta(sheets):
    """{sheet id: {'kind', 'label', 'take', 'keys'}} from the reference sheets: what the package wrote, else a guess from the sheet text."""
    out = {}
    for sid, f in (sheets or {}).items():
        kind = _s(f.get('kind')).lower()
        if kind not in KINDS and kind != 'group':
            kind = _guess_kind(sid, f)
        label = _s(f.get('label')) or _guess_label(sid, f, kind)
        take = _s(f.get('take')) or DEFAULT_TAKE.get(kind, DEFAULT_TAKE['character'])
        out[sid] = {'kind': kind, 'label': label[:70], 'take': take, 'chars': (f.get('characters') or '').lower(),
                    'keys': _keys(label[:70], _s(f.get('aka')))}
    return out


def first_pos(text, keys):
    """Where the scene text first names one of the keys (smaller = more important to the picture); NOT_FOUND when it does not."""
    pos = [text.find(k) for k in keys or [] if text.find(k) >= 0]
    return min(pos) if pos else NOT_FOUND


def ref_candidates(items, meta, scene_no=None, scene_chars=''):
    """Every reference a scene could use, in the order they should be tried: subjects first, then the place, then an earlier scene picture.
    Each candidate carries src = 'listed' (the package asked for it), 'auto' (the scene text names a sheet the package did not list) or 'group'
    (single-figure sheet that replaces a group sheet). A group sheet is never attached (the model copies the lineup). Unknown ids are dropped;
    an earlier scene picture is kept only when it is the scene right before this one (or REF_SCENE_ANY is on).
    scene_chars is the text that says who and what is in the picture (scene_text()). Returns (candidates, dropped reasons)."""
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
                    expanded.append((sid2, seen if seen >= 0 else NOT_FOUND + pos, m2))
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
            cands.append({'id': rid, 'kind': 'scene', 'label': 'an earlier picture', 'take': take or DEFAULT_TAKE['scene'],
                          'src': 'listed', 'keys': []})
            continue
        m = meta.get(rid)
        if not m:
            dropped.append(rid + ' (unknown sheet)')
            continue
        if m['kind'] == 'group':
            dropped.append(rid + ' (group sheet: replaced by single-figure sheets)')
            continue
        cands.append({'id': rid, 'kind': m['kind'], 'label': m['label'], 'take': take or m['take'], 'src': 'listed', 'keys': m['keys']})
    for sid2, _, m2 in expanded:
        cands.append({'id': sid2, 'kind': m2['kind'], 'label': m2['label'], 'take': m2['take'], 'src': 'group', 'keys': m2['keys']})
    if auto_on() and text:
        have = set(c['id'] for c in cands)
        for sid2, m2 in meta.items():
            if sid2 in have or m2['kind'] not in SUBJECT_KINDS:
                continue
            if first_pos(text, m2['keys']) < NOT_FOUND:
                cands.append({'id': sid2, 'kind': m2['kind'], 'label': m2['label'], 'take': m2['take'], 'src': 'auto', 'keys': m2['keys']})
    rank = {'character': 0, 'animal': 0, 'object': 0, 'place': 1, 'scene': 2}
    cands.sort(key=lambda c: rank.get(c['kind'], 1))
    return cands, dropped


def select(cands, text, cap=None):
    """(chosen, dropped reasons): the references to send out of the candidates. No count is fixed: everything the picture needs goes in,
    up to the model's limit (cap). When there are more than the cap, the place and an earlier scene picture each keep a slot when listed and
    the subjects that the scene text names first win the remaining slots."""
    cap = cap or ref_cap()
    text = (text or '').lower()
    subj = [c for c in cands if c['kind'] in SUBJECT_KINDS]
    ctx = [c for c in cands if c['kind'] not in SUBJECT_KINDS]
    dropped = []
    seen_kind = set()
    keep_ctx = []
    for c in ctx:
        if c['kind'] in seen_kind:
            dropped.append(c['id'] + ' (a second ' + c['kind'] + ' reference)')
        else:
            seen_kind.add(c['kind'])
            keep_ctx.append(c)
    room = max(1, cap - len(keep_ctx)) if subj else cap
    order = sorted(range(len(subj)), key=lambda i: (first_pos(text, subj[i]['keys']), i))
    keep_subj = [subj[i] for i in order[:room]]
    for i in order[room:]:
        dropped.append(subj[i]['id'] + ' (over the ' + str(cap) + ' image limit, named later in the scene text)')
    chosen = keep_subj + keep_ctx
    while len(chosen) > cap:
        c = chosen.pop()
        dropped.append(c['id'] + ' (over the ' + str(cap) + ' image limit)')
    return chosen, dropped


def build_note(refs, compact=False):
    """The sentence that tells the model what each reference image is for (images are numbered from 0 in the order they are sent)."""
    if not refs:
        return ''
    if compact:
        return ' '.join('Image %d: %s.' % (i, r['label']) for i, r in enumerate(refs)) + ' Pose and place come from the text.'
    return ' '.join('Image %d is %s: take only %s.' % (i, r['label'], r['take']) for i, r in enumerate(refs)) + \
        ' The pose, action, place and number of figures come from the text below.'


def compose(body, refs, limit):
    """(text to send, references to send): the reference note in front of the scene text, in its full form when it fits, else compact; when the
    note does not fit with all the references, the last reference is dropped and it is tried again, so no reference is sent without its note
    and the cut never takes the art style sentence."""
    for n in range(len(refs), 0, -1):
        part = refs[:n]
        for compact in (False, True):
            note = build_note(part, compact)
            if len(note) + 1 + len(body) <= limit:
                return note + ' ' + body, part
    return body, []


def sent_len(fields, sheets=None):
    """Characters of the merged text plus the reference note that goes in front of it (the note is built the way the renderer builds it when
    every reference is available; compact when the full note does not fit). pipeline/package.py checks this against CF_PROMPT_MAX."""
    body = merge(fields)
    items = parse_ref_items(fields.get(REFS_KEY))
    if sheets is None:
        sheets = _PARSE_SHEETS
    if sheets is None:      # no sheet information: assume the full note of the listed images
        return len(body) + (40 + 100 * len(items) if items else 0)
    meta = sheet_meta(sheets)
    cands, _ = ref_candidates(items, meta, None, scene_text(fields))
    chosen, _ = select(cands, scene_text(fields))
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
    The reference note is built by the renderer from the sheets, so a scene needs no ref_note. How many references a scene lists is not
    limited here: the renderer attaches what the picture needs, up to the 4 the model takes."""
    global _PARSE_SHEETS
    _PARSE_SHEETS = sheets      # sent_len() of the same scene (package.py calls it next) uses these sheets to build the note
    for rid in parse_refs(fields.get(REFS_KEY)):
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
    """Sheet ids that at least one scene would really attach, listed or named in its text (a sheet no scene uses, or a group sheet, is not
    made: it costs allowance)."""
    used = set()
    for f in field_list:
        if not f:
            continue
        cands, _ = ref_candidates(parse_ref_items(f.get(REFS_KEY)), meta, None, scene_text(f))
        for c in cands:
            if not c['id'].startswith('scene:'):
                used.add(c['id'])
    return used


_SENT = {}    # scene number -> {'text', 'refs'} of what the Cloudflare provider really sent (kept for the debug files)


def debug_dir(rh, *parts):
    """work/debug/... folder, uploaded by the workflow as the run-debug artifacts. Never raises."""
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
        meta = dict(_SHEET_META.get(sid) or {})
        meta.pop('chars', None)
        info = {'sheet': sid, 'provider': name, 'text': text, 'meta': meta, 'fields': f}
        save_debug(rh, sid.replace('/', '_'), im, info, ('sheets',))
        rh.log('reference sheet "' + sid + '" ready via ' + str(name))

    with ThreadPoolExecutor(max_workers=3) as ex:
        list(ex.map(one, list(enumerate(sheets))))


# ----------------------------------------------------------------------------- Cloudflare
def cf_model():
    return (os.environ.get('CF_IMAGE_MODEL') or CF_DEFAULT_MODEL).strip()


def cf_prompt_max():
    """The most characters sent to Cloudflare (CF_SEND_MAX, or the env CF_PROMPT_MAX)."""
    try:
        return max(200, int(os.environ.get('CF_PROMPT_MAX') or CF_SEND_MAX))
    except ValueError:
        return CF_SEND_MAX


def _cut(text, limit):
    """At most `limit` characters, ending at the last full sentence that fits (the hard cut only when no sentence end is near)."""
    if len(text) <= limit:
        return text
    head = text[:limit]
    i = max(head.rfind('. '), head.rfind('! '), head.rfind('? '))
    return head[:i + 1] if i > limit * 0.6 else head


def _keep(text, unit, n):
    """The first n sentences ('s') or the first n comma clauses ('c') of a text."""
    if unit == 's':
        parts = [p for p in re.split(r'(?<=[.!?])\s+', text.strip()) if p]
        return ' '.join(parts[:n])
    parts = [p.strip() for p in re.split(r',\s*', text.rstrip('. ')) if p.strip()]
    return ', '.join(parts[:n]) + '.'


def trim_text(fields, limit):
    """The merged text of a scene made to fit `limit` characters for a model that takes less than the package carries (Cloudflare klein).
    The core of the picture is kept whole: framing, characters, action and the art style sentence. Only the extras are cut, in this order:
    the mood, then the setting and the light (sentence by sentence, then clause by clause), then the light and the setting altogether. If the
    core alone is still too long, the head of the text is cut at a sentence end and the style sentence is put back at the end."""
    f = dict(fields)
    if len(merge(f)) <= limit:
        return merge(f)
    f.pop('mood', None)
    steps = (('setting', 's', 2), ('light', 's', 1), ('setting', 's', 1), ('setting', 'c', 4), ('light', 'c', 2),
             ('setting', 'c', 2), ('setting', 'c', 1))
    for field, unit, n in steps:
        if len(merge(f)) <= limit:
            break
        if f.get(field):
            f[field] = _keep(f[field], unit, n)
    for field in ('light', 'setting'):
        if len(merge(f)) > limit:
            f.pop(field, None)
    if len(merge(f)) <= limit:
        return merge(f)
    style = f.pop('style', '')
    head = merge(f)
    room = limit - (len(_sentence(style)) + 1 if style else 0)
    return (_cut(head, max(room, 0)) + (' ' + _sentence(style) if style else '')).strip()


def fit_body(body, fields, limit):
    """The prompt text `body` (the merged fields, maybe with a style prefix in front) made to fit `limit` characters. A scene with fields is
    trimmed with trim_text (core and style kept); any other text is cut at the last full sentence."""
    if len(body) <= limit:
        return body
    merged = merge(fields) if fields else ''
    if merged and body.endswith(merged):
        prefix = body[:len(body) - len(merged)]
        return prefix + trim_text(fields, max(200, limit - len(prefix)))
    return _cut(body, limit)


def _cf_size(rh):
    w = int(getattr(rh, 'GEN_W', 1024) or 1024)
    h = int(getattr(rh, 'GEN_H', 1024) or 1024)

    def snap(v):
        return max(256, min(1920, int(round(v / 16.0)) * 16))
    return snap(w), snap(h)


def pick_refs(fields, scene_no, meta=None, rh=None):
    """The references that will really be sent for one picture: [{'id','kind','label','take','src','blob'}]. Takes the listed references plus the
    sheets the scene text names, drops group sheets, skips an image that is not available (so the numbering of the note always fits the images
    sent) and only then applies the 4 image limit. The full record (requested, auto-added, dropped with reasons, warnings) is kept in _PLAN."""
    items = parse_ref_items(fields.get(REFS_KEY))
    meta = _SHEET_META if meta is None else meta
    text = scene_text(fields)
    cands, dropped = ref_candidates(items, meta, scene_no, text)
    avail = []
    for c in cands:
        blob = collect_one(c['id'])
        if blob is None:
            dropped.append(c['id'] + ' (not available)')
            continue
        avail.append(dict(c, blob=blob))
    chosen, over = select(avail, text)
    dropped.extend(over)
    chosen_ids = set(c['id'] for c in chosen)
    low = text.lower()
    warnings = []
    for sid, m in meta.items():
        if m['kind'] in SUBJECT_KINDS and sid not in chosen_ids and first_pos(low, m['keys']) < NOT_FOUND:
            warnings.append(sid + ' is named in the scene text but not attached')
    _PLAN[scene_no] = {
        'refs_requested': [rid for rid, _ in items],
        'refs_auto_added': [c['id'] for c in cands if c['src'] == 'auto'],
        'refs_dropped': dropped,
        'ref_warnings': warnings,
    }
    if (dropped or warnings) and rh is not None:
        rh.log('scene ' + str(scene_no) + ' references skipped: ' + '; '.join(dropped + warnings))
    auto = [c['id'] for c in chosen if c['src'] == 'auto']
    if auto and rh is not None:
        rh.log('scene ' + str(scene_no) + ' references added because the text names them: ' + ', '.join(auto))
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
        scene_no = getattr(prompt, 'scene_no', None)
        body = model_input(model, prompt)['prompt']
        limit = cf_prompt_max()
        blobs, used = None, []
        original_len = len(body)
        if scene_no and 'flux-2' in model:
            refs = pick_refs(fields, scene_no, rh=rh)
            # leave room for the reference note, so the references are kept and the art style sentence is never cut
            room = limit - ((len(build_note(refs)) + 1) if refs else 0)
            body = fit_body(body, fields, max(200, room))
            text, used = compose(body, refs, limit)
            if refs and len(used) < len(refs):
                rh.log('reference note does not fit the ' + str(limit) + ' character limit: sending ' + str(len(used)) + ' of ' + str(len(refs)) +
                       ' references')
                plan = _PLAN.setdefault(scene_no, {})
                plan.setdefault('refs_dropped', []).extend(r2['id'] + ' (note too long for the character limit)' for r2 in refs[len(used):])
            blobs = [r['blob'] for r in used] or None
        else:
            text = fit_body(body, fields, limit)
        if len(body) < original_len:
            rh.log('cloudflare prompt trimmed from ' + str(original_len) + ' to ' + str(len(body)) +
                   ' characters (mood and setting shortened, core scene and style kept)')
        full = text
        text = _cut(full, limit)
        _SENT[scene_no or ('sheet:' + str(abs(hash(text)) % 10**8))] = {
            'text': text, 'refs': [r2['id'] for r2 in used],
            'detail': [{'image': i, 'id': r2['id'], 'kind': r2['kind'], 'label': r2['label'], 'take': r2['take'], 'src': r2['src']}
                       for i, r2 in enumerate(used)]}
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
            _PLAN.clear()
            for i in range(len(scenes)):
                _REF_EVENTS['scene:' + str(i + 1)] = threading.Event()
        try:
            sheets = sheets_from_env()
            _SHEET_META.clear()
            _SHEET_META.update(sheet_meta(sheets))
            for sid, m in _SHEET_META.items():
                rh.log('reference sheet "' + sid + '": ' + m['kind'] + ', ' + m['label'] + ' (named in scene text as: ' + ', '.join(m['keys']) + ')')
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
                plan = _PLAN.get(idx + 1) or {}
                info = {'scene': idx + 1, 'provider': name, 'fields': f, 'sent_text': sent.get('text'),
                        'refs_requested': plan.get('refs_requested'), 'refs_auto_added': plan.get('refs_auto_added'),
                        'refs_dropped': plan.get('refs_dropped'), 'ref_warnings': plan.get('ref_warnings'),
                        'refs_detail': sent.get('detail'), 'refs_sent': sent.get('refs'), 'prompt_text': str(prompt)}
                save_debug(rh, '%02d' % (idx + 1), im, info)
            ev = _REF_EVENTS.get(key)
            if ev is not None:
                ev.set()
        return im, name

    rh.make_images = make_images
    rh.generate_image = generate_image
    patched = 'Cloudflare ' + cf_model().split('/')[-1] + ' (text trimmed to ' + str(cf_prompt_max()) + ' characters when longer, up to ' + \
        str(ref_cap()) + ' reference images chosen by what the scene needs, with a built note)'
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
    try:
        from pipeline import ref_binding
        ref_binding.install(sys.modules[__name__])
        patched += ', image numbers behind each figure in the scene text'
    except Exception as e:  # noqa
        log('reference binding not installed: ' + str(e)[:150])
    log('installed: ' + patched + '; plain-text models get the merged fields as one text')
