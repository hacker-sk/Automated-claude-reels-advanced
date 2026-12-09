"""Measures every song in music_hindi/ and writes music_hindi/music_analysis.json (needs numpy, scipy and ffmpeg).

Measured per song: real length, tempo (raw and "feel" BPM folded into 60..135), energy (1..5, ranked inside the library), loudness,
brightness, how steady the loudness is, how much of the sound sits in the voice band (300 to 3400 Hz), when the intro ends,
and a bar-aligned start second between 10 and 20 s for songs longer than 90 s (a beat that begins a bar, so the song does not start mid-phrase).

A song that is in the folder but has no entry in music_library.json gets a rough entry in music_library_auto.json (tags guessed from its
energy and tempo, needs_review true) so a new upload is usable at once. Entries in music_library.json always win.
Songs already analysed (same file size) are not analysed again. Run: python3 pipeline/analyze_music.py [folder]
The script exits with an error (red step in Actions) when songs exist but none could be measured.
"""
import json
import os
import subprocess
import sys
import traceback

import numpy as np
from scipy import signal

SR = 22050
HOP = 512
AUDIO_EXT = ('.mp3', '.wav', '.m4a', '.ogg')
LONG_SONG_SEC = 90


def decode(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def fold_bpm(b):
    while b >= 135:
        b /= 2.0
    while b < 60:
        b *= 2.0
    return b


def measure(y):
    dur = len(y) / SR
    _, _, Z = signal.stft(y, fs=SR, nperseg=2048, noverlap=2048 - HOP, boundary=None, padded=False)
    mag = np.abs(Z).astype(np.float32) + 1e-9
    del Z
    freqs = np.linspace(0, SR / 2, mag.shape[0])
    fps = SR / HOP
    rms = np.sqrt((mag ** 2).mean(axis=0))
    db = 20 * np.log10(rms + 1e-9)
    # onset strength and tempo from its autocorrelation
    flux = np.maximum(0, np.diff(np.log1p(10 * mag), axis=1)).sum(axis=0)
    flux = np.concatenate([[0.0], flux])
    f0 = flux - flux.mean()
    ac = np.correlate(f0, f0, mode='full')[len(f0) - 1:]
    lags = np.arange(int(fps * 60 / 180), int(fps * 60 / 60) + 1)
    bpms = 60.0 * fps / lags
    prior = np.exp(-0.5 * (np.log2(bpms / 100.0) / 0.7) ** 2)
    ac_scores = ac[lags] * prior
    best = int(np.argmax(ac_scores))
    period = float(lags[best])
    raw_bpm = float(bpms[best])
    # beat phase: the offset whose beats carry the most onset strength
    offs = np.arange(int(period))
    sums = [flux[o::int(round(period))].sum() for o in offs]
    off = int(offs[int(np.argmax(sums))])
    beats = np.arange(off, len(flux), period) / fps
    bars = beats[::4]
    # intro end: first second where the 1-second loudness reaches (typical loudness - 3 dB) and stays there for 3 s
    win = max(1, int(fps))
    n = len(db) // win
    per_s = db[:n * win].reshape(n, win).mean(axis=1) if n else db
    typical = float(np.median(per_s[n // 4:max(n // 4 + 1, 3 * n // 4)])) if n >= 4 else float(np.median(per_s))
    thresh = typical - 3.0
    intro_end = float(min(40.0, dur))
    for i in range(0, max(0, len(per_s) - 3)):
        if all(per_s[i:i + 3] >= thresh):
            intro_end = float(i)
            break
    # start second: a bar start inside 10..20 s, nearest to the intro end
    start = 0.0
    if dur > LONG_SONG_SEC:
        goal = min(20.0, max(10.0, intro_end))
        cand = bars[(bars >= 10.0) & (bars <= 20.0)]
        start = float(cand[np.argmin(np.abs(cand - goal))]) if len(cand) else goal
    mid = (freqs >= 300) & (freqs <= 3400)
    mid_ratio = float((mag[mid] ** 2).sum() / (mag ** 2).sum())
    centroid = float(((freqs[:, None] * mag).sum(axis=0) / mag.sum(axis=0)).mean())
    smooth = np.convolve(db, np.ones(win) / win, mode='same')
    return {'sec': round(dur, 1), 'bpm_raw': round(raw_bpm, 1), 'bpm': round(fold_bpm(raw_bpm), 1), 'loud_db': round(float(db.mean()), 1),
            'flux': round(float(flux.mean()), 2), 'bright_hz': round(centroid), 'dyn_db': round(float(smooth.std()), 2),
            'mid_ratio': round(mid_ratio, 3), 'intro_end': round(intro_end, 1), 'start': round(start, 1)}


def pct_rank(values):
    order = np.argsort(np.argsort(values))
    return order / max(1, len(values) - 1)


def auto_entry(name, a):
    e, bpm = a['energy_auto'], a['bpm']
    if e <= 2 and bpm < 95:
        fit = {'sad': 6, 'emotional_story': 6, 'reflective': 6, 'nostalgia': 5, 'separation': 5, 'love_story': 5}
    elif e >= 4:
        fit = {'motivational': 7, 'hope': 7, 'self_love': 6, 'intense': 5, 'wisdom': 4}
    else:
        fit = {'love_story': 6, 'hope': 6, 'reflective': 6, 'wisdom': 5, 'friendship': 5, 'emotional_story': 5}
    title = os.path.splitext(name)[0].replace('_', ' ').replace('-', ' ')
    return {'file': name, 'title': title, 'sec': a['sec'], 'start': a['start'], 'energy': e, 'voice': round(a['voice_auto']), 'viral': 5,
            'conf': 'low', 'needs_review': True, 'fit': fit}


def main(folder):
    print('numpy', np.__version__, 'folder', os.path.abspath(folder))
    path = os.path.join(folder, 'music_analysis.json')
    try:
        with open(path, encoding='utf-8') as fh:
            store = json.load(fh).get('songs', {})
    except Exception:  # noqa
        store = {}
    files = sorted(n for n in os.listdir(folder) if n.lower().endswith(AUDIO_EXT))
    print('audio files found:', len(files))
    failed = 0
    for n in files:
        size = os.path.getsize(os.path.join(folder, n))
        if store.get(n, {}).get('size') == size:
            continue
        try:
            m = measure(decode(os.path.join(folder, n)))
        except Exception as e:  # noqa
            failed += 1
            print('could not analyse', n, '->', repr(e)[:300])
            traceback.print_exc()
            continue
        m['size'] = size
        store[n] = m
        print('analysed', n, m, flush=True)
    store = {n: store[n] for n in files if n in store}
    names = list(store)
    if names:
        er = pct_rank([store[n]['flux'] / 10.0 + store[n]['loud_db'] / 6.0 + store[n]['bright_hz'] / 1500.0 for n in names])
        mr = pct_rank([store[n]['mid_ratio'] for n in names])
        dr = pct_rank([store[n]['dyn_db'] for n in names])
        for i, n in enumerate(names):
            store[n]['energy_auto'] = int(round(1 + 4 * er[i]))
            store[n]['voice_auto'] = round(max(0.0, min(10.0, 10 - 4 * mr[i] - 3 * dr[i] - 2 * er[i])), 1)
    with open(path, 'w', encoding='utf-8') as fh:
        json.dump({'about': 'Measured by pipeline/analyze_music.py. Do not edit by hand.', 'songs': store}, fh, ensure_ascii=False, indent=1)
    try:
        with open(os.path.join(folder, 'music_library.json'), encoding='utf-8') as fh:
            known = {str(s.get('file', '')).lower() for s in json.load(fh).get('songs', [])}
    except Exception:  # noqa
        known = set()
    auto = [auto_entry(n, store[n]) for n in names if n.lower() not in known]
    apath = os.path.join(folder, 'music_library_auto.json')
    if auto or os.path.exists(apath):
        with open(apath, 'w', encoding='utf-8') as fh:
            json.dump({'about': 'Rough entries for songs that are not in music_library.json yet (made from the measured sound only). Add a real entry to music_library.json and this one is ignored.', 'songs': auto}, fh, ensure_ascii=False, indent=1)
    print('analysed songs:', len(store), '| failed:', failed, '| rough new entries:', len(auto))
    if files and not store:
        sys.exit('no song could be measured, see the errors above')


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'music_hindi')
