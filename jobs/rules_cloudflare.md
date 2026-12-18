# Provider: Cloudflare FLUX.2 klein (image_mode "cloudflare")

Read `rules_common.md` and `rules_pictures.md` first. Use "cloudflare" ONLY when the user asks for Cloudflare. Chain: Cloudflare, then the free providers pollinations and hfspace (Qwen is not used). The fields are sent exactly as written (only the 'cf' key is removed). Spellings that also work: cf, klein, flux.

Cloudflare is also the first fallback when Qwen or a Flow setup fails for a picture; then the text is trimmed or molded automatically (see `rules_qwen_modal.md`, FALLBACK TRIMMING, and `rules_flow_laptop.md`, the molder).

The rules below come from the Cloudflare mode rules of `jobs/package.json` as of 2026-12-09 (git commit 17fe49a, when Cloudflare was the main provider), without the lists of graded runs and scene numbers. See the OPEN POINTS at the bottom before writing a Cloudflare package.

## The model

Every picture is made by Cloudflare FLUX.2 [klein] 4B (@cf/black-forest-labs/flux-2-klein-4b). It is small and distilled: one plain-English text per picture, no negative prompt, at most 2000 characters, and it does NOT reliably obey counts, exclusions, small details or spatial relations between two objects: whatever the text leaves open it invents (an extra person, grey metal pots, a crack on the wrong pot). It does well with ONE focal subject, ONE action, ONE place and a clear light source. Pictures that asked for two similar objects in a balance or a tilt came out wrong. It weighs what comes first most: subject and action first, art style last. Write flowing prose, not tags. Lighting changes the picture most: say source, direction, quality and warm versus cool.

The model gives a reference picture more weight than the written text: a sheet's pose, props, layout and even costume beat the written action. So the fix is to put less into the references and to ask for less per picture, not to add words.

## Fields and length

- Fields per scene (the image object), merged in this order, one sentence each: framing, characters, action, setting, light, mood, then the style once from image_defaults (the ART STYLE ONLY: medium, paper, lines, shading, palette; it never mentions characters or faces; never write 'notebook' or 'sketchbook page' in it: a spiral binding or page margin grew).
- LENGTH: what is sent (reference note + merged text) is at most 2000 characters, aim for 1100 to 1700. The note costs about 100 to 450 characters depending on the number of references. Nothing is cut for you: a longer scene stops the run.
- Describe every figure and every recurring object in the characters field of the scenes where it appears.

## Look and wording

- STICKMAN LOOK (v9 look, see OPEN POINT 1): every figure is a pictogram: a smooth blank white round head, two dot eyes, thin curved eyebrow lines, one small mouth line that carries the emotion, thin ink limbs. Identity goes on what the model keeps flat: head-cloth, turban or crown color and shape, kurta and dhoti colors, height, body roundness, one held prop. Never describe face details that make a figure human (spectacles, beard, mustache, nose, ears, hair, cheeks, wrinkles, thick eyebrows). A character sheet itself must be a pictogram: hands as small round mitts, feet as small round ovals, every garment a flat solid color and EVERY garment named in the look. Name the color of every body part too: hands and feet 'white'.
- MOUTH WORDS: only 'a small curved smile line', 'a small round O', 'a flat line', 'a small downturned line'. Never laughing, grinning, shouting, open mouth, teeth, wide smile, joyful, delight or greed: they grew cheeks, teeth, hair and a child's proportions; show joy, greed and fear with posture (arms, lean, head tilt) and with what the hands hold.
- SIZE: a figure drawn small ('kneeling small') or called 'shorter' turned human or child-sized. Keep every figure at least two thirds of the frame height, and in a two-shot give the height ratio once ('the spirit one head taller than Shyamu'); never write 'small' or 'shorter' for a figure.
- PASTE EVERY LOOK EVERY TIME: every recurring character AND every recurring object gets its full look in the same words each time it appears in characters or action, even when its sheet is attached. A bare name ('the pot', 'the axe') was drawn as a grey metal pot. Use the sheet's label exactly ('the golden axe'): the renderer finds the sheets a scene needs by those names.
- ONE RELATION PER PICTURE: one subject doing one thing. No balance, tilt, 'left end and right end', 'same height' or 'higher than'. Two similar objects in one picture blend: show them one per picture, or make them differ strongly in color and material and keep them apart. Never more than two similar objects in one picture. A flying object drew a ghost second copy in the water: show a mid-air object against the sky with the water far below, or show only its result, and let the narration carry the throw. A held object is held in one hand or two hands, and sits in front of the body.
- COLORS: light words must never recolor a named part ('cool shade' turned a terracotta pot grey); say that warm light falls on the object and cool light falls on the ground behind. Avoid effects that bend physics (a dome of water over a pot became a glass dome).
- CAMERA: reference sheets are front views and the model copies the pose of what it sees, so 'from behind' or 'in profile' came out front-facing. Show every FIGURE in front view only: a walking figure walks toward the viewer, a sitting figure sits facing the viewer; no back shots, no profile, no three-quarter view for a figure. (Action poses in three-quarter view came out as human children with hair, noses, cheeks and shoes.)
- CAST: characters starts with the cast as a count in words ('Exactly two figures: ...', 'One figure and one object: ...'), then each figure with its look, where it stands, how big it is. A count is a request, not a guarantee, so stage every figure with its own pose and own spot, and fill the rest of the frame with real objects to draw, which leaves no room for invented people. Only the characters present and alive at that beat are in the picture. No crowd, no bystanders, no child, no companion. A scene without a character has no figure words at all.
- ONE FROZEN MOMENT: a picture cannot show a change. Choose the single moment and let the narration carry the change. LITERAL OBJECTS, NO FLOATING SYMBOLS: a bulb above a head, a halo, a glow shaped around a person became extra people or wrong objects. Show an idea with a real object a figure holds or that sits on the ground; glow is warm light falling on water, ground and objects. 'Rim light around his shoulders' drew a yellow outline aura around the whole figure: write 'warm light from behind falls on the grass and the water beside him'.
- Direct wording in positive words: say what is visible. Never write no, not, never or without inside an image field. Never ask for words, letters, signs or logos. Soften only what is really graphic; show a hard beat by what is left behind.
- TWO FIGURES AND A BRIGHT OBJECT: when one figure holds or offers a bright, saturated object, do NOT put both figures in the picture. Make ONE figure per picture: the holder alone with the object, or the reactor alone with only a glint or a patch of golden light beside him. The narration carries the exchange. Two figures stay fine when neither holds a bright object; then write each figure in its OWN sentence that starts with its side ('On the left, ...' then 'On the right, ...'), the height ratio once, and the object in a sentence of its own.
- HUMAN DRIFT: a figure must stay a pictogram in every picture. Front view only, standing or sitting facing the viewer, at least two thirds of the frame height; write 'a bare white round head under the head-cloth' (hair appeared under a turban when the text left it open), mitts and ovals for hands and feet, and the same four mouth words. A busy, detailed place makes the figure human: keep the setting sentence to two or three real objects around a figure in a close or medium shot. COSTUME COLORS: a pale garment takes on the color of the place, so give every figure garments that differ from the place's dominant color and name a pale garment as 'ivory-white'; a saturated garment holds its color best.
- MID-AIR OBJECT: never put a figure and a thrown or falling object in the same picture (the axe landed on the head). Make the object picture alone against the sky, or the figure picture alone with empty hands.
- SHOT VARIETY: change the shot size at least every second picture (close on hands or an object, wide establishing, low angle, raised angle) and change the part of the location with it. Never repeat the same framing sentence in two pictures in a row.

## References (reference_sheets, refs, FLUX.2 klein)

One text field and up to 4 images (input_image_0 .. input_image_3, each under 512 px). A reference has no text of its own, so the renderer BUILDS the note itself from the description each sheet carries (kind, label, take) and puts it in front of the scene text; the scene text then says what is new: pose, action, place, light. Do not write a ref_note. The model copies everything a reference shows (pose, props, layout, background, number of figures, style) unless told to take only one thing, and a note that says 'take only' does not stop it. With several figure references it also mixes costumes (identity blending).

- STEP 1, plan the sheets before the scenes: reference_sheets holds ONE subject per sheet: every recurring character, animal, key object and recurring place. Never a group, lineup or row sheet (not attached). Sheet fields are the same as a scene's (framing, characters, action, setting, mood, style from defaults) plus kind (character | animal | object | place), label (a noun phrase that the scene texts reuse word for word: 'the golden axe'), take (what to take from it) and optional aka (other names, comma separated).
- CHARACTER SHEET: full body, front view, plain empty cream background with one soft ground shadow, the pictogram look, and the SAME neutral pose for every character: both arms hanging straight down, feet together, mouth a small curved line, nothing held (a sheet pose is copied into scenes).
- OBJECT SHEET: one object, side view, upright, plain background.
- PLACE SHEET: colors, plants, trees, water and light, with no figures and NO prop a figure or object can sit or stand on (no stump, rock, well, pot, logs) and no strong composition (a sheet with a stump and a rock had its layout copied into nearly every scene). Make two or three VIEWS of a main location and list the one that fits the shot. A prop the story needs is named in the scene text, not drawn on the sheet. Sheets no scene uses are not made.
- STEP 2, refs per scene (identity blending grows with the reference count): (a) at most 2 figure sheets in one picture; (b) with 3 or more subject refs (figures plus objects) list NO place sheet: the setting sentence carries the place; (c) a close shot lists no place sheet; (d) 2 figures + the place is fine (3 refs), 1 figure + 1 object + the place is fine (3 refs); (e) 2 figures + 1 key object (3 refs, no place) is fine only when no figure holds a bright or saturated object; a picture that needs more is split into two shots. The renderer also attaches any character, animal or object sheet whose label or aka appears in the characters or action text (places are never auto-attached), and when more than 4 are wanted it keeps a listed place before the subjects. Do not list a sheet whose subject the text does not name.
- STEP 3, earlier scene pictures: 'scene:N' works only when N is the scene right before this one (same cast and camera continuing), because the model copies the whole earlier picture. Add what to take after a bar without commas: 'scene:8|the tree trunk and the light'. To reuse a place later, make it a place sheet instead.
- The scene text still describes every figure, object and the whole place in full: a sheet that failed or a provider without references makes the picture from the text alone, and it must still come out right.

## STORYBOARD CHECK before pushing, for every scene

1. who and what must be visible, counted, at most two similar objects;
2. does the text leave room for an invented person;
3. any floating symbol, rim-light outline, change over time, balance or tilt of two objects, mid-air object over water;
4. every recurring subject pasted with its full look and its exact label; refs by the budget in STEP 2;
5. any human face detail, any mouth word outside the allowed four, 'small' or 'shorter' for a figure;
6. rich real background written in the setting sentence and a named light source that keeps object colors;
7. one action;
8. front view for every figure, each at least two thirds of the frame height;
9. positive words only;
10. under 2000 characters with the note;
11. shot variety;
12. no two figures when one holds a bright object, no figure in the same picture as a mid-air object, every garment a color that differs from the place's dominant color.

## After a run

The artifacts run-debug-sheets and run-debug-scenes hold every sheet and scene picture with a json each. Per scene the json lists refs_requested, refs_auto_added, refs_dropped (with the reason), refs_detail, ref_warnings (a sheet named in the text but not attached) and sent_text. Grade each scene right, partly or wrong, name the cause (references blended, reference copied, text ignored, human face, wrong count, pose) and tell the lessons to the user; write a lesson into these files only when the user asks.

## OPEN POINTS (ask the user once, then write the answer here)

1. LOOK: the rules above are the v9 pictogram look. The current rule is ONE storybook art style for every provider, so the pictogram look, the four mouth words and the front-view-only rule fight with `rules_pictures.md` (face features, skin tone, side views). Until the user decides, write a Cloudflare package in the storybook style of `rules_pictures.md` and use from this file only the length limit, the one-action and one-relation rules, the colour and mid-air rules and the references rules.
2. KEYS: the package rules say not to write reference_sheets, refs or cf_looks (Qwen takes text only); the reference system above is only needed when the user wants Cloudflare pictures with references.
3. The bulk reel README (`jobs/batch/README.md`) says batch packages use image_mode "cloudflare" while also describing Qwen on Modal first and the Qwen modes. Confirm which provider batch packages should use.
