"""Story-fit background music for the Hindi videos.

Every song has metadata in music_hindi/music_library.json (fit score 0..10 for 17 story tags, energy, voice-over friendliness, how
recognisable it is, intro length to skip) and, for songs that have been researched, a plain-text description in
music_hindi/music_feelings.json (what the song is about, a short paraphrase of its lyrics, how it feels, which stories it suits).
Before a video gets its song, ALL songs are ranked against the story and the best one is used. A song is never tied to one genre:
a sad song can win a society-truth story, a spiritual song a quote, and so on.

The story the ranker sees:
  * the package key "bgm_profile": {"tags": ["emotional_story", "separation"], "energy": 2, "feeling": "a man grieving the lover he lost,
    quiet regret, still missing her"}   (written by Claude with every package).
      - feeling: plain English, one or two sentences: who the story is about, what is lost or found, how it should feel under the voice.
        This is the MAIN matching input: it is compared with each song's description (meaning of the song, not its tempo).
      - tags: first = most important; energy 1 calm .. 5 strong. Tags: sad, emotional_story, reflective, thought_provoking, society_truth,
        love_story, sweet_romance, friendship, separation, spiritual, motivational, hope, wisdom, fact, nostalgia, self_love, intense.
  * the package key "bgm_song": "kun-faya-kun" forces one song (file stem or title); leave it out to let the ranking decide.
  * the words of the title, hook, description, hashtags and every scene narration (tags are also inferred from them, so scheduled runs
    that have no bgm_profile are ranked too), and the old "mood" word (emotional / motivational / neutral).

Score with a feeling text = 38% feeling match + 27% tag fit + 10% energy match + 10% voice-over friendliness + 8% recognisability
+ 7% motif words found in the narration. Without a feeling text the older weights apply (52% tag fit, 12% energy, 12% voice, 10%
recognisability, 8% motifs). The score is multiplied by a small confidence factor (songs tagged from a title or a genre name only count a
little less) and reduced by a penalty when the song is too short to cover the reel after its intro is skipped.
Songs with no description get the middle feeling score, so they are neither favoured nor shut out. The ranking table (with the words
that matched) is printed in the log.

Songs longer than 90 seconds start at the song's "start" second (10 to 20 s in) so the instrumental intro does not fill the reel;
short songs (older 1 minute cuts) start at 0. The real length is measured with ffprobe and the start is pulled back if the song would run out.

If the library file is missing or anything fails, the old behaviour applies (random song named <mood>_NN or neutral_NN), so a video never loses its music.

run_hindi.py installs this picker into render_hindi.py. render_hindi.py itself is unchanged.
The same install also swaps in a quieter music mix (mix_audio below). Songs are mastered at very different loudness, so the song is first
levelled to a fixed loudness (MUSIC_LUFS, default -27 LUFS, the voice is levelled to -15 LUFS), then it ducks further under the voice.
Make the song louder or quieter with the MUSIC_LUFS environment variable (for example -24 louder, -30 quieter).
"""
import json
import math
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
FEEL_FILE = 'music_feelings.json'
FEEL_KEYS = ('about', 'lyric_gist', 'feeling', 'suits')
# weights with a feeling text: feeling match, tag fit, energy, voice-over, recognisability, motif words
W_FEEL = (0.38, 0.27, 0.10, 0.10, 0.08, 0.07)
W_TAGS = (0.0, 0.52, 0.12, 0.12, 0.10, 0.08)
PLAIN_WEIGHT = 0.4          # weight of a feeling word that is not in a concept group, against 1.0 for a concept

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

# ------------------------------------------------------------------ feeling words
# The feeling text of a story and the description of a song are compared word by word. Words that mean the same thing are folded into one
# concept first, so "grieving" matches "heartbreak" and "lover" matches "romance". Friendship, love, family and so on stay separate concepts,
# so a lost friendship is not mistaken for a lost love.
STOP = set(('the and for with that this these those from into over under again very just only also more most some any all each every '
            'own same too can could would should will shall may might must does did done have has had having who whom whose which what '
            'when where why how about after before between through during while here there once other another because until against '
            'above below him her his she they them their you your are was were been being its not but then than such song story feel '
            'feels feeling feelings man men woman women boy girl someone something anyone anything hard come comes came need needs '
            'find finding found two old year years slowly turn turned still even keep keeps get gets got make makes made way thing '
            'things told never always trip behind long time life like back').split())

_GROUPS = {
    'love': 'love loves loved loving lover lovers beloved romance romantic affection passion crush ishq pyar mohabbat prem sweetheart soulmate',
    'grief': 'grief grieve grieving grieved mourn mourning mourned sorrow sorrowful heartbreak heartbroken heartache anguish devastated '
             'bereaved bereavement pain painful hurt hurting tears cry crying weep weeping dard',
    'loss': 'loss lose losing lost gone vanished vanish',
    'separation': 'separation separate separated apart parting parted farewell goodbye leave leaving left depart departure distance distant '
                  'away judaai juda bichhad breakup',
    'longing': 'longing yearn yearning miss missing missed wait waiting waited await awaiting ache aching pine crave intezaar',
    'memory': 'memory memories remember remembering recall nostalgia nostalgic past childhood bygone yaadein yaad reminisce',
    'hope': 'hope hopeful hopes optimism optimistic uplift uplifting bright light dawn sunrise positive',
    'courage': 'courage brave bravery strength strong resilience resilient perseverance patience patient struggle struggling determination '
               'persist persistence effort hardship overcome',
    'spirit': 'god divine divinity spiritual spirituality prayer prayers pray faith sufi surrender universe soul qawwali blessing blessings '
              'ibadat peace sacred worship holy dargah rab khuda',
    'friend': 'friend friends friendship buddy buddies companion companionship pal bond yaar dost dosti',
    'family': 'mother father parent parents family son daughter sibling siblings brother sister maa baap papa grandmother grandfather',
    'selflove': 'self yourself myself confidence acceptance gratitude grateful thankful thanks appreciate appreciation embrace worth',
    'freedom': 'freedom free wander wandering wanderer journey travel road adventure explore explorer wild carefree azaad roam roaming',
    'regret': 'regret regrets remorse betray betrayal betrayed cheat cheated deceive deceived guilt mistake apologise apologize sorry',
    'society': 'society people world hypocrisy greed money materialistic fake pretend judge judging crowd selfish selfishness',
    'rush': 'rush busy hustle routine drift drifting drifted ambition race',
    'wisdom': 'wisdom wise truth lesson lessons philosophy meaning reflect reflection reflective contemplate introspect understand realise '
              'realize advice quote insight',
    'joy': 'joy happy happiness celebrate celebration cheerful playful sweet tender gentle warm cute innocent smile smiling blossom blossoming',
    'rain': 'rain rains rainy monsoon barsaat baarish raindrop raindrops downpour',
    'lonely': 'lonely loneliness alone solitude solitary empty emptiness silence silent quiet isolated',
    'intense': 'intense intensity obsession obsessive obsessed madness mad restless rage anger fury desperate desperation destructive raw',
    'devotion': 'devotion devoted faithful loyal loyalty unconditional pure selfless sacrifice',
    'unspoken': 'unspoken confess confession unrequited secret hidden',
}


def _stem(w):
    if len(w) > 5 and w.endswith('ing'):
        return w[:-3]
    if len(w) > 4 and w.endswith('ed'):
        return w[:-2]
    if len(w) > 4 and w.endswith('es'):
        return w[:-2]
    if len(w) > 3 and w.endswith('s') and not w.endswith('ss'):
        return w[:-1]
    return w


SYN = {}
for _canon, _words in _GROUPS.items():
    for _w in _words.split():
        SYN.setdefault(_w, set()).add(_canon)
        SYN.setdefault(_stem(_w), set()).add(_canon)

_last = {'start': 0.0, 'name': ''}


def feel_tokens(text):
    """The concepts a feeling text talks about: grouped words, plus the plain stem of every other word."""
    out = set()
    for w in re.findall(r'[a-z]+|[\u0900-\u097f]+', str(text or '').lower()):
        if len(w) < 3 or w in STOP:
            continue
        canon = SYN.get(w) or SYN.get(_stem(w))
        if canon:
            out.update(canon)
        else:
            out.add('w:' + _stem(w))        # a plain word: it still matches, but counts less than a concept
    return out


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
    """Everything the ranker knows about the story: text, explicit tags, energy, feeling text, forced song, old mood."""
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
    feeling = _text_of(prof.get('feeling')).strip()
    forced = str(pkg.get('bgm_song') or job.get('bgm_song') or payload.get('bgm_song') or prof.get('song') or '').strip().lower()
    return {'text': ' '.join(text).lower(), 'tags': tags, 'energy': energy, 'feeling': feeling, 'forced': forced,
            'mood': normalize_mood(mood)}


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

def load_feelings(folder):
    """music_hindi/music_feelings.json -> {file stem: description}. Missing or broken file = no descriptions (ranking still works)."""
    try:
        with open(os.path.join(folder, FEEL_FILE), encoding='utf-8') as fh:
            data = json.load(fh)
    except Exception:  # noqa
        return {}
    songs = data.get('songs') if isinstance(data, dict) else None
    if not isinstance(songs, dict):
        return {}
    return {str(k).lower(): v for k, v in songs.items() if isinstance(v, dict)}


def load_library(folder):
    """Library entries whose file is really in the folder, with their description from music_feelings.json when there is one."""
    try:
        with open(os.path.join(folder, 'music_library.json'), encoding='utf-8') as fh:
            songs = json.load(fh).get('songs') or []
    except Exception:  # noqa
        return []
    feelings = load_feelings(folder)
    have = {n.lower(): n for n in os.listdir(folder)}
    out = []
    for s in songs:
        real = have.get(str(s.get('file', '')).lower())
        if real:
            entry = dict(s, file=real)
            f = feelings.get(os.path.splitext(real)[0].lower())
            if f:
                entry['feel'] = f
                for k in ('viral', 'conf'):          # a researched description may correct these two
                    if f.get(k) is not None:
                        entry[k] = f[k]
            out.append(entry)
    return out


def feel_scores(songs, feeling):
    """{file: (score 0..10, matched concepts)} for the songs that have a description. The score is the share of the story's feeling
    concepts that the song's description also talks about, rarer concepts (father, friendship) counting more than common ones (love)."""
    docs = {}
    for s in songs:
        f = s.get('feel')
        if isinstance(f, dict):
            docs[s['file']] = feel_tokens(' '.join(_text_of(f.get(k)) for k in FEEL_KEYS))
    story = feel_tokens(feeling)
    if not docs or not story:
        return {}
    df = {}
    for d in docs.values():
        for t in d:
            df[t] = df.get(t, 0) + 1
    n = len(docs)
    idf = {t: math.log(1 + n / c) * (PLAIN_WEIGHT if t.startswith('w:') else 1.0) for t, c in df.items()}
    known = [t for t in story if t in idf]
    if not known:
        return {}
    den = sum(idf[t] for t in known)
    out = {}
    for name, d in docs.items():
        hit = [t for t in known if t in d]
        out[name] = (10.0 * sum(idf[t] for t in hit) / den, [t.replace('w:', '') for t in sorted(hit, key=lambda t: -idf[t])[:5]])
    return out


def start_for(song):
    """Seconds to skip: nothing for songs up to LONG_SONG_SEC, else the song's own start kept inside 10..20 s."""
    if float(song.get('sec') or 0) <= LONG_SONG_SEC:
        return 0.0
    return float(min(MAX_START, max(MIN_START, float(song.get('start') or 15))))


def score_song(song, vec, energy, est_total, text, feel=None):
    fit = song.get('fit') or {}
    wsum = sum(vec.values()) or 1.0
    fit_score = sum(w * float(fit.get(t, BASE_FIT)) for t, w in vec.items()) / wsum
    energy_score = 10.0 - 2.5 * abs(float(song.get('energy') or 3) - energy)
    voice = float(song.get('voice') or 5)
    viral = float(song.get('viral') or 5)
    motifs = [m.lower() for m in (song.get('motifs') or [])]
    kw = min(10.0, 3.5 * sum(1 for m in motifs if m and m in text))
    w = W_FEEL if feel is not None else W_TAGS
    feel_score = feel[0] if feel is not None else 0.0
    total = w[0] * feel_score + w[1] * fit_score + w[2] * energy_score + w[3] * voice + w[4] * viral + w[5] * kw
    room = float(song.get('sec') or 0) - start_for(song)
    short_by = max(0.0, est_total - room)
    penalty = min(2.0, 0.05 * short_by)
    total = total * CONF_FACTOR.get(str(song.get('conf') or 'low'), 0.94)
    parts = {'fit': round(fit_score, 2), 'energy': round(energy_score, 1), 'voice': voice, 'viral': viral, 'motif': round(kw, 1),
             'short_by': round(short_by), 'penalty': round(penalty, 2)}
    if feel is not None:
        parts['feel'] = round(feel_score, 2)
        parts['why'] = list(feel[1])
    return total - penalty, parts


def rank(songs, ctx):
    vec = story_vector(ctx)
    energy = story_energy(ctx, vec)
    est = estimate_seconds(ctx)
    scores = feel_scores(songs, ctx.get('feeling', ''))
    middle = None
    if scores:
        vals = sorted(v[0] for v in scores.values())
        middle = vals[len(vals) // 2]
    rows = []
    for s in songs:
        fe = scores.get(s['file'], (middle, [])) if scores else None
        total, parts = score_song(s, vec, energy, est, ctx['text'], fe)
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
                    rh.log('music: story tags [' + top + '], energy', energy, ', about', round(est), 's, ranking', len(rows), 'songs')
                    rh.log('music: feeling text:', (ctx.get('feeling') or '(none, tags and words only)')[:200])
                    for i, (sc, s, parts) in enumerate(rows[:5], 1):
                        rh.log('  #%d %.2f %s %s' % (i, sc, s['file'], json.dumps(parts, ensure_ascii=False)))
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
