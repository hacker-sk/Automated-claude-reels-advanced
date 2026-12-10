#!/usr/bin/env python3
"""Make ONE reel of a batch without posting it (used by .github/workflows/shorts_batch.yml through pipeline/run_batch.sh).

It runs the normal Shorts pipeline (pipeline/run_shorts.py main(): voice, timing, pictures, render, Google Drive) with two changes:
  - the video is put on Drive under its own name (<name>.mp4), so the reels of one run never overwrite each other;
  - nothing is sent to Buffer. The Drive link, title, description and thumbnail offset are written to a "ready" file instead
    (reels/ready/<name>.json). The Reel Scheduler workflow (.github/workflows/reel_scheduler.yml) posts the ready files later,
    one at a time, every REEL_GAP_HOURS hours outside the quiet hours.
Only a Google Drive link is kept: the renderer's temporary upload hosts expire within hours, so they are useless for a post made later.

Usage: PACKAGE='<package json>' python pipeline/run_batch.py <name> <ready-file> <package-file>
Exit code 0 = ready file written, 1 = the reel failed (the log says why).
"""
import datetime
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from pipeline import drive_host, run_shorts  # noqa: E402


def main():
    if len(sys.argv) < 4:
        print('usage: run_batch.py <name> <ready-file> <package-file>')
        return 2
    name, ready_path, pkg_file = sys.argv[1], sys.argv[2], sys.argv[3]
    captured = {}

    def host_video(video):
        try:
            return drive_host.host(video, name=name + '.mp4', keep_days=30)
        except Exception as e:  # noqa
            run_shorts.log('Google Drive hosting failed: ' + str(e)[:200])
            return ''

    def hold_for_scheduler(urls, title, description, thumb_offset=0):
        drive = [u for u in urls if 'drive.google.com' in str(u)]
        if not drive:
            return {'post_ids': {}, 'errors': ['no Google Drive link (only temporary hosts, which expire before the post time)'],
                    'warnings': []}
        captured.update({'video_urls': drive, 'title': title, 'description': description,
                         'thumbnail_offset_ms': int(thumb_offset or 0)})
        return {'post_ids': {'held for the Reel Scheduler': 'ready'}, 'errors': [], 'warnings': []}

    run_shorts.host_video = host_video
    run_shorts.publish_to_buffer = hold_for_scheduler
    rc = run_shorts.main()
    if rc != 0 or not captured:
        return 1
    captured.update({'name': name, 'package_file': os.path.basename(pkg_file), 'attempts': 0,
                     'made_at': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
                     'run_id': os.environ.get('GITHUB_RUN_ID', '')})
    os.makedirs(os.path.dirname(ready_path) or '.', exist_ok=True)
    with open(ready_path, 'w', encoding='utf-8') as fh:
        json.dump(captured, fh, ensure_ascii=False, indent=2)
    print('[run_batch] ready for the scheduler: ' + ready_path)
    return 0


if __name__ == '__main__':
    sys.exit(main())
