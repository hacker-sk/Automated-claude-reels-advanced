"""Story-fit background music for the Hindi videos.

Every song has metadata in music_hindi/music_library.json (fit score 0..10 for 17 story tags, energy, voice-over friendliness, how
recognisable it is, intro length to skip). Before a video gets its song, ALL songs are ranked against the story and the best one is used.
A song is never tied to one genre: a sad song can win a society-truth story, a spiritual song a quote, and so on.

The story the ranker sees:
  * the package key "bgm_profile": {"tags": ["emotional_story", "society_truth"], "energy": 2}   (written by Claude with every package; tags
    first = most important; energy 1 calm .. 5 strong). Tags: sad, emotional_story, reflective, thought_provoking, society_truth, love_story,
    sweet_romance, friendship, separation, spiritual, motivational, hope, wisdom, fact, nostalgia, self_love, intense.
    More optional keys inside bgm_profile: "tempo": "slow" | "medium" | "fast" (or a BPM number), "vocals": "light" (the narration is dense, prefer songs
    that leave room for the voice), "lyric_themes": ["maa", "sacrifice"] (extra words matched against each song's motifs), "avoid": ["bekhayali"].
  * the package key "bgm_song": "kun-faya-kun" forces one song (file stem or title); leave it out to let the ranking decide.
  * the words of the title, hook, description, hashtags and every scene narration (tags are also inferred from them, so scheduled runs
    that have no bgm_profile are ranked too), and the old "mood" word (emotional / motivational / neutral).

Song side: music_library.json (tags, written by hand), music_analysis.json (measured by pipeline/analyze_music.py after every Drive sync: real length,
tempo, energy, bar-aligned start) and music_library_auto.json (rough entries for newly uploaded songs that are not in the library yet).
Measured energy and voice room are blended with the hand tags; the measured length, tempo and start replace the estimates.

Score = 52% story fit + 12% energy match + 12% voice-over friendliness + 10% recognisability + 8% motif words found in the narration
+ 6% tempo match (only when the package asks for a tempo),
times a small confidence factor (songs tagged from a title or a genre name only count a little less), minus a penalty when the song is too
short to cover the reel after its intro is skipped. The ranking table is printed in the log.

Songs longer than 90 seconds start at the song's "start" second (10 to 20 s in) so the instrumental intro does not fill the reel;
short songs (older 1 minute cuts) start at 0. The real length is measured with ffprobe and the start is pulled back if the song would run out.

If the library file is missing or anything fails, the old behaviour applies (random song named <mood>_NN or neutral_NN), so a video never loses its music.

run_hindi.py installs this picker into render_hindi.py. render_hindi.py itself is unchanged.
The same install also swaps in a quieter music mix (mix_audio below). Songs are mastered at very different loudness, so the song is first
levelled to a fixed loudness (MUSIC_LUFS, default -27 LUFS, the voice is levelled to -15 LUFS), then it ducks further under the voice.
Make the song louder or quieter with the MUSIC_LUFS environment variable (for example -24 louder, -30 quieter).
"""
import json
import os
import random
import re
import subprocess

MOODS = ('motivational', 'emotional', 'neutral')
AUDIO_EXT = ('.mp3', '.wav', '.m4a', '.ogg')
DEFAULT_MUSIC_LUFS = -27.0
LONG_SONG_SEC = 90          # songs up to this length start at 0, longer ones skip their intro
MIN_START, MAX_START = 10, 20
BASE_FIT = 2.0              # fit of a tag the song does not list

TAGS = ('sad', 'emotional_story', 'reflective', 'thought_provoking', 'society_truth', 'love_story', 'sweet_romance', 'friendship',
        'separation', 'spiritual', 'motivational', 'hope', 'wisdom', 'fact', 'nostalgia', 'self_love', 'intense')

# the payload may still carry an older mood word; map each one to one of the three moods
ALIASES = {
    'motivational': 'motivational', 'motivation': 'motivational', 'inspiring': 'motivational',
    'inspirational': 'motivational', 'upbeat': 'motivational', 'dramatic': 'motivational',
    'energetic': 'motivational', 'hopeful': 'motivational',
    'emotional': 'emotional', 'sad': 'emotional', 'touching': 'emotional', 'nostalgic': 'emotional',
    'neutral': 'neutral', 'calm': 'neutral', 'mysterious': 'neutral', 'curious': 'neutral',
}

# what the old mood word means in tags (weak signal) and in energy
MOOD_TAGS = {
    'emotional': ('sad', 'emotional_story', 'reflective', 'nostalgia'),
    'motivational': ('motivational', 'hope', 'wisdom'),
    'neutral': ('reflective', 'thought_provoking', 'fact', 'wisdom'),
}
MOOD_ENERGY = {'emotional': 2, 'motivational': 4, 'neutral': 3}

# words in the story text that suggest a tag (Devanagari and Roman, matched as substrings of the lower-cased text)
TAG_WORDS = {
    'sad': 'दर्द आंसू आँसू रोया रोना टूट उदास ग़म दुख दुःख तन्हा अकेला मौत तकलीफ़ तकलीफ dard aansu rona udaas dukh',
    'emotional_story': 'माँ मां बाप पिता बेटा बेटी परिवार कुर्बानी क़ुर्बानी त्याग रिश्ता रिश्ते maa baap tyag',
    'reflective': 'ज़िंदगी जिंदगी वक़्त वक्त सफ़र सफर एहसास zindagi waqt safar',
    'thought_provoking': 'क्यों सोचो सोचिए सोचिये सवाल हक़ीक़त haqeeqat kyun',
    'society_truth': 'समाज लोग दुनिया दिखावा पैसा अमीर गरीब ग़रीब मतलब स्वार्थ रिश्तेदार ज़माना जमाना duniya paisa',
    'love_story': 'प्यार मोहब्बत मुहब्बत इश्क़ इश्क प्रेम महबूब चाहत pyar ishq mohabbat prem',
    'sweet_romance': 'मुस्कान शरारत नटखट मीठा मुलाक़ात मुलाकात',
    'friendship': 'दोस्त दोस्ती यार साथी मित्र dost dosti yaar',
    'separation': 'बिछड़ जुदा जुदाई इंतज़ार इंतजार दूरी अलविदा intezaar judaai bichhad',
    'spiritual': 'भगवान ईश्वर रब खुदा ख़ुदा दुआ पूजा भक्ति कृष्ण राधा शिव किस्मत कर्म karm bhagwan dua',
    'motivational': 'हिम्मत मेहनत सपना सपने मंज़िल मंजिल जीत कोशिश संघर्ष हौसला himmat mehnat sapna',
    'hope': 'उम्मीद आशा उजाला ummeed asha',
    'wisdom': 'सीख सबक सुविचार अनमोल सलाह ज्ञान सच्चाई',
    'fact': 'जानते वैज्ञानिक रिसर्च रहस्य फैक्ट',
    'nostalgia': 'बचपन पुराने पुरानी यादें गाँव bachpan',
    'self_love': 'शुक्रिया शुक्र khud shukriya',
    'intense': 'पागल जुनून तूफ़ान तूफान गुस्सा बर्बाद तड़प बदला',
}

CONF_FACTOR = {'high': 1.0, 'medium': 0.98, 'low': 0.94}   # tags guessed from a title or a genre name count a little less than a well known song

_last = {'start': 0.0, 'name': ''}


def normalize_mood(mood):
    """One of motivational, emotional, neutral. Anything unknown or empty counts as neutral."""
    key = str(mood or '').strip().lower().replace('-', '_').replace(' ', '_')
    return ALIASES.get(key, 'neutral')


def pool_for(files, mood):
    """Old picker: the songs a video of this mood may use: its own mood plus neutral (neutral videos: neutral only)."""
    prefixes = ('neutral_',) if mood == 'neutral' else (mood + '_', 'neutral_')
    pool = [n for n in files if n.lower().startswith(prefixes)]
    if pool:
        return pool
    named = [n for n in files if n.lower().startswith(tuple(m + '_' for m in MOODS))]
    return named or files


def music_lufs():
    try:
        v = float(os.environ.get('MUSIC_LUFS', '').strip() or DEFAULT_MUSIC_LUFS)
    except ValueError:
        v = DEFAULT_MUSIC_LUFS
    return min(-14.0, max(-45.0, v))


# ------------------------------------------------------------------ story

def _json_env(name):
    try:
        v = json.loads(os.environ.get(name) or '{}')
    except ValueError:
        return {}
    return v if isinstance(v, dict) else {}


def _job_file():
    """The job file build_job() wrote (title, mood, hook, scenes with narration): work/job.json."""
    for base in (os.environ.get('WORK_DIR') or 'work', 'work'):
        p = os.path.join(base, 'job.json')
        try:
            with open(p, encoding='utf-8') as fh:
                v = json.load(fh)
            if isinstance(v, dict):
                return v
        except Exception:  # noqa
            continue
    return {}


def _text_of(v):
    if isinstance(v, str):
        return v
    if isinstance(v, dict):
        return ' '.join(_text_of(x) for x in v.values())
    if isinstance(v, (list, tuple)):
        return ' '.join(_text_of(x) for x in v)
    return ''


def story_context(mood):
    """Everything the ranker knows about the story: text, explicit tags, energy, tempo, forced song, old mood."""
    payload, job, pkg = _json_env('PAYLOAD'), _job_file(), _json_env('PACKAGE')
    text = []
    for src in (pkg, job, payload):
        for key in ('title', 'hook', 'description', 'hashtags', 'tags'):
            text.append(_text_of(src.get(key)))
    scenes = pkg.get('scenes') or job.get('scenes') or []
    if isinstance(scenes, list):
        for s in scenes:
            if isinstance(s, dict):
                text.append(str(s.get('narration') or s.get('text') or ''))
    prof = pkg.get('bgm_profile') or job.get('bgm_profile') or payload.get('bgm_profile') or {}
    if not isinstance(prof, dict):
        prof = {}
    tags = [str(t).strip().lower() for t in (prof.get('tags') or []) if str(t).strip().lower() in TAGS]
    try:
        energy = float(prof.get('energy')) if prof.get('energy') is not None else None
    except (TypeError, ValueError):
        energy = None
    tempo = prof.get('tempo')
    avoid = [str(x).strip().lower() for x in (prof.get('avoid') or []) if str(x).strip()]
    themes = _text_of(prof.get('lyric_themes') or [])
    forced = str(pkg.get('bgm_song') or job.get('bgm_song') or payload.get('bgm_song') or prof.get('song') or '').strip().lower()
    return {'text': (' '.join(text) + ' ' + themes).lower(), 'tags': tags, 'energy': energy, 'forced': forced, 'mood': normalize_mood(mood),
            'tempo': tempo, 'light_vocals': str(prof.get('vocals') or '').lower() == 'light', 'avoid': avoid}


def story_vector(ctx):
    """tag -> weight 0..1: explicit tags first (1.0, 0.85, 0.7 ...), tags inferred from the words, and the weak old-mood tags."""
    vec = {}
    for i, t in enumerate(ctx['tags']):
        vec[t] = max(vec.get(t, 0), max(0.4, 1.0 - 0.15 * i))
    text = ctx['text']
    for t, words in TAG_WORDS.items():
        hits = sum(1 for w in set(words.lower().split()) if w in text)
        if hits:
            vec[t] = max(vec.get(t, 0), min(0.6 if ctx['tags'] else 0.9, 0.3 + 0.15 * hits))
    for t in MOOD_TAGS[ctx['mood']]:
        vec[t] = max(vec.get(t, 0), 0.2)
    return vec


def story_energy(ctx, vec):
    if ctx['energy'] is not None:
        return min(5.0, max(1.0, ctx['energy']))
    e = MOOD_ENERGY[ctx['mood']]
    if vec.get('motivational', 0) >= 0.6 or vec.get('intense', 0) >= 0.6:
        e = max(e, 4)
    if vec.get('sad', 0) >= 0.6 or vec.get('separation', 0) >= 0.6:
        e = min(e, 2)
    return float(e)


def estimate_seconds(ctx):
    """Reel length guess from the narration words (about 2.8 words per second) when a duration is not known yet."""
    words = len(re.findall(r'\S+', ctx['text']))
    return 55.0 if words < 60 else min(110.0, max(25.0, words / 3.4 + 3))


# ------------------------------------------------------------------ ranking

def _read_json(path):
    try:
        with open(path, encoding='utf-8') as fh:
            v = json.load(fh)
        return v if isinstance(v, dict) else {}
    except Exception:  # noqa
        return {}


def load_library(folder):
    """Library entries whose file is really in the folder, joined with the measured analysis (music_analysis.json, made by
    pipeline/analyze_music.py) and the rough entries of songs that have no library entry yet (music_library_auto.json)."""
    songs = list(_read_json(os.path.join(folder, 'music_library.json')).get('songs') or [])
    if not songs:
        return []
    listed = {str(s.get('file', '')).lower() for s in songs}
    songs += [s for s in (_read_json(os.path.join(folder, 'music_library_auto.json')).get('songs') or []) if str(s.get('file', '')).lower() not in listed]
    meas = _read_json(os.path.join(folder, 'music_analysis.json')).get('songs') or {}
    have = {n.lower(): n for n in os.listdir(folder)}
    out = []
    for s in songs:
        real = have.get(str(s.get('file', '')).lower())
        if not real:
            continue
        s = dict(s, file=real)
        m = meas.get(real)
        if m:
            s['sec'] = m.get('sec') or s.get('sec')          # the real length replaces the size-based estimate
            s['bpm'] = m.get('bpm')
            if not s.get('needs_review'):                      # my tags are guesses: blend them with what was measured
                if m.get('energy_auto'):
                    s['energy'] = round((float(s.get('energy') or 3) + m['energy_auto']) / 2.0)
                if m.get('voice_auto') is not None:
                    s['voice'] = round((float(s.get('voice') or 5) + m['voice_auto']) / 2.0, 1)
            if m.get('start') and float(m.get('sec') or 0) > LONG_SONG_SEC:
                s['start'] = m['start']                        # a bar-aligned second between 10 and 20
        out.append(s)
    return out


def start_for(song):
    """Seconds to skip: nothing for songs up to LONG_SONG_SEC, else the song's own start kept inside 10..20 s."""
    if float(song.get('sec') or 0) <= LONG_SONG_SEC:
        return 0.0
    return float(min(MAX_START, max(MIN_START, float(song.get('start') or 15))))


TEMPO_TARGET = {'slow': 70.0, 'medium': 95.0, 'fast': 125.0}


def tempo_score(song, want):
    """0..10 closeness of the measured feel-BPM to the wanted tempo; 6 (neutral) when none is wanted or the song was not measured."""
    bpm = song.get('bpm')
    if want in (None, '') or not bpm:
        return 6.0
    try:
        target = TEMPO_TARGET.get(str(want).strip().lower()) or float(want)
    except (TypeError, ValueError):
        return 6.0
    return max(0.0, 10.0 - abs(float(bpm) - target) / 6.0)


def score_song(song, vec, energy, est_total, text, ctx=None):
    ctx = ctx or {}
    fit = song.get('fit') or {}
    wsum = sum(vec.values()) or 1.0
    fit_score = sum(w * float(fit.get(t, BASE_FIT)) for t, w in vec.items()) / wsum
    energy_score = 10.0 - 2.5 * abs(float(song.get('energy') or 3) - energy)
    voice = float(song.get('voice') or 5)
    viral = float(song.get('viral') or 5)
    motifs = [m.lower() for m in (song.get('motifs') or [])]
    kw = min(10.0, 3.5 * sum(1 for m in motifs if m and m in text))
    tempo = tempo_score(song, ctx.get('tempo'))
    w_fit, w_voice = (0.44, 0.20) if ctx.get('light_vocals') else (0.52, 0.12)
    total = w_fit * fit_score + 0.12 * energy_score + w_voice * voice + 0.10 * viral + 0.08 * kw + 0.06 * tempo
    room = float(song.get('sec') or 0) - start_for(song)
    short_by = max(0.0, est_total - room)
    penalty = min(2.0, 0.05 * short_by)
    total = total * CONF_FACTOR.get(str(song.get('conf') or 'low'), 0.94)
    return total - penalty, {'fit': round(fit_score, 2), 'energy': round(energy_score, 1), 'voice': voice, 'viral': viral, 'motif': round(kw, 1),
                             'tempo': round(tempo, 1), 'bpm': song.get('bpm'), 'short_by': round(short_by), 'penalty': round(penalty, 2)}


def rank(songs, ctx):
    vec = story_vector(ctx)
    energy = story_energy(ctx, vec)
    est = estimate_seconds(ctx)
    rows = []
    for s in songs:
        if os.path.splitext(s['file'])[0].lower() in ctx.get('avoid', []):
            continue
        total, parts = score_song(s, vec, energy, est, ctx['text'], ctx)
        rows.append((total, s, parts))
    rows.sort(key=lambda r: (-r[0], -float(r[1].get('viral') or 0), r[1]['file']))
    return rows, vec, energy, est


def pick_forced(songs, forced):
    if not forced:
        return None
    for s in songs:
        stem = os.path.splitext(s['file'])[0].lower()
        if forced in (stem, s['file'].lower(), str(s.get('title', '')).lower()):
            return s
    return None


# ------------------------------------------------------------------ install

def _duration(path):
    try:
        out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path],
                             capture_output=True, text=True, timeout=60).stdout.strip()
        return float(out)
    except Exception:  # noqa
        return 0.0


def install(rh):
    """Replace render_hindi.pick_music with the story-ranking picker and render_hindi.mix_audio with the quieter mix.
    Same inputs and outputs as the originals."""

    def pick_music(mood):
        _last.update(start=0.0, name='')
        folder = os.path.join(rh.HERE, 'music_hindi')
        try:
            files = sorted(n for n in os.listdir(folder) if n.lower().endswith(AUDIO_EXT)) if os.path.isdir(folder) else []
            if not files:
                raise RuntimeError('no music files in the music_hindi folder')
        except Exception as e:  # noqa
            rh.log('No music this time:', str(e)[:150])
            return None, ''
        try:
            songs = load_library(folder)
            if songs:
                ctx = story_context(mood)
                song = pick_forced(songs, ctx['forced'])
                if song:
                    rh.log('music: the package asked for', ctx['forced'], '-> picked', song['file'])
                else:
                    rows, vec, energy, est = rank(songs, ctx)
                    top = ', '.join(t + ' ' + format(w, '.2f') for t, w in sorted(vec.items(), key=lambda kv: -kv[1])[:6])
                    rh.log('music: story tags [' + top + '], energy', energy, ', tempo', ctx.get('tempo') or 'any', ', about', round(est), 's, ranking', len(rows), 'songs')
                    for i, (sc, s, parts) in enumerate(rows[:5], 1):
                        rh.log('  #%d %.2f %s %s' % (i, sc, s['file'], json.dumps(parts)))
                    song = rows[0][1]
                _last.update(start=start_for(song), name=song['file'])
                rh.log('music: picked', song['file'], '- starts at', _last['start'], 's')
                return os.path.join(folder, song['file']), song['file']
        except Exception as e:  # noqa
            rh.log('music ranking failed, using the old mood picker:', str(e)[:150])
        try:
            wanted = normalize_mood(mood)
            pool = pool_for(files, wanted)
            name = random.choice(pool)
            rh.log('music: payload mood', repr(mood), '-> ' + wanted + ', picked', name, 'from', len(pool), 'songs')
            return os.path.join(folder, name), name
        except Exception as e:  # noqa
            rh.log('No music this time:', str(e)[:150])
            return None, ''

    def mix_audio(voice, music, total, out):
        fade_out_start = max(0.0, total - 2.0)
        if music:
            lufs = music_lufs()
            start = _last['start'] if _last.get('name') and os.path.basename(music) == _last['name'] else 0.0
            if start > 0:
                dur = _duration(music)
                if dur and dur - start < total + 1:      # the song would run out: start earlier, never before 0
                    start = max(0.0, dur - total - 1)
            rh.log('mix: voice levelled to -15 LUFS, song levelled to ' + format(lufs, '.0f') + ' LUFS, ducked further under the voice, song starts at ' + format(start, '.1f') + ' s')
            cut = f"atrim=start={start:.2f},asetpts=PTS-STARTPTS," if start > 0 else ''
            fc = (
                f"[0:a]apad=pad_dur=3,atrim=0:{total:.3f},asetpts=N/SR/TB,"
                f"loudnorm=I=-15:TP=-1.5:LRA=7,aresample=44100,asplit=2[v1][v2];"
                f"[1:a]{cut}atrim=0:{total:.3f},asetpts=N/SR/TB,"
                f"loudnorm=I={lufs:.1f}:TP=-6:LRA=7,aresample=44100,"
                f"afade=t=in:st=0:d={1.5 if start > 0 else 1:.1f},afade=t=out:st={fade_out_start:.3f}:d=2[m];"
                f"[m][v1]sidechaincompress=threshold=0.05:ratio=4:attack=10:release=400:makeup=1[duck];"
                f"[v2][duck]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,alimiter=limit=0.95[a]"
            )
            cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", voice, "-stream_loop", "-1", "-i", music,
                   "-filter_complex", fc, "-map", "[a]", "-ar", "44100", "-ac", "2", out]
        else:
            fc = f"[0:a]apad=pad_dur=3,atrim=0:{total:.3f},loudnorm=I=-14:TP=-1.5:LRA=11,alimiter=limit=0.95[a]"
            cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", voice, "-filter_complex", fc,
                   "-map", "[a]", "-ar", "44100", "-ac", "2", out]
        subprocess.run(cmd, check=True)

    rh.pick_music = pick_music
    rh.mix_audio = mix_audio
