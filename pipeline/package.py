"""Finished package written in Claude chat (the old n8n 'Claude Script Input' webhook, now the `package` workflow input).

The package carries everything the renderer needs, so no topic, script or image-prompt step runs, and the preset art styles
(pipeline/styles.py) are NOT used for a package:

{
  "title": "...", "description": "...", "mood": "emotional",          (mood: motivational|emotional|neutral; the older inspiring|mysterious|dramatic|upbeat|calm still work)
  "hashtags": ["..."], "tags": ["..."],                              (optional, same handling as the script step)
  "hook": "opening line shown above the picture"  or  {"line": "...", "focus": "..."},   (optional, default = script opening)
  "art_style": "short name of the look, e.g. Rich Pencil and Ink Watercolor Storybook",
                                                                     (optional, only a label passed to the renderer for its fallback image providers; default "illustration".
                                                                      It does not add any style wording: the style text is written in the style field of every scene)
  "voice_style": "delivery style for this script",                    (optional, written for every script; sent after the Iapetus voice description; default style when empty)
  "random_bg": true,                                                 (optional, default false = plain black screen; true = one random artwork background)
  "bgm": true,                                                       (optional, default false = no background music; true = a song picked by the mood)
  "image_defaults": {"style": "...", "negative": "..."},               (optional: fields every scene gets unless the scene has its own value for that field)
  "scenes": [{"narration": "Hindi in Devanagari",
              "image": {"style": "...", "framing": "...", "characters": "...", "action": "...", "setting": "...", "light": "...", "mood": "...", "negative": "..."}}, ...]
                                                                     (the older {"narration": "...", "image_prompt": "one English text"} still works)
}

STORY. No fixed story format and no fixed story rules: the story, its shape, its length and its tone are decided freshly for every
package, because nobody knows in advance what will work. Narration is Devanagari only.

SCENES. Cut often: one scene per sentence or clause, a new picture about every 2 to 4 seconds (roughly 5 to 12 spoken words), so an
80 second story has 25 to 35 scenes. Never fewer than about 4 spoken words in a scene (the renderer holds a picture at least 0.8 s).
Long sentences are split at a comma or at a quote.

IMAGE FIELDS. Every package is written with FIELDS, not with one long text: each scene has an "image" object (older packages with a single
"image_prompt" text still run). pipeline/image_fields.py hands the fields to each image model in the form that model takes:
  - a model that takes plain text (FLUX.2 [klein] 4B on Cloudflare, FLUX.1 dev, FLUX 3 Image Klein) gets ONE text: the fields merged in the
    fixed order style, framing, characters, action, setting, light, mood, one sentence each (an extra field is added after them);
  - a model that takes several fields (Qwen-Image: prompt + negative_prompt) gets the merged text and the negative field as its own field.
The negative field is never merged into the text, so no negative words ever sit inside a positive prompt. The merged text is stored as the
scene's image_prompt (Flow, thumbnails and every older code path read that), and the fields themselves travel with the scene as image_fields.

2000 CHARACTER RULE. The merged text of one scene (every field except negative, the full stops and spaces the merge adds included) is at most
2000 characters, because that is what Cloudflare takes. NOTHING IS CUT FOR YOU: a scene whose merged text is over 2000 characters stops the
run at once with the size of every field, and a prompt cut by a machine would lose its last details. So every scene is WRITTEN to fit, with
all of its details inside the 2000 characters from the start. This check applies to scenes written with fields; an older single
image_prompt text is not checked (it still runs, and Cloudflare cuts it at the last full sentence that fits 2000 characters).
Budget per field (a guide, only the total is checked; move characters between fields when one scene needs more of one thing):
  style 340 + framing 90 + characters 680 + action 340 + setting 290 + light 110 + mood 70 = 1920, leaving about 80 for the joining full stops.
How to fit it: dense, concrete phrases instead of long sentences; every word names something the picture needs (a size, a color, a position, an
object, an expression); no filler ("a beautiful scene of", "in the style of", "very", "really"), no repeated ideas, no words the style field
already says. Keep what changes the picture (who stands where, what the hands hold, the exact outfit colors, the light direction) and drop what
the model would draw the same anyway.
Fields, each plain English, positive words only:
  style       ONE sentence (no '. ' inside it) up to 340 characters; put it once in image_defaults and every scene gets it. A compact version of the
              storybook look, about 335 characters: "Hand-drawn storybook illustration in pencil and ink on warm cream paper, black ink outlines, light
              crosshatch shading, watercolor washes in ochre, saffron, olive green, dusty blue and soft rose, round white-faced stick-figure characters
              with dot eyes and clear emotional faces, soft painted background, square 1:1 composition, subject centered."
  framing     up to 90: shot type, camera angle and distance ("Medium shot, eye level.")
  characters  up to 680: every character in the picture, each with a COMPACT character bible line pasted word for word, where each stands (left, right,
              center, foreground) and how large each is against the others. Write the bible lines compact from the start (about 250 to 300 characters
              each: height in head-heights, build, face, exact clothing colors, accessories, the one distinctive marker) so two characters fit
  action      up to 340: pose of each body, what each hand holds or does, where the eyes look, eyebrows, mouth, the visible emotion
  setting     up to 290: foreground, midground, background, every object with size, material, color and position; exact counts
  light       up to 110: time of day, light direction, warm versus cool areas, the dominant colors
  mood        up to 70: the mood in a phrase and what the eye should land on first
  negative    optional: things to keep out of the picture, a plain comma list (only a model with its own negative field uses it; not counted)
Every field is written fresh for its own scene, because the image model sees one scene at a time and has no memory. A scene needs enough
field text to make 40 or more characters in total.

IMAGE PROMPTS (written for the NVIDIA catalog image models; the main provider is Qwen-Image, NIM nvcr.io/nim/qwen/qwen-image:1.0.2-variant,
hosted catalogue model qwen/qwen-image, through pipeline/nvidia_image.py, with FLUX.1 dev as the second NVIDIA model, FLUX 3 Image Klein
as the third and Cloudflare behind them; Cloudflare makes its pictures with FLUX.2 [klein] 4B, at most 2000 characters). The merged fields of a scene (or its image_prompt)
are used exactly as written. Nothing is added to them: no style text, no
character notes, no other scene. The image model sees ONE prompt at a time and has no memory, so each prompt must carry everything its
own picture needs. The provider sends its own negative prompt (text, watermark, blur, extra limbs, photorealistic), so a prompt never
needs negative words. There are no other spec files: this docstring and the _instructions key of jobs/package.json are the whole spec.
  - WHY SO DETAILED: these are open-weight models. A paid, closed model quietly fills gaps with its own taste; an open-weight model
    fills every gap with a guess, and the guesses change from picture to picture (a different face, height, outfit or room each time).
    Whatever the prompt does not say, the model invents. So the prompt says everything the picture needs and leaves nothing to chance.
  - SPECIFIC AND FITTED. Each prompt is a full scene description that fits inside 2000 characters in total (see the 2000 CHARACTER RULE above;
    that is roughly 280 to 320 words including the style sentence). MAX_PROMPT below is only a safety ceiling for a runaway older prompt. A short
    or vague prompt gives a generic, flat, inconsistent picture; an exact one gives a picture that matches the story and the other scenes. The way
    to be exact inside 2000 characters is density, not length: every word carries a detail.
  - PICTURE SHAPE: the reel shows the picture as a SQUARE on a black background with the captions under it, so the renderer asks the image
    model for 1:1. Write square 1:1 composition with the subject centered. Never landscape, wide, 16:9, panoramic or tall vertical wording.
  - STYLE (mandatory, in the style field): the same sentence in every scene, word for word. The compact sentence in the fields list above is the
    default. (The older long prefix, about 560 characters, is too long for the 2000 character budget.)
    The style is ONE sentence with no '. ' inside it: pipeline/nvidia_image.py splits the prompt at the first '. ' to build a shorter
    style form when NVIDIA blocks a prompt. No hex codes, no 'naive', 'flat' or 'unshaded' wording.
  - DETAILED FORMULA, one field each: (1) framing: shot type, camera angle and distance (extreme
    close-up, close portrait, medium, wide establishing, low angle looking up, view from behind a shoulder); (2) characters: every character in the
    picture, each with the character bible description pasted word for word, plus where he stands (left, right, center, foreground,
    background) and how large he is against the others; (3) action: action and emotion for each character: pose of the body, what each hand
    holds or does, where the eyes look, eyebrows, mouth, visible emotion; (4) setting: foreground, midground and background, every object
    named with its size, material, color and position; (5) light: time of day, light direction, warm versus cool areas, the
    dominant colors of each big area; (6) mood: a phrase and what the eye should land on first.
  - CHARACTER SPECIFICS (never left to the model, written compactly): head shape and size, body height measured in head-heights, build (slender, broad,
    short), proportions against the other characters (who is taller and by how much), limb length, face (eyes, eyebrows, mouth, beard),
    exact clothing with colors, borders and patterns, every accessory (spectacles, bag, topknot, shawl), and the one distinctive visual
    marker. Animals and creatures get the same: size against a person, body shape, mane, fur color, eyes, tail, paws.
  - SCENE SPECIFICS: how many characters or objects (give the exact number), which one is on the left and which on the right, what is in
    front of and behind what, how far apart they are, the ground, the sky, plants and small background details that tell the story.
  - Describe only what IS visible, in positive words. No negative phrasing ("no X", "not", "without X" can make the model draw X). No
    words, letters, signs, labels or numbers in the picture: the renderer adds the captions.
  - INSTAGRAM REACH: scene 1 stops the scroll (one bold emotional focal point, strong warm versus cool contrast). Vary framing from cut to
    cut. Faces show clear emotion. Backgrounds rich but soft so the subject reads instantly at phone size. Climax scenes get dramatic light
    and motion lines; lesson scenes get calm, warm, hopeful light; the last scene is warm and inviting to share.
  - NVIDIA FILTER. A blocked prompt is retried in a shorter style form, then on the next NVIDIA model, then handed to Cloudflare from
    inside the provider, so NVIDIA stays on for the other scenes (render_hindi.py switches a provider off after 6 failures).
  - Words that can trip the filter, never use them in an image_prompt: bare, naked, dead, death, die, kill, blood, skeleton, corpse, grave,
    weapon, sword, gun, knife, attack, fight, war, collide, burst, explode, devour, eat, terrified, horror, scream, torture, bully, cult,
    drug, alcohol, poison, suicide; any caste, religion, community, guru or deity word (Brahmin, mantra, god); any real person, brand or
    app name; any child in a harmful or humiliating situation. The spoken narration is not filtered and may keep its words.
  - Safe swaps: skeleton = a lion-shaped outline of pale ivory bone pieces like a museum fossil sketch; death or loss = rolled scrolls and
    empty sandals resting quietly in soft mist with paw prints leading away; danger or fear = wide round eyes, raised hands, small sweat
    drops; anger = stern eyebrows and crossed arms; mockery = laughter lines and pointing hands; magic or mantra = ribbons of golden light
    around raised hands; sadness = a wilted flower in a clay pot under one small grey raincloud; anxiety = tangled yarn around a head;
    lion roar = an open mouth with curved sound-wave arcs and birds flying out of the trees.
  - If NVIDIA cannot make a scene, Cloudflare and the other fallbacks make it from the same prompt, which already fits their 2000 characters.
CONSISTENCY. Before writing prompts, write a _character_bible key in the package (ignored by the renderer): one fixed description
for every recurring character, animal, object and place, each with its proportions (height in head-heights, build, size against the
others), its exact appearance and one distinctive visual marker (border color, spectacles, beard, kurta color, bag). Write every bible line COMPACT
from the start (about 250 to 300 characters for a character) so that it can be pasted WORD FOR WORD into the characters field of every scene that
shows it without pushing the scene over 2000 characters; never shorten it per scene and never write 'the same man' or 'as before' (the model has
no memory). The one style sentence keeps the look the same; keep one palette family and a logical time of day across the story. Neighbouring prompts differ
in framing and composition unless the story needs the same.

The mood picks the background music (only when bgm is true): one random song named <mood>_NN or neutral_NN in music_hindi/ (see music_picker.py).

Same checks as the n8n 'Claude Package' node.
"""
import json

from . import image_fields, script

MAX_PROMPT = 8000   # safety ceiling only (a runaway older prompt); not a style limit. Keep in step with the cut in pipeline/nvidia_image.py
IMAGE_MAX = image_fields.CF_PROMPT_MAX   # 2000: the merged image fields of one scene must fit this, nothing is cut for a package written with fields
MUSIC_MOODS = ('motivational', 'emotional', 'neutral')
_TRUE = ('1', 'true', 'yes', 'y', 'on')


def _s(v):
    return str(v if v is not None else '').strip()


def _flag(v):
    if isinstance(v, bool):
        return v
    return _s(v).lower() in _TRUE


def parse(raw):
    """Returns {'prep', 'scenes', 'hook', 'style_name', 'voice_style', 'random_bg', 'bgm'}; raises RuntimeError with a readable message when the package is unusable.
    A scene written with image fields comes back with image_prompt (the fields merged into one text, at most IMAGE_MAX characters or the package is
    refused) and image_fields (the fields themselves)."""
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
    defaults = image_fields.clean(b.get('image_defaults'))
    too_long = []
    scenes = []
    for i, s in enumerate(in_scenes):
        s = s if isinstance(s, dict) else {}
        n = _s(s.get('narration'))
        fields = image_fields.scene_fields(s, defaults)
        p = image_fields.merge(fields) if fields else _s(s.get('image_prompt'))
        if not n:
            raise RuntimeError('package: scene %d has no narration' % (i + 1))
        if script._has_latin([{'narration': n}]):
            raise RuntimeError('package: scene %d narration has Latin letters; write English words in Devanagari' % (i + 1))
        if len(p) < 40:
            raise RuntimeError('package: scene %d has no usable image description (image fields or image_prompt)' % (i + 1))
        if fields and len(p) > IMAGE_MAX:
            sizes = ', '.join('%s %d' % (k, len(v)) for k, v in fields.items() if k != image_fields.NEGATIVE_KEY)
            too_long.append('scene %d is %d characters (%s)' % (i + 1, len(p), sizes))
        entry = {'narration': n, 'image_prompt': p[:MAX_PROMPT]}
        if fields:
            entry['image_fields'] = fields
        scenes.append(entry)
    if too_long:
        raise RuntimeError('package: the image fields of ' + str(len(too_long)) + ' scene(s) are over the ' + str(IMAGE_MAX) +
                           ' character limit once merged, and nothing is cut for you, so write them shorter: ' + '; '.join(too_long[:6]) +
                           (' ...' if len(too_long) > 6 else ''))
    sent_fields = [sc.get('image_fields') for sc in scenes]
    prep = script.prepare_narration({'title': title, 'description': description, 'hashtags': b.get('hashtags'),
                                     'tags': [_s(t) for t in (b.get('tags') or []) if _s(t)] if isinstance(b.get('tags'), list) else [],
                                     'mood': mood, 'scenes': scenes})
    out_scenes = []
    for i, s in enumerate(prep['scenes']):
        entry = {'narration': _s(s['narration']), 'image_prompt': _s(s['image_prompt'])}
        f = s.get('image_fields') if isinstance(s.get('image_fields'), dict) else None
        if not f and len(prep['scenes']) == len(sent_fields):
            f = sent_fields[i]
        if f:
            entry['image_fields'] = f
        out_scenes.append(entry)
    scenes = out_scenes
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
