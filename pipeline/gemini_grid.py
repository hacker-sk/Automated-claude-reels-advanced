#!/usr/bin/env python3
"""Gemini PAID grid images for Hindi Shorts (shorts.yml, shorts_batch.yml / run_batch.sh and gemini_check.yml).

Package keys (jobs/package.json, jobs/batch/*.json or jobs/queue/*.json):
  "image_mode":   "gemini_paid"   (the package decides who makes the pictures: qwen, cloudflare, flow, flow_cloud or gemini_paid)
  "gemini_grid":  1 | 2 | 4 | 9 (also "2x2", "3x3", "1x2" = rows x columns)      default 4
  "gemini_ratio": any width:height like "1:1", "2:3", "3:5", "4:5"  of ONE final picture      default "1:1"
  "gemini_size":  "1K" (default) | "2K" | "4K"      size of the whole SHEET asked from Gemini (keep 1K: the upscaler below restores the detail)
  "gemini_upscale": "2K" (default) | "1K" | "4K" | a number | "off"   long edge of every final picture; each sliced panel is enlarged with the
                  open-source Real-ESRGAN (pipeline/upscale.py, CPU). A problem there is a loud warning and plain Lanczos, never a lost reel.
  "gemini_mode":  "batch" (default: 50% price, up to 24 h) | "now" (same run)
  "gemini_model": default gemini-nano-banana-2.1

Commands: detect <package.json> | peek <package.json> | run --package F --prompts F [--out DIR] [--prep DIR] [--origin standalone|batch]
          [--name NAME] | fetch <record> <dir> | check | flowmode (stdin -> stdout)
The only Gemini secret read here is GEMINI_PAID_API_KEY.
The voice and word timing are made ONCE: in batch mode the run saves them on Drive (record/prep) and the render run takes them from there.
A failed sheet is retried ONCE; after that the run fails loudly. Nothing falls back to a full-price call.
"""
import base64, datetime, io, json, math, os, re, subprocess, sys, tempfile, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor

API = 'https://generativelanguage.googleapis.com/v1beta'
MODEL = 'gemini-nano-banana-2.1'
SUPPORTED = ['1:1', '3:2', '2:3', '3:4', '1:4', '4:1', '4:3', '4:5', '5:4', '1:8', '8:1', '9:16', '16:9', '21:9', '9:21']
LAYOUT = {1: (1, 1), 2: (1, 2), 4: (2, 2), 9: (3, 3)}
MODE_NAMES = {'gemini_paid', 'gemini', 'geminipaid', 'gemini_grid', 'paid_gemini'}
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
EXPIRE_H = 49
CALLS = 0
FAILED = []


class Fail(Exception):
    pass


class ApiError(Exception):
    def __init__(self, code, body):
        super().__init__('HTTP %s: %s' % (code, body))
        self.code = code


def say(*a):
    print(*a, flush=True)


def die(msg):
    say('::error::GEMINI PAID: ' + msg)
    sys.exit(1)


def out(k, v):
    p = os.environ.get('GITHUB_OUTPUT')
    if p:
        with open(p, 'a') as f:
            f.write('%s=%s\n' % (k, v))


def norm_mode(v):
    return re.sub(r'[\s-]+', '_', str(v or '').strip().lower())


def settings(pkg):
    g = pkg.get('gemini_grid', 4)
    m = re.match(r'^\s*(\d)\s*[x\u00d7]\s*(\d)\s*$', str(g))
    if m:
        rows, cols = int(m.group(1)), int(m.group(2))
    else:
        try:
            rows, cols = LAYOUT[int(g)]
        except Exception:
            die('gemini_grid "%s" must be 1, 2, 4, 9 or rows x columns like 2x2' % g)
    if not (1 <= rows <= 4 and 1 <= cols <= 4):
        die('gemini_grid "%s": rows and columns must be 1 to 4' % g)
    m = re.match(r'^\s*(\d+)\s*:\s*(\d+)\s*$', str(pkg.get('gemini_ratio') or '1:1'))
    if not m:
        die('gemini_ratio must look like 2:3 (width:height)')
    w, h = int(m.group(1)), int(m.group(2))
    size = str(pkg.get('gemini_size') or '1K').upper()
    if size not in ('1K', '2K', '4K'):
        die('gemini_size must be 1K, 2K or 4K')
    mode = str(pkg.get('gemini_mode') or 'batch').lower()
    if mode not in ('batch', 'now'):
        die('gemini_mode must be batch or now')
    model = str(pkg.get('gemini_model') or os.environ.get('GEMINI_MODEL') or MODEL)
    try:
        import upscale
        up = upscale.target_of(pkg.get('gemini_upscale', '2K'))
    except ValueError as e:
        die(str(e))
    return dict(rows=rows, cols=cols, w=w, h=h, size=size, mode=mode, model=model, upscale=up)


def sheet_ratio(s):
    want = (s['cols'] * s['w']) / float(s['rows'] * s['h'])

    def val(r):
        a, b = r.split(':')
        return int(a) / float(b)
    return min(SUPPORTED, key=lambda r: abs(math.log(val(r) / want)))


GUTTER = (255, 0, 255)   # flat magenta divider colour: never part of the art, so the slicer can find the cut lines exactly


def sheet_prompt(texts, s):
    rows, cols = s['rows'], s['cols']
    cells = rows * cols
    if cells == 1:
        return texts[0].strip()
    head = (
        'Create ONE single image that is a precise contact sheet of %d row(s) x %d column(s) = %d panels. '
        'LAYOUT RULES (very important, the image is cut apart by a program afterwards): '
        '(1) All %d panels are exactly the same size and have the proportions %d:%d (width:height). '
        '(2) The panels are separated by straight dividers of FLAT PURE MAGENTA (RGB 255,0,255), each about 2%% of the image width wide, '
        'perfectly horizontal or perfectly vertical, the same width everywhere, with no gradient, no shadow and no texture. '
        'The magenta appears ONLY in these dividers, never inside a panel. '
        '(3) The outer edge of the image has NO border and no margin: the outer panels run right to the image edge. '
        '(4) Every panel is its own complete, full-frame picture that fills its panel edge to edge, drawn in exactly the same art style, '
        'with the same characters, the same faces and the same colour palette in every panel. Nothing from one panel crosses into another panel or touches a divider: '
        'keep every subject and its limbs, objects and shadows well inside its own panel with a small safe margin. '
        '(5) No text, captions, numbers, frames, rounded corners, borders or watermarks anywhere. '
        'Reading order is left to right, then top to bottom.' % (rows, cols, cells, cells, s['w'], s['h']))
    parts = []
    for i in range(cells):
        r, c = divmod(i, cols)
        tag = 'PANEL %d (row %d, column %d)' % (i + 1, r + 1, c + 1)
        if i < len(texts):
            parts.append('%s:\n%s' % (tag, texts[i].strip()))
        else:
            parts.append('%s: fill this panel with one flat mid-grey colour and nothing else.' % tag)
    return head + '\n\n' + '\n\n'.join(parts)


def req_body(prompt, ratio, size):
    return {'contents': [{'role': 'user', 'parts': [{'text': prompt}]}],
            'generationConfig': {'responseModalities': ['IMAGE'], 'imageConfig': {'aspectRatio': ratio, 'imageSize': size}}}


def image_from(resp):
    for c in (resp or {}).get('candidates') or []:
        for p in ((c.get('content') or {}).get('parts')) or []:
            d = p.get('inlineData') or p.get('inline_data')
            if d and d.get('data') and not p.get('thought'):
                return base64.b64decode(d['data'])
    return None


def why_none(resp):
    pf = (resp or {}).get('promptFeedback') or {}
    if pf.get('blockReason'):
        return 'blocked: %s' % pf['blockReason']
    for c in (resp or {}).get('candidates') or []:
        if c.get('finishReason') and c['finishReason'] != 'STOP':
            return 'finish reason: %s' % c['finishReason']
    return 'no image in the answer'


def api(method, url, body=None, timeout=300):
    key = os.environ.get('GEMINI_PAID_API_KEY', '').strip()
    if not key:
        die('secret GEMINI_PAID_API_KEY is not set (repo Settings > Secrets and variables > Actions)')
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={'x-goog-api-key': key, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        raise ApiError(e.code, e.read().decode('utf-8', 'replace')[:600])
    except Exception as e:
        raise ApiError(0, str(e)[:300])


def count_calls(n):
    global CALLS
    CALLS += n
    cap = int(os.environ.get('GEMINI_MAX_SHEETS') or 40)
    if CALLS > cap:
        die('spending cap reached: %d sheets in this run, the limit is %d (GEMINI_MAX_SHEETS). Nothing more was sent.' % (CALLS, cap))


def _gutter_runs(im, axis):
    """Runs (start, end) of pixel columns (axis 'x') or rows (axis 'y') that are mostly magenta divider colour."""
    from PIL import Image, ImageChops
    r, g, b = im.split()
    mask = ImageChops.darker(ImageChops.darker(r.point(lambda v: 255 if v > 170 else 0), b.point(lambda v: 255 if v > 170 else 0)),
                             g.point(lambda v: 255 if v < 120 else 0))
    W, H = im.size
    prof = mask.resize((W, 1), Image.BOX) if axis == 'x' else mask.resize((1, H), Image.BOX)
    vals = list(prof.getdata())
    runs, start = [], None
    for i, v in enumerate(vals):
        if v > 200 and start is None:
            start = i
        elif v <= 200 and start is not None:
            runs.append((start, i))
            start = None
    if start is not None:
        runs.append((start, len(vals)))
    return [r for r in runs if r[1] - r[0] >= max(2, len(vals) // 400)]


def _edges(im, axis, n):
    """[(start, end)] of the n panels along one axis. Cut along the divider lines the model drew (found by colour, checked against the
    expected place); when they are not clearly there, fall back to equal parts. Returns (edges, how)."""
    size = im.size[0] if axis == 'x' else im.size[1]
    equal = [(round(i * size / n), round((i + 1) * size / n)) for i in range(n)]
    if n == 1:
        return equal, 'single'
    runs = _gutter_runs(im, axis)
    cuts = []
    for k in range(1, n):
        want = k * size / n
        near = [r for r in runs if abs((r[0] + r[1]) / 2.0 - want) <= 0.3 * size / n]
        if not near:
            return equal, 'equal (divider %d not found)' % k
        cuts.append(min(near, key=lambda r: abs((r[0] + r[1]) / 2.0 - want)))
    edges, prev = [], 0
    for c in cuts:
        edges.append((prev, c[0]))
        prev = c[1]
    edges.append((prev, size))
    widths = [b - a for a, b in edges]
    if min(widths) < 0.7 * (size / n) or max(widths) > 1.3 * (size / n):
        return equal, 'equal (dividers look wrong)'
    return edges, 'dividers'


def slice_sheet(data, s, n):
    """Cuts the sheet into the n panels, each trimmed to the wanted ratio (gemini_ratio) around its centre, whatever the ratio is, and
    enlarged to the wanted size (gemini_upscale) with the open-source Real-ESRGAN (pipeline/upscale.py)."""
    from PIL import Image, ImageStat
    im = Image.open(io.BytesIO(data)).convert('RGB')
    W, H = im.size
    if W < 256 or H < 256:
        raise Fail('sheet too small (%dx%d)' % (W, H))
    rows, cols = s['rows'], s['cols']
    xs, how_x = _edges(im, 'x', cols)
    ys, how_y = _edges(im, 'y', rows)
    say('Gemini paid slicer: sheet %dx%d, columns cut by %s, rows cut by %s' % (W, H, how_x, how_y))
    target = s['w'] / float(s['h'])
    panels = []
    for i in range(n):
        r, c = divmod(i, cols)
        x0, x1 = xs[c]
        y0, y1 = ys[r]
        found = how_x == 'dividers' or how_y == 'dividers'
        ix, iy = round((x1 - x0) * (0.008 if found else 0.012)), round((y1 - y0) * (0.008 if found else 0.012))
        p = im.crop((x0 + ix, y0 + iy, x1 - ix, y1 - iy))
        pw, ph = p.size
        if pw / float(ph) > target:
            nw = round(ph * target)
            left = (pw - nw) // 2
            p = p.crop((left, 0, left + nw, ph))
        else:
            nh = round(pw / target)
            top = (ph - nh) // 2
            p = p.crop((0, top, pw, top + nh))
        if max(ImageStat.Stat(p.convert('L')).stddev) < 4:
            raise Fail('panel %d is blank' % (i + 1))
        mg = sum(1 for px in p.resize((32, 32)).getdata() if px[0] > 200 and px[2] > 200 and px[1] < 90)
        if mg > 40:
            raise Fail('panel %d still contains divider colour (the cut is off)' % (i + 1))
        panels.append(p)
    up = s.get('upscale', 2048)   # records saved before this setting existed get the default
    if up:
        import upscale
        panels = [upscale.upscale(p, up) for p in panels]
    return panels


def load_prompts(pkg, path):
    items = None
    if path and os.path.isfile(path):
        try:
            d = json.load(open(path, encoding='utf-8'))
            if isinstance(d, dict):
                for k in ('prompts', 'scenes', 'items'):
                    if isinstance(d.get(k), list):
                        d = d[k]
                        break
            if isinstance(d, list):
                items = d
        except Exception as e:
            say('::warning::GEMINI PAID: could not read the tagged prompts file, using the package scenes:', e)
    if items is None:
        items = pkg.get('scenes') or []
    texts = []
    for it in items:
        t = ''
        if isinstance(it, str):
            t = it
        elif isinstance(it, dict):
            t = next((str(it[k]) for k in ('prompt', 'text', 'flow_prompt', 'image_prompt', 'description') if it.get(k)), '')
        if not t.strip():
            die('a scene has no image prompt text')
        texts.append(t)
    if not texts:
        die('no scenes / image prompts found in the package')
    if isinstance(pkg.get('scenes'), list) and len(pkg['scenes']) != len(texts):
        say('::warning::GEMINI PAID: %d prompts but %d scenes in the package' % (len(texts), len(pkg['scenes'])))
    return texts


# ---------------------------------------------------------------- Google Drive (rclone)
def conf():
    c = os.environ.get('RCLONE_CONF', '')
    if not c:
        die('secret RCLONE_CONF is missing: Google Drive is needed for the batch queue')
    p = '/tmp/gemini_rclone.conf'
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.write(fd, c.encode())
    os.close(fd)
    return p


def root():
    return 'gdrive:%s/gemini-pending' % (os.environ.get('DRIVE_FOLDER') or 'FlowBatch')


def rc(args, inp=None, check=True):
    r = subprocess.run(['rclone'] + args + ['--config', conf(), '--retries', '3'], input=inp, capture_output=True)
    if check and r.returncode != 0:
        raise Fail('rclone %s failed: %s' % (args[0], r.stderr.decode('utf-8', 'replace')[-300:]))
    return r.stdout


def put_json(rel, obj):
    rc(['rcat', '%s/%s' % (root(), rel)], inp=json.dumps(obj, ensure_ascii=False, indent=1).encode())


def get_json(rel):
    return json.loads(rc(['cat', '%s/%s' % (root(), rel)]).decode())


def list_ids():
    r = rc(['lsf', '--dirs-only', root()], check=False).decode()
    return sorted(x.strip().strip('/') for x in r.split('\n') if x.strip() and not x.startswith('_'))


# ---------------------------------------------------------------- batch API
def submit_batch(model, items):
    body = {'batch': {'display_name': 'shorts-%d' % int(time.time()),
                      'input_config': {'requests': {'requests': [{'request': b, 'metadata': {'key': k}} for k, b in items]}}}}
    op = api('POST', '%s/models/%s:batchGenerateContent' % (API, model), body)
    if not op.get('name'):
        raise Fail('batch submit gave no job name: ' + json.dumps(op)[:300])
    return op['name']


def batch_status(name):
    op = api('GET', '%s/%s' % (API, name), timeout=120)
    st = str((op.get('metadata') or {}).get('state') or op.get('state') or '').upper()
    if 'SUCCEEDED' in st:
        return 'ok', op
    if any(x in st for x in ('FAILED', 'CANCELLED', 'EXPIRED')):
        return 'dead: ' + st, op
    if op.get('done') and op.get('error'):
        return 'dead: error ' + json.dumps(op['error'])[:200], op
    if op.get('done') and not st:
        return 'ok', op
    return 'wait', op


def batch_results(op, keys):
    r = op.get('response') or {}
    x = r.get('inlinedResponses') or r.get('inlined_responses') or {}
    if isinstance(x, dict):
        x = x.get('inlinedResponses') or x.get('inlined_responses') or []
    res = {}
    for pos, it in enumerate(x):
        k = (it.get('metadata') or {}).get('key') or (keys[pos] if pos < len(keys) else None)
        res[k] = it
    return res


# ---------------------------------------------------------------- commands
def cmd_detect(path):
    try:
        pkg = json.load(open(path, encoding='utf-8'))
    except Exception:
        return
    if not isinstance(pkg, dict) or norm_mode(pkg.get('image_mode')) not in MODE_NAMES:
        return
    s = settings(pkg)
    if pkg.get('gemini_ready'):
        mode = 'ready'
        out('sub', 'gemini-pending/%s/images' % pkg['gemini_ready'])
    else:
        mode = s['mode']
    out('mode', mode)
    pkg['image_mode'] = 'flow'   # the prepare job then makes the tagged prompts, voice and word timing as for Flow
    json.dump(pkg, open(path, 'w', encoding='utf-8'), ensure_ascii=False)
    say('::notice::Gemini paid images: mode %s, grid %dx%d, panel %d:%d, size %s, upscale to %s px, model %s' % (mode, s['rows'], s['cols'], s['w'], s['h'], s['size'], s['upscale'] or 'off', s['model']))


def cmd_peek(path):
    """Prints now | batch | ready when the package asks for paid Gemini images, nothing otherwise. Changes nothing. A bad setting exits 1."""
    try:
        pkg = json.load(open(path, encoding='utf-8'))
    except Exception:
        return
    if not isinstance(pkg, dict) or norm_mode(pkg.get('image_mode')) not in MODE_NAMES:
        return
    s = settings(pkg)
    print('ready' if pkg.get('gemini_ready') else s['mode'])


def cmd_fetch(rid, dest):
    """Copies the sliced pictures and the saved voice / word timing of a record from Drive into dest/images and dest/prep."""
    os.makedirs(os.path.join(dest, 'images'), exist_ok=True)
    os.makedirs(os.path.join(dest, 'prep'), exist_ok=True)
    rc(['copy', '%s/%s/images' % (root(), rid), os.path.join(dest, 'images')])
    rc(['copy', '%s/%s/prep' % (root(), rid), os.path.join(dest, 'prep')], check=False)
    n = len([x for x in os.listdir(os.path.join(dest, 'images')) if x.startswith('scene_')])
    if not n:
        die('no Gemini pictures found on Drive for record %s' % rid)
    say('Gemini paid: %d pictures and %d prep files fetched for %s' % (n, len(os.listdir(os.path.join(dest, 'prep'))), rid))


def cmd_flowmode():
    raw = sys.stdin.read()
    try:
        pkg = json.loads(raw)
    except Exception:
        sys.stdout.write(raw)
        return
    if isinstance(pkg, dict) and norm_mode(pkg.get('image_mode')) in MODE_NAMES:
        pkg['image_mode'] = 'flow'
    sys.stdout.write(json.dumps(pkg, ensure_ascii=False))


def gen_sheet(sh, texts, s, ratio):
    prompt = sheet_prompt([texts[j] for j in sh['scenes']], s)
    try:
        resp = api('POST', '%s/models/%s:generateContent' % (API, s['model']), req_body(prompt, ratio, s['size']))
        data = image_from(resp)
        if not data:
            return None, why_none(resp)
        return slice_sheet(data, s, len(sh['scenes'])), None
    except (ApiError, Fail) as e:
        return None, str(e)
    except Exception as e:
        return None, 'unusable image: ' + str(e)[:150]


def run_now(texts, sheets, s, ratio, outdir):
    os.makedirs(os.path.join(outdir, 'images'), exist_ok=True)
    todo = sheets
    for attempt in (1, 2):
        count_calls(len(todo))
        with ThreadPoolExecutor(max_workers=3) as ex:
            results = list(ex.map(lambda sh: gen_sheet(sh, texts, s, ratio), todo))
        bad = []
        for sh, (panels, err) in zip(todo, results):
            if err:
                bad.append((sh, err))
                continue
            for j, p in zip(sh['scenes'], panels):
                p.save(os.path.join(outdir, 'images', 'scene_%02d.png' % (j + 1)))
        if not bad:
            say('Gemini paid: all %d sheets done' % len(sheets))
            return
        for sh, err in bad:
            say('::warning::GEMINI PAID: sheet %d (scenes %s) failed: %s' % (sh['i'] + 1, [j + 1 for j in sh['scenes']], err))
        if attempt == 2:
            break
        time.sleep(20)
        todo = [sh for sh, _ in bad]
    die('sheets still failing after their one retry: ' + '; '.join('sheet %d: %s' % (sh['i'] + 1, err) for sh, err in bad) +
        '. Nothing more was spent.')


def run_batch(pkg, texts, sheets, s, ratio, opt):
    conf()
    origin = opt.get('--origin') or 'standalone'
    prep = opt.get('--prep')
    rid = time.strftime('%Y%m%d-%H%M%S', time.gmtime()) + '-' + (os.environ.get('GITHUB_RUN_ID') or 'local')
    if origin == 'batch' and opt.get('--name'):
        rid += '-' + re.sub(r'[^A-Za-z0-9_-]+', '_', opt['--name'])[:40]
    count_calls(len(sheets))
    # detect rewrote image_mode to flow on disk: store the Gemini mode so the render run is detected again
    put_json('%s/package.json' % rid, dict(pkg, image_mode='gemini_paid'))
    # The voice and the word timing are made ONCE (in the prepare step of this run). They are saved here and the render run takes them
    # from Drive, so no second voice is made. Saved BEFORE the batch is submitted, so a failure here costs nothing.
    if prep and os.path.isdir(prep) and any(x.startswith('shorts_flow') for x in os.listdir(prep)):
        rc(['copy', prep, '%s/%s/prep' % (root(), rid), '--include', 'shorts_flow*'])
        say('Gemini paid: voice, word timing and tagged prompts saved on Drive (record %s/prep)' % rid)
    else:
        say('::warning::GEMINI PAID: no prepared voice found to save; the render run will make the voice itself')
    items = [('sheet_%d' % sh['i'], req_body(sheet_prompt([texts[j] for j in sh['scenes']], s), ratio, s['size'])) for sh in sheets]
    name = submit_batch(s['model'], items)
    rec = {'id': rid, 'created': int(time.time()), 'status': 'pending', 'settings': s, 'texts': texts, 'sheets': sheets,
           'batch': {'name': name, 'idx': [sh['i'] for sh in sheets], 'submitted': int(time.time())},
           'origin': origin, 'name': opt.get('--name') or '',
           'scheduled': bool(pkg.get('publish_at')), 'run': os.environ.get('GITHUB_RUN_ID', '')}
    try:
        put_json('%s/record.json' % rid, rec)
    except Exception as e:
        die('batch %s WAS SUBMITTED but its Drive record could not be saved (%s). Note the job name.' % (name, e))
    say('::notice::Gemini paid batch submitted: %s (%d sheets). Record %s. gemini_check.yml renders the reel when it is done.' % (name, len(sheets), rid))
    out('record', rid)


def cmd_run(args):
    opt = dict(zip(args[::2], args[1::2]))
    pkg = json.load(open(opt['--package'], encoding='utf-8'))
    s = settings(pkg)
    texts = load_prompts(pkg, opt.get('--prompts'))
    per = s['rows'] * s['cols']
    sheets = [{'i': i, 'scenes': list(range(k, min(k + per, len(texts)))), 'ok': False, 'tries': 1} for i, k in enumerate(range(0, len(texts), per))]
    ratio = sheet_ratio(s)
    say('Gemini paid: %d scenes -> %d sheets of %dx%d, sheet ratio %s, panel %d:%d, size %s, upscale to %s px, mode %s, model %s' %
        (len(texts), len(sheets), s['rows'], s['cols'], ratio, s['w'], s['h'], s['size'], s['upscale'] or 'off', s['mode'], s['model']))
    if s['mode'] == 'now':
        run_now(texts, sheets, s, ratio, opt.get('--out', 'gemini_out'))
    else:
        run_batch(pkg, texts, sheets, s, ratio, opt)


def fail_rec(rec, rid, msg):
    rec['status'] = 'failed'
    rec['error'] = msg
    put_json('%s/record.json' % rid, rec)
    say('::error::GEMINI PAID BATCH FAILED: package record %s, job %s: %s. Nothing was regenerated at full price.' % (rid, (rec.get('batch') or {}).get('name'), msg))
    FAILED.append(rid)


def check_one(rid):
    rec = get_json('%s/record.json' % rid)
    if rec.get('status') != 'pending':
        return
    s = rec['settings']
    ratio = sheet_ratio(s)
    b = rec['batch']
    age_h = (time.time() - b['submitted']) / 3600.0
    try:
        st, op = batch_status(b['name'])
    except ApiError as e:
        if e.code == 404:
            return fail_rec(rec, rid, 'job not found (expired?) %s' % e)
        say('::warning::%s: could not read the batch status now (%s), will try again' % (rid, e))
        return
    if st == 'wait':
        if age_h > EXPIRE_H:
            return fail_rec(rec, rid, 'not finished after %d h (Gemini batch jobs expire after 48 h)' % EXPIRE_H)
        say('%s: batch %s still running (%.1f h)' % (rid, b['name'], age_h))
        return
    if st.startswith('dead'):
        return fail_rec(rec, rid, st)
    res = batch_results(op, ['sheet_%d' % i for i in b['idx']])
    bad = []
    tmp = tempfile.mkdtemp()
    for i in b['idx']:
        sh = rec['sheets'][i]
        try:
            it = res.get('sheet_%d' % i)
            if not it:
                raise Fail('no result returned for this sheet')
            if it.get('error'):
                raise Fail('API error ' + json.dumps(it['error'])[:200])
            data = image_from(it.get('response'))
            if not data:
                raise Fail(why_none(it.get('response')))
            panels = slice_sheet(data, s, len(sh['scenes']))
        except Fail as e:
            bad.append((i, str(e)))
            continue
        except Exception as e:
            bad.append((i, 'unusable image: ' + str(e)[:150]))
            continue
        d = os.path.join(tmp, 'images')
        os.makedirs(d, exist_ok=True)
        for j, p in zip(sh['scenes'], panels):
            p.save(os.path.join(d, 'scene_%02d.png' % (j + 1)))
        rc(['copy', d, '%s/%s/images' % (root(), rid)])
        sh['ok'] = True
    if bad:
        final = [(i, m) for i, m in bad if rec['sheets'][i]['tries'] >= 2]
        if final:
            return fail_rec(rec, rid, 'sheets failed after their retry: ' + '; '.join('sheet %d: %s' % (i + 1, m) for i, m in final))
        for i, m in bad:
            say('::warning::%s: sheet %d failed (%s), one retry in a small batch' % (rid, i + 1, m))
        count_calls(len(bad))
        items = [('sheet_%d' % i, req_body(sheet_prompt([rec['texts'][j] for j in rec['sheets'][i]['scenes']], s), ratio, s['size'])) for i, _ in bad]
        name = submit_batch(s['model'], items)
        rec['batch'] = {'name': name, 'idx': [i for i, _ in bad], 'submitted': int(time.time())}
        for i, _ in bad:
            rec['sheets'][i]['tries'] += 1
        put_json('%s/record.json' % rid, rec)
        return
    rec['status'] = 'ready'
    put_json('%s/record.json' % rid, rec)
    say('%s: all %d sheets are ready, images on Drive' % (rid, len(rec['sheets'])))


def gh_busy():
    r = subprocess.run(['gh', 'run', 'list', '--workflow', 'shorts.yml', '--limit', '30', '--json', 'status', '--jq',
                        '[.[] | select(.status != "completed")] | length'], capture_output=True, text=True)
    if r.stdout.strip() != '0':
        say('A Hindi Shorts run is going or waiting (or gh failed: %s); the next package waits.' % r.stderr.strip()[:200])
        return True
    return False


def epoch(iso):
    try:
        d = datetime.datetime.fromisoformat(str(iso).replace('Z', '+00:00'))
        if d.tzinfo is None:
            d = d.replace(tzinfo=datetime.timezone.utc)
        return d.timestamp()
    except Exception:
        return 0


def dispatch_batch(items):
    """Batch reels: the package goes back into jobs/batch/ on main (with gemini_ready) and Shorts Batch is started; it renders the reel from
    the Drive pictures and saves it in reels/ready/, where the Reel Scheduler posts it as before."""
    repo = os.environ.get('GITHUB_REPOSITORY')
    started = False
    for _, rid, rec in items:
        pkg = get_json('%s/package.json' % rid)
        pkg['gemini_ready'] = rid
        base = re.sub(r'[^A-Za-z0-9_.-]+', '_', rec.get('name') or rid)
        content = base64.b64encode(json.dumps(pkg, ensure_ascii=False, indent=1).encode()).decode()
        r = subprocess.run(['gh', 'api', '-X', 'PUT', 'repos/%s/contents/jobs/batch/%s.json' % (repo, base),
                            '-f', 'message=Gemini images ready: %s [skip ci]' % base, '-f', 'content=' + content, '-f', 'branch=main'],
                           capture_output=True)
        if r.returncode != 0:
            say('::error::GEMINI PAID: could not put %s back into jobs/batch: %s' % (base, r.stderr.decode('utf-8', 'replace')[:300]))
            FAILED.append(rid)
            continue
        rec['status'] = 'dispatched'
        put_json('%s/record.json' % rid, rec)
        started = True
        say('::notice::Images ready, batch package %s is back in jobs/batch/ for the render' % base)
    if started:
        r = subprocess.run(['gh', 'workflow', 'run', 'shorts_batch.yml', '--ref', 'main'], capture_output=True)
        if r.returncode != 0:
            say('::error::GEMINI PAID: could not start Shorts Batch: %s. Run it by hand.' % r.stderr.decode('utf-8', 'replace')[:300])
            FAILED.append('shorts_batch')


def dispatch_next(ids):
    ready = []
    for rid in ids:
        try:
            rec = get_json('%s/record.json' % rid)
        except Exception:
            continue
        if rec.get('status') == 'ready':
            ready.append((rec['created'], rid, rec))
    ready.sort(key=lambda x: x[0])
    dispatch_batch([x for x in ready if x[2].get('origin') == 'batch'])
    ready = [x for x in ready if x[2].get('origin') != 'batch']
    if not ready or gh_busy():
        return
    _, rid, rec = ready[0]
    pkg = get_json('%s/package.json' % rid)
    pkg['gemini_ready'] = rid
    now = time.time()
    delay = float(os.environ.get('GEMINI_READY_DELAY_MIN') or 20) * 60
    interval = float(os.environ.get('SHORTS_INTERVAL_HOURS') or 4) * 3600
    slot = None
    if pkg.get('publish_at'):
        orig = epoch(pkg['publish_at'])
        try:
            last = float(get_json('_schedule.json').get('last_epoch', 0))
        except Exception:
            last = 0
        slot = orig if orig > now + delay else max(last + interval, now + delay)
        pkg['publish_at'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(slot))
    payload = json.dumps({'package': json.dumps(pkg, ensure_ascii=False)})
    if len(payload) > 64000:
        return fail_rec(rec, rid, 'package is too long for a workflow input (%d characters)' % len(payload))
    r = subprocess.run(['gh', 'workflow', 'run', 'shorts.yml', '--ref', os.environ.get('GH_REF') or 'main', '--json'],
                       input=payload.encode(), capture_output=True)
    if r.returncode != 0:
        say('::error::GEMINI PAID: could not start Hindi Shorts for %s: %s' % (rid, r.stderr.decode('utf-8', 'replace')[:300]))
        FAILED.append(rid)
        return
    rec['status'] = 'dispatched'
    put_json('%s/record.json' % rid, rec)
    if slot:
        put_json('_schedule.json', {'last_epoch': max(last, slot)})
    say('::notice::Images ready, Hindi Shorts started for %s%s' % (rid, (', posts at ' + pkg['publish_at']) if pkg.get('publish_at') else ' (posts as soon as the video is ready)'))


def cmd_check():
    if not os.environ.get('RCLONE_CONF'):
        say('No RCLONE_CONF, nothing to check')
        return
    ids = list_ids()
    say('Gemini paid records on Drive: %d' % len(ids))
    for rid in ids:
        try:
            check_one(rid)
        except Exception as e:
            say('::warning::%s: %s (will try again next time)' % (rid, e))
    dispatch_next(ids)
    if FAILED:
        die('failed: ' + ', '.join(FAILED))


if __name__ == '__main__':
    a = sys.argv[1:]
    cmd = a[0] if a else ''
    if cmd == 'detect':
        cmd_detect(a[1])
    elif cmd == 'peek':
        cmd_peek(a[1])
    elif cmd == 'fetch':
        cmd_fetch(a[1], a[2])
    elif cmd == 'run':
        cmd_run(a[1:])
    elif cmd == 'check':
        cmd_check()
    elif cmd == 'flowmode':
        cmd_flowmode()
    else:
        die('use: detect | peek | fetch | run | check | flowmode')
