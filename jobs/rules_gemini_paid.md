# Provider: Gemini paid API (image_mode "gemini_paid")

Read `rules_common.md` first (every package; for pictures read PICTURES FOR EVERY PROVIDER and PICTURES FOR THE PAID PROVIDERS). This file holds what is specific to pictures made by the Gemini paid API.

This is a paid, high-quality model: write plain descriptive prompts of what each scene shows, as `rules_common.md` says. The render failure guards, the AUDIT, the count lines and the foreground lines of the weak providers (`rules_qwen_modal.md`, `rules_cloudflare.md`) are NOT used here. The sheet and panel (grid) system below exists ONLY in this mode.

## What it is (and what it is not)

- The pictures are made by API requests to the Gemini paid API (generateContent, or batchGenerateContent in batch mode), model gemini-nano-banana-2.1 by default. This is NOT the Google Flow app. Never call it Flow, in a reply, a log or a rule.
- Only the secret GEMINI_PAID_API_KEY is used, and only for these pictures. The voiceover, the word timing and everything else use the free-tier GEMINI_API_KEY keys.
- Code: `pipeline/gemini_grid.py` (sheets, slicing, batch) and `pipeline/gemini_report.py` (tokens, cost, run report), `pipeline/upscale.py` (upscaler), `pipeline/look_patch.py` (how the picture sits in the reel).
- Internally the prepare job reuses the Flow prompt format: the scene fields are merged into ONE text per scene (no references, no cf, no reference_sheets). Their log lines are relabelled "Gemini paid API".

## Package keys

- "image_mode": "gemini_paid" (also written: gemini, geminipaid, gemini_grid, paid_gemini)
- "gemini_mode": "batch" (50% price, up to 24 h) | "now" (same run). The user chooses it in the first command; when the first command does not say, ask which one before writing anything (PROVIDER CHOICE in `rules_common.md`). Never assume either, and never leave the key out: the code falls back to batch when it is missing.
- "gemini_grid": 1 | 2 | 4 | 9 (also "2x2", "3x3", "1x2" = rows x columns). The standard is 9 = "3x3": 9 pictures per sheet. The code value when the key is missing is also 9. Rows and columns must be 1 to 4.
- "gemini_ratio": width:height of ONE final picture, for example "1:1", "2:3", "3:5", "4:5". The standard is "4:5". The code value when the key is missing is also "4:5". The reel renderer reads the same key for the shape of the picture window (see REEL LAYOUT).
- "gemini_divider": thickness of the magenta divider lines in percent of the sheet width, 0.5 to 4. Leave it out: the code uses 1 for a 3x3 sheet (thin, so the panels keep the space) and 2 for sheets of up to 4 panels. Write it only when the user names a thickness, or after a graded run showed the slicer missing the lines (then raise it a little, for example 1.5).
- "gemini_size": "1K" | "2K" | "4K": the size of the whole SHEET asked from Gemini. Standard 1K: the upscaler restores the detail. A 3x3 sheet gives each panel about a third of the sheet width, so if graded panels look soft, the next step is "2K" (it costs more per sheet; say so in the reply).
- "gemini_upscale": "2K" (code value) | "1K" | "4K" | a number | "off": the long edge of every final picture. Each sliced panel is enlarged with the open-source Real-ESRGAN (CPU). A problem there is a loud warning and plain Lanczos, never a lost reel.
- "gemini_model": gemini-nano-banana-2.1 unless the user names another.
- "gemini_thinking": "minimal" | "medium" | "high" | "default". Leave it out: the code then sends thinkingLevel "minimal" with every request (generationConfig.thinkingConfig.thinkingLevel). Hidden thinking tokens are billed as text output (about $3 per 1M), and gemini-nano-banana-2.1 thinks at "medium" when nothing is sent, so "minimal" is the cheap standard. "default" sends nothing (the model's own default). "low" is not supported by this model and is rejected. Write the key only when the user names a level, or when graded sheets show broken layouts (wrong panel count, missing or thick dividers, panels merged) that a deeper thinking level might fix: then try "medium" and say it costs more. Minimal does not guarantee that thinking is off; the real thinking tokens of every sheet are in the log. If the API ever refuses the setting (HTTP 400 that mentions thinking), the code sends that request again once without it and logs a loud warning; fix or remove the key then.

Write gemini_grid, gemini_ratio and gemini_size as the user asks; when the user names none of them, write 9, "4:5" and "1K" and say so in the reply.

Do NOT write reference_sheets, refs, ref_note, cf, cf_looks or a negative: they are not used here.

## How the sheets work (what this means for writing prompts)

- The scenes are cut into sheets of rows x columns panels (9 per sheet as standard): 27 scenes = 3 sheets = 3 API requests. One request holds the prompts of all panels of a sheet. A last sheet with fewer scenes than panels has its spare panels filled with flat grey and is still billed as a full sheet, so a scene count that is a multiple of 9 (18, 27, 36) wastes nothing; when the user is flexible about the length, say so in the reply.
- Each sheet is ONE image: a contact sheet whose panels are separated by thin flat pure magenta dividers (RGB 255,0,255, about 1% of the sheet width for 3x3); a program cuts it apart afterwards, trims each panel to gemini_ratio around its centre, and upscales it. A panel that is blank, or still holds divider colour, makes the sheet fail.
- Every panel must be its own complete, full-frame picture in exactly the same art style, with the same characters, faces and colour palette in every panel; nothing from one panel may cross into another. So: keep every subject and its limbs, objects and shadows well inside its own panel with a small safe margin, and paste the fixed look of a returning figure into every prompt, in the same words (as in `rules_common.md`, CONSISTENCY).
- Never write magenta, pink or any divider-like flat colour band as a scene colour or foreground.
- No frames, borders or watermarks in a panel.
- The sheet shape the API gets is the supported ratio closest to the whole grid: a 3x3 grid of 4:5 panels asks for a 4:5 sheet (a 1x2 grid of square panels asks for a 16:9 landscape sheet); the panels are still cut to gemini_ratio. Logs say whether each sheet is portrait, landscape or square and whether the returned shape matched.
- Text length: the merged Flow-format text of a scene is warned about above 3500 characters; keep scenes to about 500 to 1400 characters of plain description (PICTURES FOR THE PAID PROVIDERS in `rules_common.md`). Qwen mode words (TOON, FAST, QUALITY) do not apply here.
- SHAPE: the ONE ART STYLE sentence in `rules_common.md` says 'square frame'. When gemini_ratio is not square, `gemini_grid.py` changes the words 'square frame' (and 'square 1:1') to the real panel shape, for example '4:5 portrait frame', in every scene text before the sheets are built, and the log says in how many scenes it did so. Write the style sentence as `rules_common.md` gives it; do not edit it by hand for 4:5. Never write the picture shape in a scene's own fields: write the framing as usual, with the subject placed for a portrait picture (a little more room above and below than left and right).

## PROMPT RULES TO CUT THINKING TOKENS

Hidden thinking tokens cost money (about $3 per 1M, see "gemini_thinking" above). Write every scene prompt so that the model has as little as possible to work out before drawing:

1. thinkingLevel "minimal" first: the "gemini_thinking" key is left out so the code sends "minimal". Even a short prompt makes extra thoughts when the level is on medium or high, so never raise it without the user's word or a graded layout failure.
2. Be explicit, not abstract: name exact colours, objects and positions, never poetic or open-ended ideas. Write "a red coffee mug on a wooden table, morning sunlight", not "a cozy, nostalgic morning vibe that evokes warmth".
3. Avoid multi-step spatial logic where the scene does not need it: many interacting characters, complex perspective rules, or strict left-to-right ordering and counting make the model reason through the composition. This is NOT a ban: when a scene truly needs several interacting characters or a particular arrangement, write it, but only then, and keep it as simple as the scene allows (few characters, one clear placement for each). Never use it just for decoration.
4. Keep any text inside the picture short and simple: 1 to 3 short words in quotes at most. Long paragraphs, curved lettering and multi-line signs trigger heavy layout planning; add such text later in the edit instead.
5. Never ask the model to brainstorm or solve a problem: no "design a clever infographic explaining..." and no "create a visual metaphor for...". Decide the idea yourself and write down what is shown.
6. State style and framing up front and directly (for example "flat vector illustration, white background, centred" in the words of the package's own art style), so the model does not deliberate over artistic choices.

After a run, the thinking tokens of every sheet are in the log; if they are clearly above zero, say so and name which of these rules the prompts broke.

## REEL LAYOUT (how the picture sits in the 1080 x 1920 reel)

- Code: `pipeline/look_patch.py`. The shape of the picture window comes from the package key "gemini_ratio" (or "frame_ratio" when the user wants a window shape different from the generated pictures).
- Missing or "1:1": the old layout, a 1080 x 1080 square with its top edge at y 340.
- "4:5": a 1080 x 1350 window CENTRED on the screen (y 285 to 1635, so 285 px of screen above and 285 px below). The hook sits in the top band, just above the picture; the captions sit in the bottom band, just below the picture. Pictures taller than 4:5 are cut to 4:5 so the hook and the captions always keep a band.
- Every picture is cut to the window shape without stretching (a square fallback picture loses a little at the sides), then moves slowly inside the window as before.
- The bottom band is partly covered by the app buttons and the caption area of the Shorts player; keep that in mind when grading, and tell the user if captions are hard to read there.

## Cost and safety

- A failed sheet is retried ONCE; after that the run fails loudly. Nothing falls back to a full-price call, and nothing falls back to another provider.
- Spending cap: GEMINI_MAX_SHEETS (default 40 sheets per run). Before sending, the log prints the expected cost per sheet and per run as a forecast; after each answer it logs the real tokens (input, image output, thinking, total) and the estimated cost.
- The estimated cost is a calculation from tokens: the real charge is in Google AI Studio > Usage and billing. At the same sheet size one sheet costs about the same whatever it holds, so 9 pictures per sheet cost about 4/9 per picture of what the 2x2 layout (4 per sheet) did; a "2K" sheet costs more per sheet.
- What costs money, biggest first: the image output of each sheet (a fixed number of tokens per sheet at the sheet size), then the hidden thinking tokens (cut by gemini_thinking "minimal"), then the input text (small). "batch" mode halves all of it, so it is the biggest saver when a reel can wait. Caching: Gemini caches repeated prompt beginnings by itself (implicit caching, nothing to switch on, and it only applies to long enough repeated prefixes); the input text is a tiny part of the cost, so it is not worth building anything for it. Do not add an explicit cache.

## After a run (how to read it)

Artifact `gemini-paid-api-report` (kept 14 days; uploaded even when the run fails):

- `sheets/`: every generated sheet exactly as the API returned it, one file per try
- `panels_before_upscale/`: each panel after slicing, before the upscaler
- `upscaled/`: each panel after the upscaler (JPEG quality 95; the lossless PNGs are in the flow-images artifact)
- the exact prompt of each sheet, `report.txt` and `report.json` (tokens, cost, sheet shapes, slicer and upscaler events)

In batch mode the same debug files are saved on Drive under `<record>/report` and the batch is checked by the Gemini Check workflow. Grade the pictures at full size, one at a time (open each file; thumbnails hide errors), and name the cause when a panel is wrong (prompt, panel crossing, slicer cut, upscaler, thinking level). On a 3x3 sheet also check that the slicer log says "columns cut by dividers, rows cut by dividers" (not "equal"), and that no panel has a magenta edge or a cut-off subject. Check the thinking tokens in the log too: with "minimal" they should be near zero. Tell the lessons to the user; write a lesson into the rule files only when the user asks.

## Checks before pushing (on top of the paid checks in `rules_common.md`)

1. image_mode is "gemini_paid" and gemini_mode, gemini_grid, gemini_ratio and gemini_size are written as the user asked (gemini_mode always from the user's own answer).
2. Every returning figure's look is pasted in the same words in every scene, including scenes that fall in different sheets.
3. No scene needs a subject to cross the edge of its panel.
4. No key from another provider (cf_looks, reference_sheets, flow_cloud, negative) is in the package.
5. The reply says how many sheets and requests the package makes (scenes divided by panels per sheet, rounded up), how many spare grey panels the last sheet has, and which gemini_mode it uses.
6. The scene prompts follow PROMPT RULES TO CUT THINKING TOKENS (explicit, no brainstorming, short in-picture text, multi-character spatial logic only where the scene needs it).
