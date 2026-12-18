# Provider: Gemini paid API (image_mode "gemini_paid")

Read `rules_common.md` first (every package; for pictures read PICTURES FOR EVERY PROVIDER and PICTURES FOR THE PAID PROVIDERS). This file holds what is specific to pictures made by the Gemini paid API.

This is a paid, high-quality model: write plain descriptive prompts of what each scene shows, as `rules_common.md` says. The render failure guards, the AUDIT, the count lines and the foreground lines of the weak providers (`rules_qwen_modal.md`, `rules_cloudflare.md`) are NOT used here. The sheet and panel (grid) system below exists ONLY in this mode.

## What it is (and what it is not)

- The pictures are made by API requests to the Gemini paid API (generateContent, or batchGenerateContent in batch mode), model gemini-nano-banana-2.1 by default. This is NOT the Google Flow app. Never call it Flow, in a reply, a log or a rule.
- Only the secret GEMINI_PAID_API_KEY is used, and only for these pictures. The voiceover, the word timing and everything else use the free-tier GEMINI_API_KEY keys.
- Code: `pipeline/gemini_grid.py` (sheets, slicing, batch) and `pipeline/gemini_report.py` (tokens, cost, run report), `pipeline/upscale.py` (upscaler).
- Internally the prepare job reuses the Flow prompt format: the scene fields are merged into ONE text per scene (no references, no cf, no reference_sheets). Their log lines are relabelled "Gemini paid API".

## Package keys

- "image_mode": "gemini_paid" (also written: gemini, geminipaid, gemini_grid, paid_gemini)
- "gemini_mode": "batch" (50% price, up to 24 h) | "now" (same run). The user chooses it in the first command; when the first command does not say, ask which one before writing anything (PROVIDER CHOICE in `rules_common.md`). Never assume either, and never leave the key out: the code falls back to batch when it is missing.
- "gemini_grid": 1 | 2 | 4 | 9 (also "2x2", "3x3", "1x2" = rows x columns). The code value when the key is missing is 4 = a 2x2 sheet of 4 pictures. Rows and columns must be 1 to 4.
- "gemini_ratio": width:height of ONE final picture, for example "1:1", "2:3", "3:5", "4:5". The code value when the key is missing is "1:1".
- "gemini_size": "1K" | "2K" | "4K": the size of the whole SHEET asked from Gemini. Keep 1K: the upscaler restores the detail.
- "gemini_upscale": "2K" (code value) | "1K" | "4K" | a number | "off": the long edge of every final picture. Each sliced panel is enlarged with the open-source Real-ESRGAN (CPU). A problem there is a loud warning and plain Lanczos, never a lost reel.
- "gemini_model": gemini-nano-banana-2.1 unless the user names another.

Write gemini_grid, gemini_ratio and gemini_size as the user asks; when the user names none of them, write 4, "1:1" and "1K" and say so in the reply.

Do NOT write reference_sheets, refs, ref_note, cf, cf_looks or a negative: they are not used here.

## How the sheets work (what this means for writing prompts)

- The scenes are cut into sheets of rows x columns panels (4 per sheet by default): 12 scenes = 3 sheets = 3 API requests. One request holds the prompts of all panels of a sheet.
- Each sheet is ONE image: a contact sheet whose panels are separated by flat pure magenta dividers (RGB 255,0,255); a program cuts it apart afterwards, trims each panel to gemini_ratio around its centre, and upscales it. A panel that is blank, or still holds divider colour, makes the sheet fail.
- Every panel must be its own complete, full-frame picture in exactly the same art style, with the same characters, faces and colour palette in every panel; nothing from one panel may cross into another. So: keep every subject and its limbs, objects and shadows well inside its own panel with a small safe margin, and paste the fixed look of a returning figure into every prompt, in the same words (as in `rules_common.md`, CONSISTENCY).
- Never write magenta, pink or any divider-like flat colour band as a scene colour or foreground.
- No frames, borders or watermarks in a panel.
- The sheet shape the API gets is the supported ratio closest to the whole grid (a 1x2 grid of square panels asks for a 16:9 landscape sheet); the panels are still cut to gemini_ratio. Logs say whether each sheet is portrait, landscape or square and whether the returned shape matched.
- Text length: the merged Flow-format text of a scene is warned about above 3500 characters; keep scenes to about 500 to 1400 characters of plain description (PICTURES FOR THE PAID PROVIDERS in `rules_common.md`). Qwen mode words (TOON, FAST, QUALITY) do not apply here.
- SHAPE: the ONE ART STYLE sentence in `rules_common.md` says 'square frame'. With gemini_ratio "1:1" it fits. If the user asks for another gemini_ratio, say in the reply that the style sentence names a square and ask whether to change that one word for this package.

## Cost and safety

- A failed sheet is retried ONCE; after that the run fails loudly. Nothing falls back to a full-price call, and nothing falls back to another provider.
- Spending cap: GEMINI_MAX_SHEETS (default 40 sheets per run). Before sending, the log prints the expected cost per sheet and per run as a forecast; after each answer it logs the real tokens (input, image output, thinking, total) and the estimated cost.
- The estimated cost is a calculation from tokens: the real charge is in Google AI Studio > Usage and billing.

## After a run (how to read it)

Artifact `gemini-paid-api-report` (kept 14 days; uploaded even when the run fails):

- `sheets/`: every generated sheet exactly as the API returned it, one file per try
- `panels_before_upscale/`: each panel after slicing, before the upscaler
- `upscaled/`: each panel after the upscaler (JPEG quality 95; the lossless PNGs are in the flow-images artifact)
- the exact prompt of each sheet, `report.txt` and `report.json` (tokens, cost, sheet shapes, slicer and upscaler events)

In batch mode the same debug files are saved on Drive under `<record>/report` and the batch is checked by the Gemini Check workflow. Grade the pictures at full size, one at a time (open each file; thumbnails hide errors), and name the cause when a panel is wrong (prompt, panel crossing, slicer cut, upscaler). Tell the lessons to the user; write a lesson into the rule files only when the user asks.

## Checks before pushing (on top of the paid checks in `rules_common.md`)

1. image_mode is "gemini_paid" and gemini_mode, gemini_grid, gemini_ratio and gemini_size are written as the user asked (gemini_mode always from the user's own answer).
2. Every returning figure's look is pasted in the same words in every scene, including scenes that fall in different sheets.
3. No scene needs a subject to cross the edge of its panel.
4. No key from another provider (cf_looks, reference_sheets, flow_cloud, negative) is in the package.
5. The reply says how many sheets and requests the package makes (scenes divided by panels per sheet, rounded up) and which gemini_mode it uses.
