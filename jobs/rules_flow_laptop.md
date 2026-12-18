# Provider: Flow Laptop (image_mode "flow")

Read `rules_common.md` first (every package; for pictures read PICTURES FOR EVERY PROVIDER and PICTURES FOR THE PAID PROVIDERS). Flow Cloud has its own file, `rules_flow_cloud.md`, which also points here for the writing rules.

Flow here means the Google Flow APP, used in a browser. It is not the Gemini paid API (see `rules_gemini_paid.md`); never mix the two names. Flow makes one picture per prompt: there is no sheet or grid system (that exists only in the Gemini paid API mode).

This file was rebuilt from the Flow rules of `jobs/package.json` as of 2026-12-09 (git commit 17fe49a, the last version before Qwen) and from the current `pipeline/image_mode.py`. Flow rules were removed from the package on 2026-12-10.

## Who makes the pictures

image_mode "flow" = Google Flow on the home LAPTOP (job flow_laptop in shorts.yml, self-hosted runner, login workflow 'Flow Manual Login'). The scene fields are merged into ONE detailed text per scene for Flow (no references, no 2000 character limit). Pictures Flow did not make (Flow blocked, laptop or internet lost, a missing scene) go down the chain Qwen, then Cloudflare, then the free providers (pollinations, hfspace), made from the SAME fields, MOLDED automatically by `pipeline/image_mode.py` (see below). When a Flow run reports a missing login session, tell the user to run 'Flow Manual Login'.

## Writing for Flow

Flow is a paid, high-quality model. In this pipeline it gets text only (no reference images) and needs plain good direction, not workarounds. The weak-model render failure guards, the AUDIT and the count and foreground lines are NOT required for Flow: describe what you want to see and Flow draws it.

1. Write each scene's image fields (framing, characters, action, setting, light, mood; same field names and merge order as every provider) as detailed natural prose of what the picture shows: about 500 to 1400 characters per scene. Natural camera angles and poses are fine.
2. Keep the channel look (the ONE ART STYLE sentence from image_defaults, and the Indian audience, skin tone and light rules, all in `rules_common.md`).
3. Paste each recurring character's and object's full look, as decided in the plan, into characters in the same words every time: Flow has no memory between pictures; the same words keep the same figure.
4. Do NOT write the picture shape (square, 3:4, vertical) in the fields: Flow's ratio comes from the job setting (see OPEN POINT 1).
5. Positive words only, no text in the picture, soften only what is really graphic.
6. Keep the longest scene under about 1700 characters when the user cares about the fallback, so the molder cuts little.

## What the molder does for the fallback (pipeline/image_mode.py)

It turns the SAME fields into a Cloudflare-safe text for the fallback providers. It:

1. applies the optional per-scene override image.cf (a dict of field -> text that replaces that field);
2. cuts every clause with no, not, never or without, with text, letters, logos or captions, with human face details (hair, nose, ears, cheeks, beard, glasses, teeth) or with a landscape or portrait shape;
3. turns three-quarter view, profile, from behind and back view in framing and characters into front view;
4. deletes laughing, grinning, shouting and similar mouth words and adds one of the four allowed mouth phrases when the action has none;
5. pastes the full look from the package key cf_looks (label -> look) for every figure or object whose label the text names and whose look is missing;
6. drops the place sheet from refs in a close shot or with 3 or more subject refs;
7. adds 'square 1:1 composition' to the style when it has no shape;
8. fits the text and the reference note into 1900 characters by dropping mood, then shortening setting and light.

Whether to write cf_looks or an image.cf override: the package rules say not to write cf or cf_looks (Qwen takes text only, and Qwen is first in the fallback chain), so write them only when the user asks for a Flow package that must also survive a Cloudflare fallback. In that case (v9 advice): cf_looks holds the look of every recurring figure and object, and an image.cf override is added only for a scene whose natural Flow staging would fail on Cloudflare (a figure kneeling, sitting, walking sideways, or two figures with a bright object): replace characters, action and framing with the safe version (one figure, front view, standing, at least two thirds of the frame height; one object alone). The rules for those weak fallback providers are in `rules_cloudflare.md`.

## Checks before pushing (on top of the paid checks in `rules_common.md`)

1. image_mode is "flow" and the reply says it is Flow Laptop.
2. No shape words in the fields (OPEN POINT 1).
3. Every returning figure and object has its look pasted in the same words in every scene.
4. After the run, the render log shows which pictures Flow made and which fell back (a fallback provider line per scene).

## OPEN POINTS (ask the user once, then write the answer here)

1. SHAPE: the ONE ART STYLE sentence ends with 'picture filling the whole square frame', and the Flow text is built from it, but Flow's ratio comes from the job setting (3:4 by default in Flow Cloud) and the v9 rule says to write no shape word in the style. Decide: for a Flow package, write the style sentence with 'whole frame' instead of 'whole square frame'?
2. LOOK: the v9 Flow look was the stickman pictogram look (blank white round head, dot eyes, thin limbs). The current rule is ONE storybook art style for every provider. This file follows the storybook style until the user says otherwise.
