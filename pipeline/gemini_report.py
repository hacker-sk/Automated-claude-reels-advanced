#!/usr/bin/env python3
"""Run report for the Gemini paid API pictures: tokens, estimated cost, sheets, slicer, upscaler (used by pipeline/gemini_grid.py).

The Gemini paid API makes the pictures by API requests (generateContent, one request per sheet, or one batchGenerateContent job).
It is NOT the Google Flow app. Only GEMINI_PAID_API_KEY is used for it, and only for the pictures.

Every API answer carries usageMetadata (prompt tokens, image output tokens, thinking tokens). The cost here is those real token counts
times the rates below, so it is an ESTIMATE; the real charge is on Google AI Studio > Usage and billing. The rates can be changed with
repository variables (Settings > Secrets and variables > Actions > Variables); an empty variable means the default:
  GEMINI_PRICE_INPUT_PER_M       USD per 1M input tokens                default 0.50
  GEMINI_PRICE_IMAGE_OUT_PER_M   USD per 1M image output tokens         default 60.00  (1K picture = 1120 tokens = about $0.067;
                                                                         the cheaper Lite model is $30.00 per 1M)
  GEMINI_PRICE_TEXT_OUT_PER_M    USD per 1M text / thinking tokens      default 3.00
  GEMINI_BATCH_FACTOR            price factor of batch mode             default 0.5  (half price)
  USD_INR                        optional: also show the cost in rupees (for example 85)
"""
import datetime
import json
import os
import re
import threading

SIZE_TOKENS = {'512': 747, '1K': 1120, '2K': 1680, '4K': 2520}   # output image tokens per picture, published by Google
DEFAULTS = {'GEMINI_PRICE_INPUT_PER_M': 0.50, 'GEMINI_PRICE_IMAGE_OUT_PER_M': 60.0, 'GEMINI_PRICE_TEXT_OUT_PER_M': 3.0, 'GEMINI_BATCH_FACTOR': 0.5}
_LOCK = threading.Lock()
LEDGER = []        # one dict per API request (one sheet, one try)
NOTES = []         # lines that explain what happened (warnings, retries)


def say(*a):
    print(' '.join(str(x) for x in a) + '\n', end='', flush=True)


def rates():
    out, changed = {}, []
    for k, d in DEFAULTS.items():
        raw = (os.environ.get(k) or '').strip()
        try:
            out[k] = float(raw) if raw else d
            if raw and out[k] != d:
                changed.append('%s=%s' % (k, raw))
        except ValueError:
            out[k] = d
            NOTES.append('::warning::GEMINI PAID API: repository variable %s "%s" is not a number, the default %s is used' % (k, raw, d))
    out['changed'] = changed
    try:
        out['USD_INR'] = float((os.environ.get('USD_INR') or '').strip() or 0)
    except ValueError:
        out['USD_INR'] = 0
    return out


def usage_of(resp):
    """Token counts of one API answer (real numbers from usageMetadata). source = 'api'; without usageMetadata the counts are 0 and source = 'none'."""
    u = (resp or {}).get('usageMetadata') or {}
    if not u:
        return {'source': 'none', 'prompt': 0, 'image_out': 0, 'text_out': 0, 'thinking': 0, 'total': 0}
    cand = int(u.get('candidatesTokenCount') or 0)
    det = u.get('candidatesTokensDetails') or []
    img = sum(int(d.get('tokenCount') or 0) for d in det if str(d.get('modality', '')).upper() == 'IMAGE')
    if not det:
        img = cand
    think = int(u.get('thoughtsTokenCount') or 0)
    return {'source': 'api', 'prompt': int(u.get('promptTokenCount') or 0), 'image_out': img, 'text_out': max(0, cand - img) + think,
            'thinking': think, 'total': int(u.get('totalTokenCount') or 0)}


def cost_of(usage, batch=False, size='1K'):
    """USD for one answer. Without usage numbers the published tokens per picture of that size are used (marked estimated)."""
    r = rates()
    f = r['GEMINI_BATCH_FACTOR'] if batch else 1.0
    est = usage.get('source') != 'api'
    img = usage.get('image_out') or (SIZE_TOKENS.get(size, 1120) if est else 0)
    c_in = usage.get('prompt', 0) / 1e6 * r['GEMINI_PRICE_INPUT_PER_M'] * f
    c_img = img / 1e6 * r['GEMINI_PRICE_IMAGE_OUT_PER_M'] * f
    c_txt = usage.get('text_out', 0) / 1e6 * r['GEMINI_PRICE_TEXT_OUT_PER_M'] * f
    return {'input': c_in, 'image': c_img, 'text': c_txt, 'total': c_in + c_img + c_txt, 'estimated_tokens': est, 'image_tokens_used': img}


def preflight(texts_chars, sheets, size, batch):
    """What the run is expected to cost BEFORE anything is sent (prompt tokens are about 4 characters each)."""
    r = rates()
    f = r['GEMINI_BATCH_FACTOR'] if batch else 1.0
    per = []
    for ch in texts_chars:
        t_in = ch / 4.0
        t_img = SIZE_TOKENS.get(size, 1120)
        per.append({'input_tokens': round(t_in), 'image_tokens': t_img,
                    'usd': (t_in / 1e6 * r['GEMINI_PRICE_INPUT_PER_M'] + t_img / 1e6 * r['GEMINI_PRICE_IMAGE_OUT_PER_M']) * f})
    return per


def money(usd, r=None):
    r = r or rates()
    s = '$%.4f' % usd
    if r.get('USD_INR'):
        s += ' (about Rs %.2f)' % (usd * r['USD_INR'])
    return s


def add(entry):
    with _LOCK:
        LEDGER.append(entry)


def entry_line(e):
    u = e.get('usage') or {}
    c = e.get('cost') or {}
    head = 'sheet %d try %d (scenes %s): ' % (e['sheet'], e['attempt'], ','.join(str(x) for x in e['scenes']))
    if not e.get('ok'):
        return head + 'FAILED after %.1f s: %s' % (e.get('seconds', 0), e.get('error'))
    return head + 'ok, %.1f s, HTTP %s, input %s tokens, image output %s tokens, thinking %s tokens, total %s tokens, est. %s%s' % (
        e.get('seconds', 0), e.get('http'), format(u.get('prompt', 0), ','), format(u.get('image_out', 0), ','), format(u.get('thinking', 0), ','),
        format(u.get('total', 0), ','), money(c.get('total', 0)), ' (token counts not given by the API, published per-picture tokens used)' if c.get('estimated_tokens') else '')


def totals(entries):
    t = {'requests': len(entries), 'ok': sum(1 for e in entries if e.get('ok')), 'failed': sum(1 for e in entries if not e.get('ok')),
         'prompt': 0, 'image_out': 0, 'text_out': 0, 'thinking': 0, 'total_tokens': 0, 'usd': 0.0, 'usd_ok_only': 0.0}
    for e in entries:
        u, c = e.get('usage') or {}, e.get('cost') or {}
        t['prompt'] += u.get('prompt', 0)
        t['image_out'] += u.get('image_out', 0)
        t['text_out'] += u.get('text_out', 0)
        t['thinking'] += u.get('thinking', 0)
        t['total_tokens'] += u.get('total', 0)
        t['usd'] += c.get('total', 0)
        if e.get('ok'):
            t['usd_ok_only'] += c.get('total', 0)
    return t


def _scene_no(u):
    m = re.search(r'scene (\d+)', u.get('tag') or '')
    return int(m.group(1)) if m else 0


def build(run, entries, up_events, up_info, extra_notes=None):
    """run = dict(mode, model, size, ratio, grid, upscale, scenes, sheets, run_id, ...). Returns (text, data)."""
    r = rates()
    entries = sorted(entries, key=lambda e: (e['sheet'], e['attempt']))
    up_events = sorted(up_events, key=_scene_no)
    batch = run.get('mode') == 'batch'
    t = totals(entries)
    ok_sheets = len({e['sheet'] for e in entries if e.get('ok')})
    pics = run.get('scenes', 0)
    L = []
    A = L.append
    A('=' * 78)
    A('GEMINI PAID API REPORT')
    A('=' * 78)
    A('What this is: the pictures were made by the Gemini paid API (API requests with the secret GEMINI_PAID_API_KEY), NOT by the Google Flow app.')
    A('Key use: GEMINI_PAID_API_KEY is used for the pictures only. The voiceover and every other Gemini call use the free-tier GEMINI_API_KEY keys.')
    A('Request type: %s' % ('batchGenerateContent (one batch job, half price, up to 24 h)' if batch else 'generateContent (one API request per sheet, answer comes back at once)'))
    A('Model %s | mode %s | sheet size asked %s | grid %dx%d | panel ratio %s | sheet ratio %s' % (
        run.get('model'), run.get('mode'), run.get('size'), run.get('rows', 0), run.get('cols', 0), run.get('panel_ratio'), run.get('sheet_ratio')))
    A('Shapes: the SHEET is a %s image (%s), each final PANEL is %s (%s). The sheet ratio is the closest one the API supports to the whole grid.' % (
        (run.get('sheet_shape') or '?').upper(), run.get('sheet_ratio'), (run.get('panel_shape') or '?').upper(), run.get('panel_ratio')))
    A('One sheet = ONE generated image that holds %d pictures (%s); it is cut apart afterwards. So %d pictures cost %d image generations.' % (
        run.get('rows', 1) * run.get('cols', 1), '%dx%d' % (run.get('rows', 1), run.get('cols', 1)), pics, run.get('sheets', 0)))
    A('')
    A('SHEETS AND API REQUESTS')
    A('Scenes %d -> sheets planned %d | API requests sent %d (ok %d, failed %d) | sheets finished %d of %d' % (
        pics, run.get('sheets', 0), t['requests'], t['ok'], t['failed'], ok_sheets, run.get('sheets', 0)))
    for e in entries:
        A('  ' + entry_line(e))
    A('')
    A('DEBUG FILES (folder report/, uploaded as the artifact gemini-paid-api-report)')
    A('  sheets/ ........................ every generated SHEET exactly as the API returned it, before slicing (one file per try)')
    A('  panels_before_upscale/ ......... every panel after slicing, before the upscaler (scene_NN.png)')
    A('  upscaled/ ...................... every panel after the upscaler (scene_NN.jpg, JPEG quality 95 to keep the artifact small; lossless PNGs are in flow-images)')
    A('  sheet_N_prompt.txt ............. the exact prompt sent for each sheet')
    A('  report.txt / report.json ....... this report')
    A('')
    A('TOKENS (real numbers from the API answers)')
    A('  input (prompt) tokens ........ %s' % format(t['prompt'], ','))
    A('  image output tokens .......... %s' % format(t['image_out'], ','))
    A('  thinking / text tokens ....... %s' % format(t['text_out'], ','))
    A('  total tokens (as reported) ... %s' % format(t['total_tokens'], ','))
    A('')
    A('ESTIMATED COST (tokens x rates, %s)' % ('batch price = %.0f%% of normal' % (r['GEMINI_BATCH_FACTOR'] * 100) if batch else 'normal price'))
    A('  rates used: input $%.2f / 1M, image output $%.2f / 1M, text+thinking $%.2f / 1M%s' % (
        r['GEMINI_PRICE_INPUT_PER_M'], r['GEMINI_PRICE_IMAGE_OUT_PER_M'], r['GEMINI_PRICE_TEXT_OUT_PER_M'],
        ' (changed by repository variables: %s)' % ', '.join(r['changed']) if r['changed'] else ' (defaults)'))
    if t['requests']:
        A('  one sheet, average ........... %s' % money(t['usd'] / t['requests'], r))
    A('  this run, all requests ....... %s' % money(t['usd'], r))
    if t['failed']:
        A('  of which failed requests ..... %s (a failed request is normally not billed; check Google AI Studio)' % money(t['usd'] - t['usd_ok_only'], r))
    if pics:
        A('  per final picture ............ %s' % money(t['usd'] / pics, r))
    A('  Check the real charge in Google AI Studio > Usage and billing; this is an estimate, not an invoice.')
    A('')
    A('SLICER (the sheet is cut into pictures along the magenta divider lines)')
    for e in entries:
        s = e.get('slice') or {}
        if s:
            A('  sheet %d try %d: sheet %s px = %s (asked %s %s, %s), %s bytes returned, columns cut by %s, rows cut by %s, panels after cut %s' % (
                e['sheet'], e['attempt'], 'x'.join(str(x) for x in e.get('sheet_px', [])), (s.get('sheet_shape') or '?').upper(),
                (s.get('asked_shape') or '?').upper(), s.get('asked_ratio') or '?', 'MATCH' if s.get('shape_match') else 'DIFFERENT',
                format(e.get('sheet_bytes', 0), ','), s.get('how_x'), s.get('how_y'), ', '.join('%dx%d' % tuple(p) for p in s.get('panel_px', []))))
    A('')
    A('UPSCALER (Real-ESRGAN on the runner CPU: free, no API)')
    if up_info:
        A('  model: %s' % up_info.get('model'))
        A('  weights: %s (%s KB) | torch %s | %s CPU threads | tiles %s px, overlap %s px | model load %s s' % (
            up_info.get('weights'), up_info.get('weights_kb'), up_info.get('torch'), up_info.get('cpu_threads'), up_info.get('tile'), up_info.get('overlap'),
            up_info.get('load_seconds')))
    n_ok = sum(1 for u in up_events if u['method'] == 'Real-ESRGAN')
    n_bad = sum(1 for u in up_events if 'FAILED' in u['method'])
    n_other = len(up_events) - n_ok - n_bad
    A('  pictures: %d | Real-ESRGAN ok %d | plain Lanczos because of an ERROR %d | not needed / off %d | target long edge %s px' % (
        len(up_events), n_ok, n_bad, n_other, run.get('upscale') or 'off'))
    for u in up_events:
        A('  %s: %dx%d -> %dx%d, %s, %.1f s%s' % (u['tag'] or 'picture', u['in'][0], u['in'][1], u['out'][0], u['out'][1], u['method'], u['seconds'],
                                                 (', ERROR ' + u['error']) if u.get('error') else ''))
    if n_bad:
        A('  !! The upscaler failed for %d picture(s); they were enlarged with plain Lanczos (softer). See the ERROR text above.' % n_bad)
    notes = list(NOTES) + list(extra_notes or [])
    if notes:
        A('')
        A('NOTES')
        for n in notes:
            A('  ' + n.replace('::warning::', 'warning: ').replace('::error::', 'error: '))
    A('')
    A('FILES (artifact gemini-paid-api-report, also inside the debug artifact run-debug-sheets/gemini_paid_api): report.txt, report.json, '
      'sheet_N_prompt.txt (the exact text sent), sheets/ (the sheets as the API returned them, JPEG)')
    A('=' * 78)
    data = {'created': datetime.datetime.utcnow().strftime('%Y-%m-%dT%H:%M:%SZ'), 'run': run, 'rates': {k: v for k, v in r.items() if k != 'changed'},
            'requests': entries, 'totals': t, 'upscaler': {'info': up_info, 'pictures': up_events}, 'notes': notes}
    return '\n'.join(L), data


def markdown(text, data):
    """Short version for the run page (GITHUB_STEP_SUMMARY)."""
    t, run, r = data['totals'], data['run'], rates()
    ups = data['upscaler']['pictures']
    bad = sum(1 for u in ups if 'FAILED' in u['method'])
    m = ['## Gemini paid API report', '',
         'Pictures made by the **Gemini paid API** (API requests, key `GEMINI_PAID_API_KEY`), not by the Google Flow app.', '',
         '| | |', '|---|---|',
         '| Model / mode | %s / %s |' % (run.get('model'), run.get('mode')),
         '| Scenes / sheets | %s / %s (%sx%s grid, one image per sheet) |' % (run.get('scenes'), run.get('sheets'), run.get('rows'), run.get('cols')),
         '| API requests | %d sent, %d ok, %d failed |' % (t['requests'], t['ok'], t['failed']),
         '| Tokens | input %s, image output %s, thinking/text %s |' % (format(t['prompt'], ','), format(t['image_out'], ','), format(t['text_out'], ',')),
         '| Estimated cost | **%s** this run, %s per sheet, %s per picture |' % (
             money(t['usd'], r), money(t['usd'] / t['requests'], r) if t['requests'] else '-', money(t['usd'] / run['scenes'], r) if run.get('scenes') else '-'),
         '| Upscaler | %d pictures, %d with Real-ESRGAN, %d fell back to Lanczos |' % (len(ups), sum(1 for u in ups if u['method'] == 'Real-ESRGAN'), bad), '',
         'Estimate = real token counts x rates; the real charge is in Google AI Studio > Usage and billing.']
    return '\n'.join(m) + '\n'


def save(outdir, text, data, md=None):
    os.makedirs(outdir, exist_ok=True)
    with open(os.path.join(outdir, 'report.txt'), 'w', encoding='utf-8') as f:
        f.write(text + '\n')
    with open(os.path.join(outdir, 'report.json'), 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    p = os.environ.get('GITHUB_STEP_SUMMARY')
    if p and md:
        try:
            with open(p, 'a', encoding='utf-8') as f:
                f.write(md)
        except Exception as e:  # noqa
            say('::warning::GEMINI PAID API: could not write the run summary page: %s' % e)
