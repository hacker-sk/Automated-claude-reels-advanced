#!/usr/bin/env python3
"""Image mode of a Hindi Shorts package. The package key image_mode picks who makes the pictures (one of four):

  flow        (the DEFAULT) Google Flow on the home laptop (job flow_laptop in shorts.yml, self-hosted runner). The scene fields are merged into
              ONE detailed text for Flow (no 2000 character limit, no references). Every picture Flow did not make (blocked, laptop offline,
              missing scene) is made by the fallback providers (order of SHORTS_IMAGE_ORDER: Qwen on Modal, then Cloudflare FLUX.2 klein 4B ...)
              from the SAME fields, MOLDED here so the open-weight model gets what it needs.
  flow_cloud  Google Flow in a browser on the GitHub runner VM (job flow in shorts.yml, ubuntu). Same Flow text and the same molded fallback
              as flow; only the machine that runs Flow differs. (The old repository variable FLOW_RUNNER = "cloud" still turns 'flow' into
              this mode.)
  qwen        the Flow jobs are skipped; ONLY the own serverless Qwen-Image-2512 on Modal (provider qwenmodal, secrets QWEN_API_URL and
              QWEN_API_TOKEN) makes every picture, from the fields exactly as written. No other provider is tried.
  cloudflare  the Flow jobs are skipped; ONLY Cloudflare Workers AI (FLUX.2 klein 4B) makes every picture, from the fields exactly as
              written (the package.json v6 rules). No other provider is tried.

Spellings that also work (case, spaces and dashes do not matter): cf, klein, flux = cloudflare; modal, qwen_modal, qwenmodal, serverless = qwen;
laptop, google_flow, flow_laptop = flow; cloud, vm, flow_vm, flow_runner, github, flow_github = flow_cloud. The environment variable
IMAGE_MODE (when set) wins over the package key. An unknown value falls back to flow.

Commands (all best effort: a problem never stops a run, the package is then used as written):
  python pipeline/image_mode.py prepare PATH   prepare job. Writes the step output mode=flow|flow_cloud|qwen|cloudflare. In the two flow modes
                                               PATH is rewritten to the FLOW package (every scene = one image_prompt text, no sheets) and the
                                               original is kept as PATH.authored
  python pipeline/image_mode.py cloudflare     make job. Package JSON on stdin -> package JSON on stdout for the Cloudflare/Qwen/free providers:
                                               flow modes = molded fields, qwen and cloudflare modes = as written (only the 'cf' key is removed)
  python pipeline/image_mode.py order          make job. Package JSON on stdin -> the ONLY provider allowed for the mode on stdout
                                               (qwen -> qwenmodal, cloudflare -> cloudflare), or nothing for the flow modes (the normal
                                               provider order, SHORTS_IMAGE_ORDER, stays)

MOLDING (flow modes, fields -> Cloudflare-safe fields):
  1. image.cf = {field: text} replaces those fields (an override for a scene whose natural Flow staging would fail on Cloudflare)
  2. clauses with no/not/never/without, with text/letters/logos/captions, with human face details (hair, nose, ears, cheeks, beard, glasses, teeth)
     or with a landscape/portrait shape are cut
  3. three-quarter view, profile, from behind, back view (framing and characters) become front view
  4. laughing/grinning/shouting... are deleted and one of the four allowed mouth phrases is added to the action when it has none
  5. package key cf_looks {label: look}: the full look is pasted for every figure/object that the text names and whose look is missing
  6. place sheet dropped from refs in a close shot or with 3+ subject refs
  7. 'square 1:1 composition' is added to the style when it names no shape
  8. text + reference note fitted into CF_TARGET characters: mood is dropped, then setting and light are shortened
"""
import copy
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from pipeline import image_fields as IF  # noqa: E402

MODES = ('flow', 'flow_cloud', 'qwen', 'cloudflare')
FLOW_MODES = ('flow', 'flow_cloud')
DEFAULT_MODE = 'flow'
# modes that allow ONE image provider only (the value is the provider name used in IMAGE_PROVIDER_ORDER)
ONLY_PROVIDER = {'qwen': 'qwenmodal', 'cloudflare': 'cloudflare'}
CF_TARGET = 1900
FLOW_MAX = 3500
IMAGE_KEYS = ('image', 'image_fields', 'image_prompt')
CORE = ('framing', 'characters', 'action')
ALIASES = {
    'cf': 'cloudflare', 'klein': 'cloudflare', 'flux': 'cloudflare',
    'laptop': 'flow', 'google_flow': 'flow', 'flow_laptop': 'flow',
    'cloud': 'flow_cloud', 'vm': 'flow_cloud', 'flow_vm': 'flow_cloud', 'flow_runner': 'flow_cloud', 'github': 'flow_cloud',
    'flow_github': 'flow_cloud', 'github_flow': 'flow_cloud', 'cloud_flow': 'flow_cloud',
    'modal': 'qwen', 'qwen_modal': 'qwen', 'qwenmodal': 'qwen', 'qwen_image': 'qwen', 'serverless': 'qwen',
}
NUM = {1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five'}


def log(*a):
    print('[image_mode]', *a, file=sys.stderr, flush=True)


def set_output(key, value):
    p = os.environ.get('GITHUB_OUTPUT')
    if p:
        with open(p, 'a', encoding='utf-8') as fh:
            fh.write(key + '=' + str(value) + '\n')


def mode_of(pkg):
    raw = (os.environ.get('IMAGE_MODE') or '').strip() or str((pkg or {}).get('image_mode') or '').strip()
    raw = re.sub(r'[\s\-]+', '_', raw.lower())
    raw = ALIASES.get(raw, raw)
    mode = raw if raw in MODES else DEFAULT_MODE
    # old switch: the repository variable FLOW_RUNNER = "cloud" runs Flow on the GitHub VM instead of the laptop
    if mode == 'flow' and (os.environ.get('FLOW_RUNNER') or '').strip().lower() == 'cloud':
        mode = 'flow_cloud'
    return mode


def _scene_image(scene):
    for k in IMAGE_KEYS:
        if isinstance(scene.get(k), dict):
            return k, dict(scene[k])
    return None, None


def _split_cf(raw):
    raw = dict(raw)
    cf = raw.pop('cf', None)
    return raw, (IF.clean(cf) if isinstance(cf, dict) else {})


# ----------------------------------------------------------------------------- flow package (prepare job)
def flow_package(pkg):
    """Package whose scenes carry ONE image_prompt text each (the merged fields), no sheets, no defaults."""
    out = dict(pkg)
    defaults = IF.clean(pkg.get('image_defaults'))
    scenes = []
    for s in pkg.get('scenes') or []:
        s = dict(s) if isinstance(s, dict) else {}
        key, raw = _scene_image(s)
        if raw is not None:
            raw, _ = _split_cf(raw)
            fields = dict(defaults)
            fields.update(IF.clean(raw))
            text = IF.merge(fields)
            if len(text) > FLOW_MAX:
                log('warning: a Flow text is %d characters (long)' % len(text))
            s.pop('image', None)
            s.pop('image_fields', None)
            s['image_prompt'] = text
        scenes.append(s)
    out['scenes'] = scenes
    out.pop('reference_sheets', None)
    out.pop('image_defaults', None)
    return out


# ----------------------------------------------------------------------------- molding
NEG_WORD = re.compile(r"\b(no|not|never|without|none|nothing|nobody|neither|nor)\b", re.I)
TEXTY = re.compile(r"\b(text|letters?|words?|logos?|watermarks?|captions?|labels?|numbers?|lettering|typography)\b", re.I)
FACE = re.compile(r"\b(spectacles|eyeglasses|glasses|beard|mustache|moustache|nose|nostrils|ears?|hair|hairstyle|cheeks?|wrinkles?|freckles?|teeth|lips|thick eyebrows)\b", re.I)
SHAPE = re.compile(r"(\b16:9|\b9:16|\b3:4|\b4:3|\bwidescreen|\bpanoramic|\blandscape (?:format|orientation|composition|frame)|\bportrait (?:format|orientation|frame)|\btall vertical|\bvertical frame)", re.I)
MOUTH_BANNED = [
    (re.compile(r"\b(?:with )?(?:a |an )?(?:wide|big|broad|huge|bright|toothy|cheerful|joyful|happy) (?:smile|grin|laugh)\b|\b(?:laughing|laughs|grinning|grins|beaming|smiling|cheerfully|joyfully|joyful|delighted|cheerful)\b", re.I), 'smile'),
    (re.compile(r"\b(?:shouting|shouts|screaming|screams|yelling|gasping|open mouth|mouth open|mouth wide open|wide open mouth|open-mouthed)\b", re.I), 'round'),
    (re.compile(r"\b(?:frowning|frowns|crying out|scowling|sobbing|weeping|tearful)\b", re.I), 'down'),
]
MOUTH_OK = re.compile(r"small curved smile line|small round O|flat line|small downturned line", re.I)
MOUTH_TEXT = {'smile': 'a small curved smile line', 'round': 'a small round O', 'down': 'a small downturned line'}
CAMERA = [
    (re.compile(r"\bback (?:turned )?(?:to|toward|towards) (?:the )?(?:viewer|camera)\b", re.I), 'facing the viewer'),
    (re.compile(r"\bwalking away(?: from the (?:viewer|camera))?\b", re.I), 'walking toward the viewer'),
    (re.compile(r"\b(?:three[- ]quarter(?: view)?|in profile|profile view|side view|from behind|back view|rear view|seen from the back|over[- ]the[- ]shoulder(?: shot)?)\b", re.I), 'front view'),
]


def _segments(text):
    return [p for p in re.split(r'(?<=[,;.!?])\s+', text.strip()) if p]


def _join(parts, ended):
    s = ' '.join(parts).strip()
    s = re.sub(r'[,;]\s*$', '', s)
    if s and ended and s[-1] not in '.!?':
        s += '.'
    return s


def _drop(text, pattern):
    """Text without the clauses that match; '' when nothing is left."""
    parts = _segments(text)
    kept = [p for p in parts if not pattern.search(p)]
    if len(kept) == len(parts):
        return text
    return _join(kept, text.rstrip()[-1:] in '.!?')


def _tidy(t):
    t = re.sub(r'\b(with|and|his|her|a|an)\s*([,.;])', r'\2', t)
    t = re.sub(r'\s+([,.;])', r'\1', t)
    t = re.sub(r'\s{2,}', ' ', t).strip()
    return t


def _hygiene(fields):
    out = {}
    mouth = ''
    for k, v in fields.items():
        if k in IF.NON_TEXT or not v:
            out[k] = v
            continue
        t = v
        for pat in (NEG_WORD, TEXTY, FACE, SHAPE):
            cut = _drop(t, pat)
            if cut or k not in CORE:
                t = cut
        if k in ('characters', 'action'):
            for pat, kind in MOUTH_BANNED:
                if pat.search(t):
                    t = pat.sub('', t)
                    mouth = mouth or kind
        if k in ('framing', 'characters'):
            for pat, rep in CAMERA:
                t = pat.sub(rep, t)
        t = _tidy(t)
        if t:
            out[k] = t
    if mouth and not MOUTH_OK.search(out.get('action', '') + ' ' + out.get('characters', '')):
        a = out.get('action', '').rstrip('.')
        out['action'] = (a + ', his mouth ' + MOUTH_TEXT[mouth] + '.') if a else ('His mouth is ' + MOUTH_TEXT[mouth] + '.')
    return out


def _looks(pkg):
    out = []
    raw = pkg.get('cf_looks')
    if isinstance(raw, dict):
        for label, look in raw.items():
            label, look = str(label).strip(), ' '.join(str(look).split())
            if label and look:
                out.append({'label': label, 'look': look, 'figure': 'figure' in look.lower() or 'character' in look.lower(),
                            'keys': IF._keys(label, '')})
    return out


def _cast(nf, no):
    parts = []
    if nf:
        parts.append('One figure' if nf == 1 else 'Exactly %s figures' % NUM.get(nf, nf))
    if no:
        parts.append('one object' if no == 1 else 'exactly %s objects' % NUM.get(no, no))
    s = ' and '.join(parts)
    return s[:1].upper() + s[1:]


def _paste(fields, looks):
    chars = fields.get('characters', '')
    text = (chars + ' ' + fields.get('action', '')).lower()
    found = [l for l in looks if any(k in text for k in l['keys'])]
    if not found:
        return fields
    have = chars.lower()
    missing = [l for l in found if l['look'].lower()[:48] not in have]
    if not missing:
        return fields
    f = dict(fields)
    if len(missing) == len(found):
        figs = [l for l in found if l['figure']]
        objs = [l for l in found if not l['figure']]
        head = _cast(len(figs), len(objs)) + ': ' + ' '.join(l['look'].rstrip('.') + '.' for l in figs + objs)
        f['characters'] = (head + ' ' + chars).strip()
    else:
        f['characters'] = (chars.rstrip() + ' ' + ' '.join(l['look'].rstrip('.') + '.' for l in missing)).strip()
    return f


def _refs_rule(fields, sheets):
    items = IF.parse_ref_items(fields.get(IF.REFS_KEY))
    if not items or not sheets:
        return fields
    meta = IF.sheet_meta(sheets)
    cands, _ = IF.ref_candidates(items, meta, None, IF.scene_text(fields))
    subj = [c for c in cands if c['kind'] in IF.SUBJECT_KINDS]
    close = bool(re.search(r'\bclose(?:[- ]up| shot| view)?\b', fields.get('framing', ''), re.I))
    if close or len(subj) >= 3:
        keep = [(rid, take) for rid, take in items if not (rid in meta and meta[rid]['kind'] == 'place')]
        if len(keep) != len(items):
            f = dict(fields)
            f[IF.REFS_KEY] = ', '.join(rid + ('|' + take if take else '') for rid, take in keep)
            if not keep:
                f.pop(IF.REFS_KEY)
            return f
    return fields


def _first(text, n):
    parts = [p.strip() for p in re.split(r',\s*', text.rstrip('. ')) if p.strip()]
    return ', '.join(parts[:n]) + '.'


def _fit(fields, sheets, limit):
    f = dict(fields)

    def sz():
        return IF.sent_len(f, sheets)
    if sz() > limit:
        f.pop('mood', None)
    for field, keep in (('setting', 3), ('light', 2), ('setting', 2), ('setting', 1), ('light', 1)):
        if sz() <= limit:
            break
        if f.get(field):
            f[field] = _first(f[field], keep)
    for field in ('light', 'setting'):
        if sz() > limit:
            f.pop(field, None)
    return f


def _style_shape(style):
    if style and not re.search(r'1:1|square', style, re.I):
        return style.rstrip('. ') + ', square 1:1 composition'
    return style


def mold_fields(fields, cf, looks, sheets):
    f = dict(fields)
    f.update(cf or {})
    f = _hygiene(f)
    if f.get('style'):
        f['style'] = _style_shape(f['style'])
    f = _paste(f, looks)
    f = _refs_rule(f, sheets)
    return _fit(f, sheets, CF_TARGET)


def cloudflare_package(pkg):
    out = copy.deepcopy(pkg)
    flow = mode_of(pkg) in FLOW_MODES
    defaults = IF.clean(pkg.get('image_defaults'))
    if flow:
        d2 = _hygiene({k: v for k, v in defaults.items()})
        if d2.get('style'):
            d2['style'] = _style_shape(d2['style'])
        out['image_defaults'] = d2
        sheets_raw = {}
        for sid, f in (pkg.get('reference_sheets') or {}).items():
            sheets_raw[sid] = _hygiene(IF.clean(f)) if isinstance(f, dict) else f
        out['reference_sheets'] = sheets_raw
    sheets = IF.sheet_fields(out.get('reference_sheets'), IF.clean(out.get('image_defaults')))
    looks = _looks(pkg)
    for i, s in enumerate(out.get('scenes') or []):
        if not isinstance(s, dict):
            continue
        key, raw = _scene_image(s)
        if raw is None:
            continue
        raw, cf = _split_cf(raw)
        if not flow:
            s[key] = raw
            continue
        fields = dict(IF.clean(out.get('image_defaults')))
        fields.update(IF.clean(raw))
        molded = mold_fields(fields, cf, looks, sheets)
        s[key] = molded
        log('scene %d: %d characters sent to the fallback providers (flow text %d)' % (i + 1, IF.sent_len(molded, sheets), len(IF.merge(fields))))
    return out


# ----------------------------------------------------------------------------- commands
def cmd_prepare(path):
    raw = ''
    try:
        with open(path, encoding='utf-8') as fh:
            raw = fh.read().strip()
        pkg = json.loads(raw)
        mode = mode_of(pkg)
    except Exception as e:  # noqa
        log('package not readable (' + str(e)[:100] + '), mode defaults to ' + mode_of({}))
        set_output('mode', mode_of({}))
        return 0
    set_output('mode', mode)
    log('image mode: ' + mode)
    if mode in FLOW_MODES:
        try:
            fp = flow_package(pkg)
            with open(path + '.authored', 'w', encoding='utf-8') as fh:
                fh.write(raw)
            with open(path, 'w', encoding='utf-8') as fh:
                json.dump(fp, fh, ensure_ascii=False)
            log('Flow package written: %d scenes, one text each' % len(fp.get('scenes') or []))
        except Exception as e:  # noqa
            log('Flow package not made, the package is used as written: ' + str(e)[:150])
    return 0


def cmd_cloudflare():
    raw = sys.stdin.read()
    try:
        pkg = json.loads(raw)
        if not isinstance(pkg, dict):
            raise ValueError('not an object')
        log('image mode: ' + mode_of(pkg))
        sys.stdout.write(json.dumps(cloudflare_package(pkg), ensure_ascii=False))
    except Exception as e:  # noqa
        log('package used as written (' + str(e)[:150] + ')')
        sys.stdout.write(raw)
    return 0


def cmd_order():
    """The only image provider the mode allows ('' for the flow modes: the normal provider order stays)."""
    raw = sys.stdin.read()
    try:
        pkg = json.loads(raw)
        mode = mode_of(pkg if isinstance(pkg, dict) else {})
    except Exception as e:  # noqa
        log('package not readable for the provider order (' + str(e)[:100] + '), the normal order stays')
        return 0
    only = ONLY_PROVIDER.get(mode, '')
    if only:
        log('image mode %s: only the provider %s makes the pictures' % (mode, only))
    sys.stdout.write(only)
    return 0


def main():
    if len(sys.argv) >= 3 and sys.argv[1] == 'prepare':
        return cmd_prepare(sys.argv[2])
    if len(sys.argv) >= 2 and sys.argv[1] == 'cloudflare':
        return cmd_cloudflare()
    if len(sys.argv) >= 2 and sys.argv[1] == 'order':
        return cmd_order()
    print(__doc__)
    return 2


if __name__ == '__main__':
    sys.exit(main())
