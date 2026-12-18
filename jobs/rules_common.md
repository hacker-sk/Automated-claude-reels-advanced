# Rules for EVERY Hindi Shorts package (read first, every time)

This file holds only the rules that apply to every package, whatever makes the pictures. Picture writing rules are in `rules_pictures.md`; what is different for each image provider is in that provider's own file (see the routing note in the `_instructions` key of `package.json`).

Never write into these files anything about one story, one run or one scene, and never a one-off request from chat (a custom length, scene count, style, mode, song or prompt) or a lesson with story names or scene numbers: those apply to that package only. Change a rule file only when the user asks to change the rules, and then write the rule in general words; the history is in git. Where the docstring at the top of `pipeline/package.py` or any other doc differs, these files win; the renderer logic is documented at the top of `pipeline/image_fields.py`, `pipeline/image_mode.py`, `pipeline/qwen_modal.py` and `pipeline/gemini_grid.py`. There are no progress or notes files in this repo, so do not look for or write any.

## READ FIRST

`jobs/package.json` is rewritten for every new reel, so any story, scenes or prompts that sit below its `_instructions` key belong to an OLD reel. Before writing a package, read this file, `rules_pictures.md` and the provider file once, from the first line to the last, and then follow every rule, limit and guideline in them exactly, one by one, every time. Never build a new package by copying or imitating how an earlier package, its prompts, its scene length or its style were written: the old story is no guide, and the rules are the only guide, together with what the user asks for in the current chat for this package.

## PACKAGE FIELDS

Required: title, description, mood (motivational | emotional | neutral), scenes.

Optional: hashtags, tags, hook (string or {line, focus}), art_style (label only, always "storybook"), voice_style (always write it, see VOICE STYLE), random_bg, bgm, bgm_profile (always write it, see BGM SYSTEM), bgm_song, image_defaults, image_mode (always write it), and the settings keys of the provider (for example gemini_grid, gemini_ratio, gemini_size, gemini_mode for gemini_paid, or flow_cloud for flow_cloud; each provider file lists its own).

Which keys a provider takes or refuses (reference_sheets, refs, ref_note, cf, cf_looks) is written in that provider's file. Any other key (for example _character_bible or _storyboard) is ignored by the renderer, so do not write one: there is no character bible; the look of a returning character, place or object is decided in chat while building the package and is written only inside the scene prompts. Keep the `_instructions` key at the top of every new package.

## VOICE STYLE

The Hindi voice is the Gemini prebuilt voice Sadachbia (VOICE_NAME in `pipeline/voice_patch.py`). The renderer always sends a fixed voice description first (smooth clear Indian male, early 30s, native Hindi accent, lower-middle baritone, close-mic, loud) and then the package's voice_style after it.

In EVERY package write voice_style as a paragraph of 2 to 3 lines (about 40 to 70 words) that guides the voice how to sound for THIS script: the overall emotion and tone of the story, the pace, where the voice should soften, lift, slow down or hold a pause (the hook, the turning point, the last line), and how to deliver the ending (for example a send-to-that-person line). Write delivery guidance only: never repeat the voice description (age, accent, timbre, loudness), never write a one-line tag such as 'warm and calm', never copy the same paragraph into two packages, and never leave voice_style out (the generic default style is only a fallback for packages that bring none).

Example for a patience story: 'Narrate like a calm village elder telling a story at dusk: a steady, unhurried pace with gentle warmth through the farmer's long months of waiting, letting the tiredness show in a softer, slower tone. Lift the voice with quiet joy at the sprout, then close the last line slowly and hopefully, with a soft pause before the send-to-that-person line.'

## BGM SYSTEM

The background song is chosen by the renderer, never by Claude from memory. `music_picker.py` ranks EVERY song in `music_hindi/music_library.json` against the story and the best one is used; the top 5 and their scores are printed in the render log. Claude's only job is to describe the KIND of song the story needs, with the package key bgm_profile: {"tags": ["emotional_story", "hope"], "energy": 2}.

- TAGS: 2 to 4 from this fixed list, most important first: sad, emotional_story, reflective, thought_provoking, society_truth, love_story, sweet_romance, friendship, separation, spiritual, motivational, hope, wisdom, fact, nostalgia, self_love, intense. Choose them by what the story FEELS like at its peak and at its last line, not by its topic or a genre label: any song can win any story it fits.
- Examples: a loss that ends in acceptance = emotional_story, hope; a hard truth about people = society_truth, thought_provoking, reflective; a quote or golden advice = wisdom, reflective, hope; a lover's story = love_story, separation (or love_story, sweet_romance); a friendship story = friendship, nostalgia; a fact or explainer = fact, thought_provoking; a loud motivating story = motivational, hope, intense.
- ENERGY: 1 very calm, 2 soft, 3 medium, 4 strong, 5 powerful (sad, separation, reflective stories 1 to 2; hope, friendship, sweet romance 3; motivational 4; intense 4 to 5).
- Always write bgm_profile in every package. The mood key is only a weak extra signal.
- bgm_song is optional and forces one song by its file name without .mp3 (example: "kun-faya-kun"); write it ONLY when the user names a song, otherwise leave it out so the ranking decides.
- The ranker also reads title, hook, description, hashtags and every narration line (and matches song motif words in the narration), so keep the wording true to the feeling.
- Never list file names, never write start seconds: songs longer than 90 seconds start 10 to 20 seconds in automatically (per-song start in the library) so the instrumental intro does not fill the reel, and the 1-minute older cuts start at 0. Keep bgm true. If the library or the ranking fails, the old random mood picker takes over, so a video never loses its music. Song details live in `music_hindi/music_library.json`; correct a song there, never in a package.

## NARRATION AND LENGTH

Devanagari only, no Latin letters (English words are written in Devanagari). The story is decided fresh for every package. An idea-only request gets a script of about 45 to 60 seconds (about 150 to 170 spoken words); a request for an N-second reel gets about 2.8 spoken words per second (10 seconds = about 28 words); a script the user supplies is used word for word.

## SCENE PLANNING

There is no fixed number of scenes and no fixed seconds or words per picture, and the aim is high retention, so lean toward MORE pictures rather than fewer.

1. First read the whole script and mark every point where the picture can change: the hook, every new twist, reveal, new character, new place, new key word or turn in meaning, every change of stakes or feeling, and the last line.
2. Then also mark every pointed word or very short phrase that carries weight on its own (an opening phrase, a single item of a list, a contrast word, a number, a punch word, a quick set-up phrase), and every separate idea inside a long sentence.
3. Give each of these its own picture: a list of items can get one picture that shows them all together, and the action or result that follows can get its own separate picture showing what happens to them; a quick opener or a short punchy phrase may have its own picture even at 2 to 3 words. A fast run of such words gets quick, different pictures one after another, varied in shot size and in the part of the place so the quick cuts feel fresh.
4. Only a stretch where nothing changes in meaning, place or feeling shares one picture, and never leave more than about 4 seconds of narration on one picture when it holds a word or phrase that deserves its own. Never split a line into pictures that show the same thing: every picture must show something new the viewer has not just seen.
5. Cut the narration into scenes at these changes, at word, phrase, clause or sentence ends, keeping the script's own words, and keep every scene at least about 0.8 seconds long (about 2 spoken words), because the renderer holds a picture no shorter than that.
6. Before writing any prompt, plan in chat: the beats and key words, the number of scenes, what each picture shows, and what returns (characters, places, objects) so the whole reel is consistent.

## PICTURES: MEANING FIRST, PROGRESSION, CONSISTENCY

The goal is an entertaining reel that gets reach on Instagram, with good-looking pictures that follow the story, not a class or a life lesson.

For every picture first decide what the line REALLY means and what the viewer must understand or feel at that point, then choose one concrete, visible moment that carries that meaning, with real logic behind it. Do not draw the words literally when the literal picture says something else. Example: the line 'water is so soft, yet it cuts iron and cement like butter' means high-pressure water used as a cutting tool, so the picture shows a worker running a water-jet cutting machine, a thin bright jet slicing a thick steel plate or a concrete block with a clean cut edge and spray, and not a stream of water pouring over iron. In the same way a saying, a feeling, a comparison or an idea becomes a concrete moment of the story (a person doing something, a reaction, a place, an object being used), never a stock fist, face or symbol; a symbol or metaphor is added only when it carries the real meaning. Use the narration before and after the line to decide who is there and where. Use a new picture for every twist, reveal, new character and new key word to keep the story rich and moving.

CONSISTENCY: one art style for the whole reel (see ONE ART STYLE in `rules_pictures.md`), the same characters wherever they return, the same places and things wherever they return. Decide each returning character's look (age, body, face features, hair or head-cloth, clothes with one color per garment, one marker such as a cap or a bag) and each returning place's or object's look (material, colors) in chat, and paste the same short description into every scene prompt where it returns, in the same words; if a home is shown as a cement house it is that same cement house every time. Never write 'the same man' or 'as before'. Change a look only when the story itself changes it.

## SCRIPT QUEUE (Speak app)

The intake (`reel_intake/run_intake.py`) saves every scraped script as `reels/queue/<id>.json` with the fields id, status (pending | made), title, created_at and transcript; `_seen.json` is bookkeeping, never a script. 'The latest script' = the pending file with the newest created_at (read the files, do not guess from the names). The transcript starts with 'Speaker 1:' (drop that label) and is used word for word, English words written in Devanagari, cut into scenes by SCENE PLANNING. After the package push mark the script made: update that file's status to made in a commit 'reel queue: mark <first 8 characters of the id> as made [skip ci]' and change nothing else in the file. For many scripts at once see `jobs/batch/README.md`.

## IMAGE MODE: WHO MAKES THE PICTURES

Write "image_mode" in every package. The value picks who makes the pictures FIRST, and every picture that maker did not make (failed, blocked, missing) falls down a fallback chain, so a video never loses a picture.

- DEFAULT: "qwen". Write "qwen" unless the user names another mode, and say in the reply which mode the package has.
- "gemini_paid": only when the user asks for the Gemini paid API pictures.
- "cloudflare": only when the user asks for Cloudflare.
- "flow" (Google Flow on the home laptop, called Flow Laptop) or "flow_cloud" (Google Flow in a browser on a GitHub VM, called Flow Cloud): ONLY when the user explicitly asks for Google Flow pictures, and then ask or say which of the two.
- The mode is only this package key: no repository variable changes the mode or the provider order any more (FLOW_IMAGES, FLOW_RUNNER and SHORTS_IMAGE_ORDER were removed), and a missing or unknown value means qwen. Spellings that also work are listed at the top of `pipeline/image_mode.py` and `pipeline/gemini_grid.py`.
- The environment variable IMAGE_MODE, when set, wins over the package key.

The provider files: `rules_qwen_modal.md`, `rules_gemini_paid.md`, `rules_flow_laptop.md`, `rules_flow_cloud.md`, `rules_cloudflare.md`, `rules_free_providers.md`.

Naming: the Gemini paid API (API requests with GEMINI_PAID_API_KEY) is NOT Google Flow (an app). Never call one by the name of the other, in a reply, a log or a rule.

## BUILD AND PUSH

1. Build the whole package in chat, run the AUDIT of `rules_pictures.md` on every scene, then write it into `jobs/package.json` in ONE push of the whole file, with the `_instructions` key copied word for word at the top (the story fields are the only new part).
2. Set image_mode first ("qwen" unless the user names another mode).
3. Pushing this file starts a render and posts to Buffer; once the package is created and has passed the audit, commit it right away to start the run without waiting for approval.
4. Keep the _rerun key as it is. The file holds only _rerun, the `_instructions` key and the one current story; a new package replaces the previous story completely.
5. A commit that only changes the `_instructions` key or the rule files (no new story) carries [skip ci] in its message, so it starts no render and no Buffer post.
