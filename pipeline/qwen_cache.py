#!/usr/bin/env python3
"""Shared picture cache between the Qwen prefetch worker (pipeline/qwen_prefetch.py) and the qwenmodal provider (pipeline/qwen_modal.py).

Used only by the Shorts Batch workflow, which sets QWEN_CACHE_DIR. Without it nothing here does anything and the provider works as before.

A picture is keyed by what decides it (prompt text, negative prompt, size, steps, guidance, LoRA), not by the seed. Files in QWEN_CACHE_DIR per key:
  <key>.plan   the worker will make this picture (written for every scene of every known reel as soon as the worker reads the package)
  <key>.png    the finished picture (written atomically)
  <key>.fail   the worker could not make it: the renderer makes it itself (Qwen live, then the fallback providers)
  <key>.live   the renderer did not find it and makes it itself: the worker skips it
  heartbeat    touched every 10 seconds while the worker runs
The provider waits for a planned picture while the worker is alive, so a picture is never made twice.
"""
import hashlib
import json
import os
import time

KEY_FIELDS = ('prompt', 'negative_prompt', 'size', 'num_inference_steps', 'guidance_scale', 'lora_enabled', 'lora_repo_id', 'lora_strength')


def cache_dir():
    d = (os.environ.get('QWEN_CACHE_DIR') or '').strip()
    return d if d and os.path.isdir(d) else ''


def key(body):
    k = {f: body.get(f) for f in KEY_FIELDS}
    return hashlib.sha1(json.dumps(k, sort_keys=True, ensure_ascii=False).encode('utf-8')).hexdigest()[:24]


def path(d, k, ext):
    return os.path.join(d, k + ext)


def touch(p):
    try:
        with open(p, 'w', encoding='utf-8') as fh:
            fh.write(str(time.time()))
    except OSError:
        pass


def worker_alive(d, stale=90):
    try:
        return time.time() - os.path.getmtime(os.path.join(d, 'heartbeat')) < stale
    except OSError:
        return False


def lookup(body, log=print):
    """The prefetched picture for this request (PIL RGB), waiting for it while the worker is making it; None = make it here."""
    d = cache_dir()
    if not d:
        return None
    from PIL import Image
    k = key(body)
    t0 = time.time()
    try:
        wait_max = float(os.environ.get('QWEN_CACHE_WAIT') or 2400)
    except ValueError:
        wait_max = 2400.0
    said = False
    while True:
        png = path(d, k, '.png')
        if os.path.exists(png):
            try:
                im = Image.open(png)
                im.load()
                log('prefetched picture used (key %s, waited %.0f s)' % (k, time.time() - t0))
                return im.convert('RGB')
            except Exception as e:  # noqa
                log('prefetched picture unreadable (%s), making it here' % str(e)[:100])
                break
        if os.path.exists(path(d, k, '.fail')):
            log('the prefetch worker could not make this picture, making it here')
            break
        if not os.path.exists(path(d, k, '.plan')):
            log('picture not in the prefetch plan (key %s), making it here' % k)
            break
        if not worker_alive(d):
            log('the prefetch worker stopped, making the picture here')
            break
        if time.time() - t0 > wait_max:
            log('waited %.0f s for the prefetch worker, making the picture here' % wait_max)
            break
        if not said:
            log('waiting for the prefetch worker to finish this picture (key %s)' % k)
            said = True
        time.sleep(2)
    touch(path(d, k, '.live'))
    return None
