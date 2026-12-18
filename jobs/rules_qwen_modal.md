# Provider: Qwen on Modal (image_mode "qwen", the DEFAULT)

Read `rules_common.md` and `rules_pictures.md` first. This file holds what is specific to the serverless Qwen-Image-2512 model.

Package keys: image_mode "qwen". Do NOT write reference_sheets, refs, ref_note, cf or cf_looks: Qwen takes text only. Chain if Qwen fails for a picture: Qwen, then Cloudflare, then the free providers pollinations and hfspace (see `rules_cloudflare.md` and `rules_free_providers.md` for the fallbacks). Each scene's fields are sent exactly as written, with no molding.

## IMAGE ENGINE AND MODES

Every picture is made by Qwen-Image-2512 on the own Modal server (`pipeline/qwen_modal.py`, provider 'qwenmodal', first in the image order; secrets QWEN_API_URL and QWEN_API_TOKEN). The mode is the value of "mode" in `pipeline/qwen_settings.json` (toon | quality | balanced | fast; its "modes" object holds the exact settings).

- TOON (the DEFAULT): style LoRA Toon-Tacular (0.8) + Lightning LoRA, 8 steps, guidance 1.0, about 7 seconds per picture; the code adds the trigger word t00n in front of the prompt; the look is a clean, bold, colorful 2D cartoon; its weak points are busy backgrounds, small faces and anatomy (hands, crossed limbs), so TOON pictures are made clean and bold, not crowded.
- QUALITY: no LoRA, 30 steps, guidance 4.0, about 48 seconds per picture; the richest detail; the style comes only from the style sentence; a negative prompt works.
- BALANCED (untested): no LoRA, 20 steps, guidance 3.5, uses the QUALITY rules.
- FAST: Lightning LoRA alone, 8 steps, guidance 1.0, about 7 seconds per picture; no style LoRA, so the style comes only from the style sentence; it has its own FAST MODE RULES below.

Unless the user names a mode, write for the mode that is set in `pipeline/qwen_settings.json`. Never write t00n or any other trigger word yourself. Guidance 1.0 (TOON and FAST) means a negative prompt does nothing, so the WORDING of the prompt is the only control there; negatives work only in QUALITY and BALANCED. Qwen reads plain-English prose well and follows counts, left and right, depth, poses, expressions, materials and light.

A Lightning LoRA works only at guidance 1.0 and at most 12 steps; the code forces that in every mode that has a LoRA, so a wrong value in qwen_settings.json cannot fail a picture; the seed is random for every picture and is saved in the debug json.

## NEGATIVE FIELD (QUALITY and BALANCED only)

image_defaults.negative (the whole package) and image.negative (one scene) hold a comma list of nouns and adjectives that must NOT appear, never a sentence and never the words no, not or without. The renderer sends it ONLY when there is no LoRA and guidance is above 1.0, joined with the mode's generic list of malformations from `pipeline/qwen_settings.json`, and it replaces the API's built-in default; in TOON and FAST it is ignored. Use it for the drift a story is prone to, for example 'chibi, oversized head, short stubby limbs, obese body' for a cast of normal build, 'modern clothes, power lines' for a period story, 'extra people' for a small cast; NEVER put a trait in the negative that any scene of the story needs, and keep it under about 300 characters.

## MODE SWITCHING

THE MODE LIVES in `pipeline/qwen_settings.json`, the key "mode" (toon | quality | balanced | fast). It STAYS until someone changes it: every run reads the file from the commit it starts on, so the mode in the file is the mode of the next reel and of every one after it. Runs are queued one after the other (concurrency group hindi-shorts, nothing is cancelled) and each uses the mode file of its own commit, so a second package can be pushed while the first one renders.

BEFORE WRITING A PACKAGE read `pipeline/qwen_settings.json`, say in the reply which mode is set, and write the package for that mode (see the MODE GUIDE below and, for FAST, the FAST MODE RULES); when the user names another mode, switch the file first.

TO SWITCH change only the value of "mode" (keep every other line as it is) in a commit whose message ends with [skip ci] (it starts no run) and push it BEFORE the package commit so the run picks it up. After switching say plainly that the mode stays set for later runs and that "toon" brings the default back.

WHAT THE USER'S WORDS MEAN: 'style LoRA off', 'Toon LoRA off', 'no toon style' = fast (Lightning stays on); 'LoRA off', 'all LoRA off', 'no LoRA', 'best quality', 'richest' = quality (this drops Lightning too, so it is slow); 'fast', 'quick', 'cheap' = fast; 'toon', 'cartoon' = toon; 'Lightning off' is not a mode of its own. 'Laura', 'lora', 'lora tune' and 'style' can be the same LoRA word spoken aloud. When the user only says 'LoRA off' and it is not clear which, ask which one when you can, otherwise say which mode you took and how to change it. QUALITY and BALANCED are UNTESTED.

In any mode, if the make log shows a 'cloudflare' line for a scene instead of '[qwenmodal] made a picture (mode ...)', the Qwen provider failed for it and the fallback made that picture.

## MODE GUIDE (figures, background and text length per mode; the art style is the same in every mode)

How many figures a picture needs is decided by the story: one person alone (loneliness, thinking), two people (a relationship, a talk, a quarrel), three (a family), more only rarely. Count the cast at the start of characters by number and kind only ('Exactly two figures and one object.', never the names of the objects) so no stray person is invented; main figures get a full look, secondary figures one short clause ('a tea-stall owner in a white vest pouring tea').

- TOON: 1 to 3 figures (a far group only as simple silhouettes), main figures big enough that their faces stay clean, a background of 3 to 5 clearly named large elements in three layers, each with its material and color, and at most 2 small lived-in details (a busy background breaks in Toon), flat saturated color fills with soft shading, one named light source with a warm and cool contrast, simple clothing with one color per garment and at most one patch or pattern; text length 1000 to 1900 characters.
- QUALITY and BALANCED: the full richness: up to 6 figures only when the story needs them (a family, a village, a queue, a market), 6 to 10 named objects with material and texture, small lived-in details, light beams, haze and a warm and cool contrast; text length 1600 to 3200 characters.
- FAST: follow the FAST MODE RULES (1 to 4 figures, 5 to 8 named objects as large simple shapes, the important detail large and the small details grouped; text length 1100 to 2000 characters, up to 2500 when two full figures need their whole look).
- HARD CAP: 3500 characters for a scene in any mode (the parser stops the run above it; nothing is cut), and never over 2500 in FAST. Never pad: every sentence names something the viewer can see.
- Typical field sizes: framing 80 to 160, characters 200 to 800, action 180 to 650 (it also introduces the objects), setting 250 to 900, light 120 to 350, mood 80 to 180; the style sentence adds about 280.
- Build every picture in layers: an optional FOREGROUND of plain ground or floor at the lower edge, or one small scenery item at a far corner (guard 21: never a body part and never anything that can cross a figure's feet or hands), the MIDGROUND subject, and a BACKGROUND that tells the place with soft atmospheric haze; use leading lines, and framing by a doorway edge or a tree trunk at the side of the frame, where they suit the shot (never across a figure).
- FALLBACK TRIMMING: Cloudflare FLUX.2 klein takes at most 2000 characters, so when Qwen fails and Cloudflare makes a picture, the renderer trims the text just before sending (the package itself is never changed): it drops the mood, then shortens the setting and the light, and keeps framing, characters, action and the style sentence; so put what the picture cannot lose (the figures, the body, the pose, the face, the main action) into framing, characters and action, and the supporting scenery into setting, light and mood.
- When the story calls for a feeling, make it readable with eyes, eyebrows, mouth and posture together (FAST has its own feeling rule); a scene does not have to show an emotion.

## FAST MODE RULES

They apply ONLY when `pipeline/qwen_settings.json` says fast; TOON and QUALITY keep their own rules. FAST = Lightning 8-step LoRA alone, guidance 1.0, no style LoRA, so nothing but the text holds the look; left alone it drifts to glossy semi-real pictures and real human faces, and it ignores size and edge words.

1. STYLE CUE FIRST: the code merges the style sentence last, so start the framing field of EVERY scene with the cue sentence 'Hand-drawn 2D storybook cartoon with bold dark ink outlines.' followed by the shot sentence (the cue goes nowhere else); never write the words cinematic, photographic, realistic, painted, luminous, richly detailed or textured backgrounds anywhere in the text.
2. LENGTH: 1100 to 2000 characters in all, never over 2500 (two full figures may need up to 2500); write every look once; one idea per picture; shorten scenery before you shorten a returning figure (see RENDER FAILURE GUARDS).
3. FIGURES: 1 to 4 figures; never an unnamed crowd (it turns into real faces): leave it out or write 'a square of plain gray paving with one lamp post'; one color per garment, at most 3 garments per figure.
4. FEELING by the posture of the whole body plus one simple face cue (a smile, a frown, an open mouth, eyes looking down); never layered cues such as tired eyes, strained smile, fixed smile, tears, trembling mouth or wrinkles.
5. SIZE AND PLACE by depth layer: a figure who must look small or unseen goes far back in the BACKGROUND layer ('far back in the right corner beside a lamp post, a small figure') and the front layer belongs to the others; a figure who must be seen is large in the foreground; never 'small at the edge'.
6. FRAMING AND ACTION MUST AGREE: a figure seen from behind has no visible face (show the feeling by the slumped back); write 'seen from the side' when a sad mouth must show.
7. WHEN A DETAIL MATTERS TO THE STORY, WRITE IT AS AN ARRANGEMENT, not a state: 'soaked' or 'empty' is ignored, so write who stands outside the umbrella's edge, who holds the candle stub, a cart whose flat wooden bed lies fully in view beside a limp flat bag.
8. MOOD field: optional; if written, one short visual line, never an abstract feeling word.

## AFTER A RUN

The artifacts qwen-pictures (a folder per reel with scene-NN.png and a json holding the prompt, negative_prompt, mode, steps, guidance and seed; the folder live holds pictures the renderer made itself), run-debug-sheets and run-debug-scenes (sent_text = the text really sent, after any trimming) and the make log (one '[qwenmodal] made a picture (mode ..., negative yes/no ...)' line per scene, or the reason a scene fell back to another provider; a 'cloudflare prompt trimmed' line means the fallback shortened the text) are how a run is graded.

Grade every picture at full size, one at a time (open each file; a contact sheet or thumbnails hide extra hands, sunk feet and doubled objects), and for each picture count the hands, arms and legs, check that both feet stand on a surface, count each named object, look for writing, stubble and a second person, and compare the pictures of a returning figure with each other. Grade each picture right, partly or wrong and name the cause (does not fit the story, missed the real meaning, inconsistent character or place, too plain, too crowded, distorted hands or limbs, broken object, small or melted faces, muddy colors, figure drift between scenes, wrong count, text appeared, style too weak, chibi or wrong body, lost scale contrast, fallback provider used). Tell the lessons to the user in the reply; write a lesson into the rule files only when the user asks, as a general rule without story names or scene numbers. To compare modes ask the user to change "mode" in `pipeline/qwen_settings.json` between toon, quality, balanced and fast and rerun one package.
