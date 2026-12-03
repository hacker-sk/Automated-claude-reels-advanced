#!/usr/bin/env python3
"""Host a finished video on Google Drive (rclone, repository secret RCLONE_CONF, remote name "gdrive") and return a public link.

Used by:
  pipeline/run_shorts.py  host_video(): the Shorts video gets a public direct-download link that Buffer can fetch. Drive is tried FIRST;
                          the link of the old temporary host (uguu) is only a fallback.
  long_landscape.yml      keeps a copy of the long video on Drive:  python pipeline/drive_host.py --video output/video.mp4 --name x.mp4 --folder FlowBatch/long-videos

Needs only the standard library plus the rclone program on PATH (or RCLONE_BIN, or ~/bin/rclone). Everything is best effort: any problem
returns '' (an empty link) and logs why, it never raises, so a Drive problem cannot fail a video that was made.

Environment: RCLONE_CONF (the rclone config text), DRIVE_FOLDER (Drive folder, default FlowBatch), DRIVE_VIDEO_FOLDER (default <DRIVE_FOLDER>/videos).
The link is made with "rclone link" (anyone with the link can view) and turned into https://drive.google.com/uc?export=download&id=<id>.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

# The upload is tried once and, when it fails, retried 3 more times with a growing wait (Drive rate limits clear after a short pause).
RETRY_WAITS = (20, 45, 90)


def log(*a):
    print('[drive_host]', *a, flush=True)


def run_retry(label, cmd, timeout, check=None):
    """Run an rclone command; on failure (or when check() returns a problem text) wait and try again, up to len(RETRY_WAITS) more times.
    Returns the last CompletedProcess (returncode forced to 1 when check() still reported a problem)."""
    res = None
    problem = ''
    for attempt in range(len(RETRY_WAITS) + 1):
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        problem = ''
        if res.returncode != 0:
            problem = (res.stderr or res.stdout)[-300:].replace('\n', ' ')
        elif check:
            problem = check(res)
        if not problem:
            if attempt:
                log(label + ' worked on try ' + str(attempt + 1))
            return res
        if attempt < len(RETRY_WAITS):
            log(label + ' failed (try ' + str(attempt + 1) + '/' + str(len(RETRY_WAITS) + 1) + '): ' + problem
                + ' -- waiting ' + str(RETRY_WAITS[attempt]) + 's before trying again')
            time.sleep(RETRY_WAITS[attempt])
        else:
            log(label + ' failed (last try ' + str(attempt + 1) + '): ' + problem)
    if res.returncode == 0:
        res.returncode = 1
        res.stderr = problem
    return res


def rclone_bin():
    for c in (os.environ.get('RCLONE_BIN', '').strip(), shutil.which('rclone') or '', os.path.expanduser('~/bin/rclone')):
        if c and os.path.isfile(c):
            return c
    return ''


def default_folder():
    return (os.environ.get('DRIVE_VIDEO_FOLDER') or ((os.environ.get('DRIVE_FOLDER') or 'FlowBatch').strip('/') + '/videos')).strip('/')


def host(video_path, name=None, folder=None, keep_days=0):
    """Upload video_path to Drive and return a public direct-download link, or '' when anything fails."""
    conf = os.environ.get('RCLONE_CONF', '').strip()
    if not conf:
        log('RCLONE_CONF is not set, the video is not put on Google Drive')
        return ''
    rc = rclone_bin()
    if not rc:
        log('rclone is not installed on this machine, the video is not put on Google Drive')
        return ''
    if not os.path.isfile(video_path):
        log('video file not found: ' + video_path)
        return ''
    folder = (folder or default_folder()).strip('/')
    name = name or os.path.basename(video_path)
    dest = 'gdrive:' + folder + '/' + name
    fd, conf_path = tempfile.mkstemp(suffix='.conf')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as fh:
            fh.write(conf)
        try:
            os.chmod(conf_path, 0o600)
        except Exception:  # noqa
            pass
        base = ['--config', conf_path]
        size = os.path.getsize(video_path)
        log('uploading ' + video_path + ' (' + str(size) + ' bytes) to ' + dest)

        # the Drive folder must exist (mkdir is harmless when it already does)
        run_retry('Drive folder check', [rc, 'mkdir', 'gdrive:' + folder] + base, 120)

        def uploaded_ok(_res):
            # a try only counts when the file is really in the folder with the same size
            ls = subprocess.run([rc, 'lsjson', 'gdrive:' + folder, '--files-only'] + base, capture_output=True, text=True, timeout=180)
            try:
                for item in json.loads(ls.stdout or '[]'):
                    if item.get('Name') == name:
                        return '' if int(item.get('Size', -1)) == size else 'uploaded file has a different size'
            except Exception:  # noqa
                pass
            return 'uploaded file not found in ' + folder

        up = run_retry('Drive upload', [rc, 'copyto', video_path, dest] + base + ['--retries', '3', '--low-level-retries', '5'], 1200,
                       check=uploaded_ok)
        if up.returncode != 0:
            log('Drive upload gave up: ' + (up.stderr or up.stdout or '')[-300:].replace('\n', ' '))
            return ''
        lk = run_retry('Drive link', [rc, 'link', dest] + base, 180)
        link = (lk.stdout or '').strip().splitlines()[-1] if (lk.stdout or '').strip() else ''
        m = re.search(r'(?:[?&]id=|/d/)([A-Za-z0-9_-]{15,})', link)
        if lk.returncode != 0 or not m:
            log('the video is on Drive (' + dest + ') but no public link could be made: ' + (lk.stderr or link)[-300:].replace('\n', ' '))
            return ''
        url = 'https://drive.google.com/uc?export=download&id=' + m.group(1)
        log('video on Google Drive: ' + dest + ' -> ' + url)
        if keep_days and keep_days > 0:
            # best effort: old videos of this folder are removed for good so Drive does not fill up
            subprocess.run([rc, 'delete', 'gdrive:' + folder, '--min-age', str(int(keep_days)) + 'd', '--drive-use-trash=false'] + base,
                           capture_output=True, text=True, timeout=300)
        return url
    except Exception as e:  # noqa
        log('Drive hosting failed: ' + str(e)[:200])
        return ''
    finally:
        try:
            os.remove(conf_path)
        except Exception:  # noqa
            pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--video', required=True)
    ap.add_argument('--name', default='')
    ap.add_argument('--folder', default='')
    ap.add_argument('--keep-days', type=int, default=0)
    a = ap.parse_args()
    url = host(a.video, a.name or None, a.folder or None, a.keep_days)
    if url:
        summary = os.environ.get('GITHUB_STEP_SUMMARY')
        if summary:
            with open(summary, 'a', encoding='utf-8') as fh:
                fh.write('- Google Drive copy: ' + url + '\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())
