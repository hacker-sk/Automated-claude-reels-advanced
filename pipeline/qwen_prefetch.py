#!/usr/bin/env python3
"""Qwen prefetch worker for the Shorts Batch workflow (started in the background by pipeline/run_batch.sh).

While the batch voices, times and assembles one reel after another, this worker keeps the Qwen GPU busy: it reads every package in jobs/batch/
(file name order, new packages pushed during the run included), and makes the picture of every scene, reel after reel, without pauses. The
pictures go to QWEN_CACHE_DIR (pipeline/qwen_cache.py). When the renderer reaches a scene, the qwenmodal provider takes the finished picture
from there, or waits for it if the worker is still on it. So the container gets one long stream of requests instead of short bursts with
minutes of video work in between, and the 20-second scaledown does not shut it down between reels.

It sends exactly what the renderer would send (pipeline/qwen_modal.build_body on the scene's image_prompt of the molded, parsed package, with
the scene's own negative: image negative, else image_defaults negative). If the renderer builds a different negative the cache key differs and
the renderer simply makes that picture itself. Every picture is also kept under QWEN_CACHE_DIR/debug/<reel>/scene-NN.png (+ json) for the
artifact qwen-pictures. A picture it cannot make is marked failed and the renderer makes it itself (Qwen live, then Cloudflare and the other
fallbacks), so a prefetch problem never costs a reel. The worker stops when the stop file appears (run_batch.sh writes it at the end) and
starts no new reel after BATCH_DEADLINE (epoch seconds, the batch's time budget).
Packages whose image_mode asks for paid Gemini grids (gemini_paid) are skipped: their pictures are not made by Qwen.
Environment: QWEN_CACHE_DIR (required), QWEN_PREFETCH_W / QWEN_PREFETCH_H (default 1024 x 1024, the square reel layout), the QWEN_* values.
"""
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from pipeline import package, qwen_cache, qwen_modal  # noqa: E402

GEMINI_MODES = {'gemini_paid', 'gemini', 'geminipaid', 'gemini_grid', 'paid_gemini'}


def log(*a):
    print('[prefetch]', *a, flush=True)


def gemini_package(raw):
    """True when the package says image_mode gemini_paid (the paid Gemini grid makes its pictures, not Qwen)."""
    try:
        d = json.loads(raw)
    except Exception:  # noqa
        return False
    return isinstance(d, dict) and re.sub(r'[\s-]+', '_', str(d.get('image_mode') or '').strip().lower()) in GEMINI_MODES


def heartbeat(d):
    while True:
        qwen_cache.touch(os.path.join(d, 'heartbeat'))
        time.sleep(10)


def molded(raw):
    """The package as the batch renders it: molded the same way run_batch.sh does (pipeline/image_mode.py cloudflare)."""
    try:
        p = subprocess.run([sys.executable, os.path.join(ROOT, 'pipeline', 'image_mode.py'), 'cloudflare'], input=raw,
                           capture_output=True, text=True, cwd=ROOT, timeout=120)
        if p.returncode == 0 and p.stdout.strip():
            return p.stdout
    except Exception as e:  # noqa
        log('molding failed, using the package as written: ' + str(e)[:120])
    return raw


def scene_negative(sc, defaults):
    """The story-specific negative of one scene: its own image negative, else image_defaults negative; '' when none."""
    for src in (sc.get('image') if isinstance(sc, dict) else None, sc.get('image_fields') if isinstance(sc, dict) else None, defaults):
        n = qwen_modal.package_negative(src)
        if n:
            return n
    return ''


def main():
    d = qwen_cache.cache_dir()
    if not d:
        log('QWEN_CACHE_DIR is not set, nothing to do')
        return 0
    threading.Thread(target=heartbeat, args=(d,), daemon=True).start()
    gw = int(os.environ.get('QWEN_PREFETCH_W') or 1024)
    gh = int(os.environ.get('QWEN_PREFETCH_H') or 1024)
    try:
        deadline = float(os.environ.get('BATCH_DEADLINE') or 0)
    except ValueError:
        deadline = 0.0
    stop = os.path.join(d, 'stop')
    seen = set()
    queue = []
    broken = ''
    made = 0
    log('started (%dx%d, mode %s)' % (gw, gh, qwen_modal.effective()['mode']))
    while not os.path.exists(stop):
        todo = []
        for f in sorted(glob.glob(os.path.join(ROOT, 'jobs', 'batch', '*.json'))):
            try:
                with open(f, encoding='utf-8') as fh:
                    raw = fh.read()
            except OSError:
                continue
            sig = os.path.basename(f) + ':' + hashlib.sha1(raw.encode('utf-8')).hexdigest()
            if sig not in seen:
                todo.append((f, raw, sig))
        for f, raw, sig in todo:
            seen.add(sig)
            name = os.path.basename(f)
            if gemini_package(raw):
                log(name + ': image_mode is paid Gemini, no Qwen pictures planned')
                continue
            try:
                pkg = package.parse(molded(raw))
                scenes = pkg['scenes']
            except Exception as e:  # noqa
                log(name + ': package not readable here (' + str(e)[:150] + '), the renderer handles it')
                continue
            defaults = pkg.get('image_defaults') if isinstance(pkg, dict) else None
            jobs = []
            for i, sc in enumerate(scenes):
                text = sc.get('image_prompt') if isinstance(sc, dict) else None
                if not isinstance(text, str) or not text.strip():
                    continue
                body, s = qwen_modal.build_body(text, gw, gh, scene_negative(sc, defaults))
                k = qwen_cache.key(body)
                jobs.append((i + 1, k, body, s))
                if not os.path.exists(qwen_cache.path(d, k, '.png')):
                    qwen_cache.touch(qwen_cache.path(d, k, '.plan'))
            # every known reel is planned at once, so the renderer waits for its pictures instead of making them a second time
            queue.append((name, jobs))
            log('%s: %d pictures planned' % (name, len(jobs)))
        if broken:
            for _, js in queue:
                for _, k, _, _ in js:
                    qwen_cache.touch(qwen_cache.path(d, k, '.fail'))
            queue = []
        if not queue or broken or (deadline and time.time() > deadline):
            time.sleep(10)
            continue
        name, jobs = queue.pop(0)
        t0 = time.time()
        for n, k, body, s in jobs:
            png = qwen_cache.path(d, k, '.png')
            if os.path.exists(png) or os.path.exists(qwen_cache.path(d, k, '.live')):
                continue
            if os.path.exists(stop):
                break
            if broken:
                qwen_cache.touch(qwen_cache.path(d, k, '.fail'))
                continue
            try:
                im = qwen_modal.request(body, s)
                tmp = png + '.tmp'
                im.save(tmp, 'PNG')
                os.replace(tmp, png)
                qwen_modal.save_debug(im, body, s, '%s/scene-%02d' % (os.path.splitext(name)[0], n), 'prefetch')
                made += 1
                log('%s scene %d ready' % (name, n))
            except qwen_modal.Refused as e:
                broken = str(e)[:200]
                log('Qwen cannot be used (' + broken + '); the renderer falls back to the other providers')
                qwen_cache.touch(qwen_cache.path(d, k, '.fail'))
            except Exception as e:  # noqa
                log('%s scene %d failed: %s' % (name, n, str(e)[:200]))
                qwen_cache.touch(qwen_cache.path(d, k, '.fail'))
        log('%s: done in %.0f s' % (name, time.time() - t0))
    log('stopped, %d pictures made' % made)
    return 0


if __name__ == '__main__':
    sys.exit(main())
