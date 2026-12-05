"""Finished package written in Claude chat (the old n8n 'Claude Script Input' webhook, now the `package` workflow input).

The package carries everything the renderer needs, so no topic, script or image-prompt step runs, and the preset art styles
(pipeline/styles.py) are NOT used for a package:

{
  "title": "...", "description": "...", "mood": "emotional",          (mood: motivational|emotional|neutral; the older inspiring|mysterious|dramatic|upbeat|calm still work)
  "hashtags": ["..."], "tags": ["..."],                              (optional, same handling as the script step)
  "hook": "opening line shown above the picture"  or  {"line": "...", "focus": "..."},   (optional, default = script opening)
  "art_style": "short name of the look, e.g. Minimalist Ink Doodle Symbols",
                                                                     (optional, only a label passed to the renderer for its fallback image providers; default "illustration".
                                                                      It does not add any style wording: the style prefix must be written inside every image_prompt)
  "voice_style": "delivery style for this script",                    (optional, written for every script; sent after the Iapetus voice description; default style when empty)
  "random_bg": true,                                                 (optional, default false = plain black screen; true = one random artwork background)
  "bgm": true,                                                       (optional, default false = no background music; true = a song picked by the mood)
  "scenes": [{"narration": "Hindi in Devanagari", "image_prompt": "English prompt used as written"}, ...]
}

STORY. No fixed story format and no fixed story rules: the story, its shape, its length and its tone are decided freshly for every
package, because nobody knows in advance what will work. Narration is Devanagari only.

IMAGE PROMPTS (reels, vertical; written for the NVIDIA catalog image models, the main provider is FLUX 3 Image Klein through
pipeline/nvidia_image.py, which asks for a portrait size). Every image_prompt is used exactly as written. Nothing is added to it: no style
text, no character notes, no other scene. The image model sees ONE prompt at a time and has no memory, so each prompt must carry
everything its own picture needs. Full rules with the safe-translation table: progress/PACKAGE_FORMAT.md.
  - STYLE PREFIX (mandatory): every image_prompt begins word for word with:
    "Minimalist 2D flat vector-style black ink doodle illustration on a solid uniform off-white paper background (#F5F5F0), clean uniform
    marker line weight, simple naive hand-drawn sketch aesthetic, completely flat unshaded color fills, ample negative space, tall vertical
    9:16 composition."  (Only when the user asks for Dark Mode / Chalk Mode: the chalk-on-charcoal (#181818) version of the same prefix.)
    No landscape, wide or 16:9 size wording anywhere: these are reels and the renderer sets the portrait size.
  - FORMULA: prefix + framing and ONE primary subject + 1 to 2 micro-details with a muted accent color. 45 to 75 words in total.
    MAX_PROMPT below is only a safety ceiling for a runaway prompt.
  - SUBJECT PRIORITY: 1 a single symbolic object (default); 2 a diagram or split visual (arrows, balance scale, graph, maze, Venn circles,
    dividing line); 3 an empty minimalist environment with no people; 4 a minimalist stick figure ONLY when the narration needs a human
    posture or interpersonal action that an object cannot show.
  - COMPOSITION AND COLOR: 1 primary focal subject and at most 2 small micro-elements, at least 40 percent empty frame. About 90 percent
    black ink (#111111) on off-white (#F5F5F0); at most 1 or 2 flat muted accents on the one key detail: coral-red #D9534F, ochre-yellow
    #E6B800, slate blue #4A7C9B, sage green #5C8D67.
  - Describe only what IS visible. No negative phrasing ("no X", "not", "without X" can make the model draw X). No words, letters, labels,
    book titles or numbers in the picture: draw books, signs and screens as plain shapes.
  - NVIDIA filters block psychology, medical, conflict, self-harm, substance and trademark terms: translate those ideas into symbols (grief =
    wilted flower under a small grey raincloud, anxiety = brain outline with tangled yarn, burnout = battery with one tiny red bar and a melted
    candle, conflict = two colliding zigzag lines in coral-red, running out of time = hourglass with the sand settled, loneliness = one chair in an
    empty room, ...) and strip every brand, app and public figure name. The full table is in progress/PACKAGE_FORMAT.md.
  - If NVIDIA fails for a scene, Cloudflare and the other fallbacks make it from the same prompt (they read mainly the first part), so the
    prompt stays short and the subject comes straight after the prefix.
CONSISTENCY. The fixed prefix keeps the style of the whole video the same. A recurring character or object keeps one short fixed description
(for example a small sage-green stick figure), repeated in the same words in every prompt that shows it. A prompt cannot refer to another image
or to the script (the model has no memory), so restate the traits instead. Neighbouring prompts differ in subject, framing and composition
unless the story needs the same.

The mood picks the background music (only when bgm is true): one random song named <mood>_NN or neutral_NN in music_hindi/ (see music_picker.py).

Same checks as the n8n 'Claude Package' node.
"""
import json

from . import script

MAX_PROMPT = 8000   # safety ceiling only (a runaway prompt); not a style limit. Keep in step with the cut in pipeline/nvidia_image.py
MUSIC_MOODS = ('motivational', 'emotional', 'neutral')
_TRUE = ('1', 'true', 'yes', 'y', 'on')


def _s(v):
    return str(v if v is not None else '').strip()


def _flag(v):
    if isinstance(v, bool):
        return v
    return _s(v).lower() in _TRUE


def parse(raw):
    """Returns {'prep', 'scenes', 'hook', 'style_name', 'voice_style', 'random_bg', 'bgm'}; raises RuntimeError with a readable message when the package is unusable."""
    try:
        b = json.loads(raw)
    except ValueError as e:
        raise RuntimeError('package is not valid JSON: ' + str(e)[:120])
    if not isinstance(b, dict):
        raise RuntimeError('package must be a JSON object')
    title, description = _s(b.get('title')), _s(b.get('description'))
    if not title:
        raise RuntimeError('package: title is missing')
    if not description:
        raise RuntimeError('package: description is missing')
    mood = _s(b.get('mood')).lower()
    if mood not in MUSIC_MOODS and mood not in script.MOODS:
        raise RuntimeError('package: mood must be one of ' + ', '.join(MUSIC_MOODS))
    in_scenes = b.get('scenes') if isinstance(b.get('scenes'), list) else []
    if not in_scenes:
        raise RuntimeError('package: scenes list is empty')
    scenes = []
    for i, s in enumerate(in_scenes):
        s = s if isinstance(s, dict) else {}
        n, p = _s(s.get('narration')), _s(s.get('image_prompt'))
        if not n:
            raise RuntimeError('package: scene %d has no narration' % (i + 1))
        if script._has_latin([{'narration': n}]):
            raise RuntimeError('package: scene %d narration has Latin letters; write English words in Devanagari' % (i + 1))
        if len(p) < 40:
            raise RuntimeError('package: scene %d has no usable image_prompt' % (i + 1))
        scenes.append({'narration': n, 'image_prompt': p[:MAX_PROMPT]})
    prep = script.prepare_narration({'title': title, 'description': description, 'hashtags': b.get('hashtags'),
                                     'tags': [_s(t) for t in (b.get('tags') or []) if _s(t)] if isinstance(b.get('tags'), list) else [],
                                     'mood': mood, 'scenes': scenes})
    scenes = [{'narration': _s(s['narration']), 'image_prompt': _s(s['image_prompt'])} for s in prep['scenes']]
    hook = b.get('hook')
    if isinstance(hook, dict):
        hook = {'line': _s(hook.get('line') or hook.get('text')), 'focus': _s(hook.get('focus'))}
    elif isinstance(hook, str):
        hook = _s(hook)
    else:
        hook = None
    return {'prep': prep, 'scenes': scenes, 'hook': hook or None,
            'style_name': _s(b.get('art_style') or b.get('artStyle'))[:80] or 'illustration',
            'voice_style': _s(b.get('voice_style') or b.get('style_instruction') or b.get('gemini_style')),
            'random_bg': _flag(b.get('random_bg')) or _s(b.get('background')).lower() == 'random',
            'bgm': _flag(b.get('bgm')) or _flag(b.get('music'))}
