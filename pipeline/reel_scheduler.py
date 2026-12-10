#!/usr/bin/env python3
"""Reel Scheduler: posts the next ready reel (reels/ready/*.json, made by the Shorts Batch workflow) to Buffer.

Runs every hour from .github/workflows/reel_scheduler.yml. On each run it posts AT MOST ONE reel, and only when:
  - it is not quiet time in India: no posts from REEL_QUIET_START (default 22, i.e. 10 PM IST) to REEL_QUIET_END (default 7, 7 AM IST);
  - the next posting time in state/reel_schedule.json has come (it is set REEL_GAP_HOURS, default 2, after the previous slot);
  - (or the run was started by hand with "post now", which skips both checks).
The reel goes to Buffer with the normal post time of pipeline/buffer.py: now + 60 seconds. Order: oldest batch first, then 01, 02 ...
After a post the ready file moves to reels/posted/ (with the Buffer post ids). A reel that no channel accepted 3 times in a row moves to
reels/post_failed/ so the queue does not get stuck.
Slots keep their rhythm: when a run is late (GitHub cron is often 5-15 min late) the next slot is still counted from the planned one.
After the quiet hours or a time with no ready reels, the first reel goes out at the first check and the rhythm restarts from there.
"""
import datetime
import glob
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
os.environ.pop('PACKAGE', None)   # buffer.due_at() must use now + 60 s, never a package time

from pipeline import buffer  # noqa: E402

STATE = os.path.join(ROOT, 'state', 'reel_schedule.json')
READY = os.path.join(ROOT, 'reels', 'ready')
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
EARLY_OK = datetime.timedelta(minutes=10)   # a check up to 10 minutes before the slot counts as on time


def num(name, default):
    try:
        return float(os.environ.get(name, '') or default)
    except ValueError:
        return float(default)


def iso(d):
    return d.astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def parse(s):
    try:
        return datetime.datetime.fromisoformat(str(s).replace('Z', '+00:00'))
    except Exception:  # noqa
        return None


def quiet(now, start, end):
    t = now.astimezone(IST)
    h = t.hour + t.minute / 60.0
    return (h >= start or h < end) if start > end else (start <= h < end)


def out(key, value):
    p = os.environ.get('GITHUB_OUTPUT')
    if p:
        with open(p, 'a', encoding='utf-8') as fh:
            fh.write(key + '=' + str(value) + '\n')


def say(line):
    print('[reel_scheduler] ' + line, flush=True)
    p = os.environ.get('GITHUB_STEP_SUMMARY')
    if p:
        with open(p, 'a', encoding='utf-8') as fh:
            fh.write('- ' + line + '\n')


def main():
    gap = datetime.timedelta(hours=num('REEL_GAP_HOURS', 2))
    qs, qe = num('REEL_QUIET_START', 22), num('REEL_QUIET_END', 7)
    force = os.environ.get('POST_NOW', '').lower() == 'true'
    now = datetime.datetime.now(datetime.timezone.utc)
    say('now ' + now.astimezone(IST).strftime('%Y-%m-%d %H:%M IST') + ', gap ' + str(gap) + ', quiet ' + str(qs) + ':00-' + str(qe) + ':00 IST')

    ready = sorted(glob.glob(os.path.join(READY, '*.json')))
    say(str(len(ready)) + ' reel(s) ready')
    if not ready:
        return 0
    if not force and quiet(now, qs, qe):
        say('quiet hours, nothing posted')
        return 0
    state = {}
    if os.path.exists(STATE):
        with open(STATE, encoding='utf-8') as fh:
            state = json.load(fh)
    nxt = parse(state.get('next_due'))
    if not force and nxt and now < nxt - EARLY_OK:
        say('next slot ' + nxt.astimezone(IST).strftime('%H:%M IST') + ', nothing posted yet')
        return 0

    path = ready[0]
    with open(path, encoding='utf-8') as fh:
        item = json.load(fh)
    name = os.path.basename(path)
    result = None
    for url in item.get('video_urls') or []:
        result = buffer.publish(url, item.get('title', ''), item.get('description', ''), item.get('thumbnail_offset_ms', 0))
        if result['post_ids']:
            break
    ids = (result or {}).get('post_ids') or {}
    out('changed', 'true')

    if not ids:
        item['attempts'] = int(item.get('attempts') or 0) + 1
        item['last_errors'] = (result or {}).get('errors') or ['no video link in the ready file']
        dest = path
        if item['attempts'] >= 3:
            os.makedirs(os.path.join(ROOT, 'reels', 'post_failed'), exist_ok=True)
            dest = os.path.join(ROOT, 'reels', 'post_failed', name)
        with open(dest, 'w', encoding='utf-8') as fh:
            json.dump(item, fh, ensure_ascii=False, indent=2)
        if dest != path:
            os.remove(path)
        say('FAILED ' + name + ' (try ' + str(item['attempts']) + '): ' + '; '.join(item['last_errors'])[:400])
        return 1

    item.update({'post_ids': ids, 'posted_at': iso(now), 'errors': result.get('errors'), 'warnings': result.get('warnings')})
    os.makedirs(os.path.join(ROOT, 'reels', 'posted'), exist_ok=True)
    with open(os.path.join(ROOT, 'reels', 'posted', name), 'w', encoding='utf-8') as fh:
        json.dump(item, fh, ensure_ascii=False, indent=2)
    os.remove(path)
    new_next = nxt + gap if (nxt and not force and nxt + gap > now + EARLY_OK) else now + gap
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    with open(STATE, 'w', encoding='utf-8') as fh:
        json.dump({'last_posted': iso(now), 'last_file': name, 'next_due': iso(new_next)}, fh, indent=2)
        fh.write('\n')
    say('posted ' + name + ' to ' + ', '.join(sorted(ids)) + ' (Buffer publishes in about 1 minute); next slot ' +
        new_next.astimezone(IST).strftime('%Y-%m-%d %H:%M IST') + '; ' + str(len(ready) - 1) + ' left')
    out('posted', name)
    return 0


if __name__ == '__main__':
    sys.exit(main())
