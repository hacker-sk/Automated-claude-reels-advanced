"""Finished package written in Claude chat (the old n8n 'Claude Script Input' webhook, now the `package` workflow input).

The package carries everything the renderer needs, so no topic, script or image-prompt step runs, and the preset art styles
(pipeline/styles.py) are NOT used for a package:

{
  "title": "...", "description": "...", "mood": "emotional",          (mood: motivational|emotional|neutral; the older inspiring|mysterious|dramatic|upbeat|calm still work)
  "hashtags": ["..."], "tags": ["..."],                              (optional, same handling as the script step)
  "hook": "opening line shown above the picture"  or  {"line": "...", "focus": "..."},   (optional, default = script opening)
  "art_style": "short name of the look, e.g. Indian Sepia Stickman Cartoon",
                                                                     (optional, only a label passed to the renderer for its fallback image providers; default "illustration".
                                                                      It does not add any style wording: the style must be written inside every image_prompt)
  "voice_style": "delivery style for this script",                    (optional, written for every script; sent after the Iapetus voice description; default style when empty)
  "random_bg": true,                                                 (optional, default false = plain black screen; true = one random artwork background)
  "bgm": true,                                                       (optional, default false = no background music; true = a song picked by the mood)
  "scenes": [{"narration": "Hindi in Devanagari", "image_prompt": "English prompt used as written"}, ...]
}

STORY. No fixed story format and no fixed story rules: the story, its shape, its length and its tone are decided freshly for every
package, because nobody knows in advance what will work. Narration is Devanagari only.

IMAGE PROMPTS (written for the NVIDIA catalog image models; the main provider is FLUX 3 Image Klein through pipeline/nvidia_image.py).
Every image_prompt is used exactly as written. Nothing is added to it: no style text, no character notes, no other scene. The image
model sees ONE prompt at a time and has no memory, so each prompt must carry everything its own picture needs.
  - NO word or character limit. Write as much detail as the picture needs. Only a safety ceiling (MAX_PROMPT below, and the same
    number in pipeline/nvidia_image.py) cuts a runaway prompt.
  - Write a detailed caption, the way the model was trained: describe framing, subject, background and lighting. Aim for as much
    control over the picture as possible: art style and medium, linework, palette and texture; every person, animal and object
    (age, build, face, hair, clothing and colours, pose, expression, action, and where each stands in relation to the others);
    setting and time of day; props and background layers; composition (shot size, camera angle and height, lens feel, where the
    subject sits in the frame, foreground / middle / background); light (direction, colour, softness, shadows); mood and finish.
  - Any number of people or subjects, as many as the scene needs.
  - Put the essentials first (art style, main subject, action). If NVIDIA fails for a scene, Cloudflare and the other fallbacks make
    it from the same prompt cut to what they accept (they read mainly the first part), so the opening of the prompt should still
    draw a good picture on its own.
  - Describe what should be in the picture. Negative phrasing ("no X", "without X") can make the model draw X. Anything that needs
    readable writing (signs, books, screens) is best drawn as plain marks or blank surfaces, because drawn writing comes out garbled.
  - The picture sits in a framed window in the video: keep the important subject clear of the edges.
CONSISTENCY. Keep recurring characters, places, objects, light and art style consistent across the whole video by carrying their
defining traits (face, hair, clothing and colours, build, distinguishing marks, the palette, the light and the style of the world)
into every prompt that shows them, so all images feel like one story and one world. This is done by judgement for each story: describe
the traits fully and consistently, no fixed copy-paste wording or fixed length is required. A prompt cannot refer to another image or
to the script (the model has no memory), so restate the traits instead. When the video has no recurring subject, each prompt is simply
a fresh complete picture in the same style.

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
