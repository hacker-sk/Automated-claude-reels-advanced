# Hindi shorts package format (jobs/package.json)

Read this before writing `jobs/package.json`. The real spec is the docstring at the top of `pipeline/package.py` (the code that reads the package): if this file and that docstring ever differ, the docstring wins. Re-read it on every package task.

## Fields

- `title` (required), `description` (required): Hindi
- `mood` (required): motivational | emotional | neutral (older inspiring, mysterious, dramatic, upbeat, calm still work); picks the background music only when `bgm` is true
- `hashtags`, `tags` (optional lists)
- `hook` (optional): a string, or `{ "line": "...", "focus": "<word to highlight>" }`; default is the script opening
- `art_style` (optional): only a label for the renderer's fallback image providers. It adds NO style wording, so the style must be written inside every image_prompt (as a SHORT style tag, see below)
- `voice_style` (optional): delivery style for this script
- `random_bg` (optional, default false), `bgm` (optional, default false)
- `scenes` (required): list of `{ "narration": "Hindi in Devanagari", "image_prompt": "English prompt used as written" }`
- Any other key (for example `_instructions`) is ignored by `pipeline/package.py`

## Checks the code enforces

- Valid JSON object; title, description and a valid mood present; scenes not empty
- Every narration non-empty and with NO Latin letters (write English words in Devanagari)
- Every image_prompt at least 40 characters; cut at 1900 characters (the renderer cuts at 2000 before sending to Cloudflare)

## Image prompt rules (written for Cloudflare Flux-1-schnell)

Images come from Cloudflare `@cf/black-forest-labs/flux-1-schnell` (Google Flow and the other fallback providers accept the same prompts). Each prompt is used exactly as written, nothing is added, and the model has no memory: each prompt must draw its picture alone.

Cloudflare / Flux-1-schnell limits and how the model reads a prompt:

- Hard limit 2048 characters per prompt. But the model only reads about 256 tokens (roughly 190 words / 1000 characters), and the first ~77 tokens (about 50 words) count the most. Anything past that is ignored, so a long prompt adds no detail, it only loses its ending.
- **Length: 60 to 120 words (about 400 to 800 characters). Never more than 1000 characters.**
- **Order**: short art style tag first, then main subject and action, then setting and time of day, then composition / camera angle, light and mood. Put the most important things in the first 50 words.
- One clear subject per picture, at most two people, one setting, simple composition. No crowds, no long lists of objects.
- Plain English, comma-separated phrases or short sentences, concrete visual words only. Show feelings through expression, pose and light, not abstract words.
- **No negative prompts.** Flux-1-schnell has no negative-prompt input, and writing "no text" or "without X" makes it draw X. Describe only what should be in the picture.
- Avoid anything that needs writing: do not use the words text, letters, numbers, logo, watermark, caption, signboard or poster text. Draw signs, books, clocks, coins and similar as plain or blank surfaces.
- The picture sits in a square window: keep the subject centered with empty margin around it, nothing important at the edges.
- **Art style**: a SHORT style tag (medium, linework, palette, light; about 20 to 30 words), the same words in every prompt of the video. Do not paste a long style paragraph.
- **Recurring character / place / object**: a SHORT fixed description (age, build, clothing and colours, one distinguishing feature; about 20 to 30 words), repeated in the same words in EVERY prompt that shows it.
- Never write "same character", "as before", "again", or refer to another image or the script.
- Neighbouring prompts differ in subject, setting, framing and camera angle unless the story needs the same.

## Rules the user has stated

- Storytelling scripts: a situation, a conflict, a realization and a memorable ending
- Show people only when the phrase needs them, otherwise objects, places, nature or symbols
- Hindi voiceovers may run up to 3 minutes
- **Standing rule: once the package is created, commit it to `jobs/package.json` right away, without waiting for approval.** The push starts a render and posts to Buffer. ANY change to that file starts a run, so never edit it just to fix notes or comments
- Never put a half-finished package in this file: build the whole package first, then write it once
- Do not depict Gurus or the faces of deities; use symbols, hands or light
- CONFIRM with the user: whether `Indian Sepia Stickman Cartoon` is still the style wanted

## `_instructions` key

Every new package should start with an `_instructions` key holding a short reminder (read `progress/PACKAGE_FORMAT.md` and the `pipeline/package.py` docstring, commit right away once the package is created). It has no effect on the render.
