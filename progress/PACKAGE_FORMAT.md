# Hindi shorts package format (jobs/package.json)

Read this before writing `jobs/package.json`. The real spec is the docstring at the top of `pipeline/package.py` (the code that reads the package): if this file and that docstring ever differ, the docstring wins. Re-read it on every package task.

## Fields

- `title` (required), `description` (required): Hindi
- `mood` (required): motivational | emotional | neutral (older inspiring, mysterious, dramatic, upbeat, calm still work); picks the background music only when `bgm` is true
- `hashtags`, `tags` (optional lists)
- `hook` (optional): a string, or `{ "line": "...", "focus": "<word to highlight>" }`; default is the script opening
- `art_style` (optional): only a label for the renderer's fallback image providers. It adds NO style wording, so the style prefix must be written inside every image_prompt
- `voice_style` (optional): delivery style for this script
- `random_bg` (optional, default false), `bgm` (optional, default false)
- `scenes` (required): list of `{ "narration": "Hindi in Devanagari", "image_prompt": "English prompt used as written" }`
- Any other key (for example `_instructions`) is ignored by `pipeline/package.py`

## Checks the code enforces

- Valid JSON object; title, description and a valid mood present; scenes not empty
- Every narration non-empty and with NO Latin letters (write English words in Devanagari)
- Every image_prompt at least 40 characters; cut at 8000 characters (safety ceiling only)

## Image prompt rules (reels, vertical; written for NVIDIA FLUX 3 Image Klein, fallbacks Cloudflare etc.)

Images come from NVIDIA FLUX 3 Image Klein first (the renderer asks for a portrait size, 768 x 1360), then Cloudflare and the free fallbacks. Each prompt is used exactly as written, nothing is added, and the model has no memory: each prompt must draw its picture alone. NVIDIA runs strict text and image safety filters, so sensitive ideas are translated into symbols.

**1. Style prefix (mandatory).** Every image_prompt begins word for word with:

`Minimalist 2D flat vector-style black ink doodle illustration on a solid uniform off-white paper background (#F5F5F0), clean uniform marker line weight, simple naive hand-drawn sketch aesthetic, completely flat unshaded color fills, ample negative space, tall vertical 9:16 composition.`

This is for reels, so there is NO landscape, wide or 16:9 size wording anywhere. (Only when the user asks for Dark Mode or Chalk Mode: replace the prefix with the chalk version: white chalk doodle on a solid uniform matte charcoal background (#181818), chalk line weight, same remaining words, tall vertical 9:16 composition.)

**2. Formula.** `[prefix] + [framing and ONE primary subject] + [1 to 2 supporting micro-details and a muted accent color]`. 45 to 75 words in total (the prefix is about 38 words, so the scene part is about 10 to 37 words).

**3. Subject priority (do not default to a stick figure).**
1. A single symbolic object (default): hourglass, tangled yarn, cracked mask, compass, padlock, battery, magnifying glass, oil lamp
2. A diagram or split visual: arrows, balance scale, bar graph, maze, Venn circles, a vertical dividing line comparing two states
3. An empty minimalist environment with no people: empty desk, winding path, closed door, storm cloud over a horizon, staircase
4. A minimalist stick figure (circle head, uniform black ink limbs) ONLY when the narration needs a human posture or interpersonal action that an object or symbol cannot show

**4. Composition and color.** 1 primary focal subject and at most 2 small micro-elements (tiny motion lines, sparkles, arrows). At least 40 percent of the frame stays empty. About 90 percent pure black ink (#111111) on off-white paper (#F5F5F0); at most 1 or 2 flat muted accents on the single most important detail: coral-red #D9534F, ochre-yellow #E6B800, slate blue #4A7C9B, sage green #5C8D67.

**5. Wording.** Describe only what IS visible. No negative phrasing (never write no, not, without: the model draws the noun after it). No words, letters, labels, book titles or numbers in the picture; turn concepts into plain icons (books and signs are plain shapes).

**6. Safe translations (NVIDIA filters).**
- Depression, hopelessness, grief: wilted flower drooping in a small clay pot under one small grey raincloud
- Anxiety, panic, overthinking: hand-drawn brain outline filled with a tangled ball of black yarn and small circling arrows
- Burnout, exhaustion: rectangular battery icon with one tiny muted red bar left, next to a melted candle stub
- Addiction, dopamine, obsession: glowing rectangular screen with tiny floating ochre-yellow lightning bolts and spiral lines
- Trauma, heartbreak: ceramic vase cracked down the middle with a small green sprout in the seam
- Suicide, self-harm, despair: black ink labyrinth with a bright warm yellow arrow pointing out toward an open doorway
- Anger, conflict, violence, weapons: two opposing jagged zigzag lines colliding in the center in muted coral-red
- Death, mortality, running out of time: hourglass with almost all the ochre-yellow sand settled in the bottom bulb
- Drugs, pills, alcohol, poison: tipping glass bottle spilling dark ink drops, or a warning triangle icon
- Loneliness, isolation: one small wooden chair alone in a vast empty flat room with one window
- Brands, apps, public figures: strip every proper name; use generic icons (minimalist smartphone, red play-button triangle, open notebook, simple silhouette)

**7. Consistency.** The picture style is fixed by the prefix, so every image of the video feels like one world. A recurring character or object keeps the same short description in the same words in every prompt that shows it (for example a small sage-green stick figure). Never write "same character", "as before", "again", or refer to another image or the script. Neighbouring prompts differ in subject, framing and composition unless the story needs the same.

## Rules the user has stated

- Storytelling scripts: a situation, a conflict, a realization and a memorable ending
- Show people only when the phrase needs them, otherwise objects, places, nature or symbols
- Hindi voiceovers may run up to 3 minutes
- **Standing rule: once the package is created, commit it to `jobs/package.json` right away, without waiting for approval.** The push starts a render and posts to Buffer. ANY change to that file starts a run, so never edit it just to fix notes or comments
- Never put a half-finished package in this file: build the whole package first, then write it once
- Do not depict Gurus or the faces of deities; use symbols, hands or light
- Image look: the minimalist ink-doodle director rules above (set 2026-12-05), vertical reels only

## `_instructions` key

Every new package should start with an `_instructions` key holding a short reminder of the image rules above (read `progress/PACKAGE_FORMAT.md` and the `pipeline/package.py` docstring, commit right away once the package is created). It has no effect on the render.
