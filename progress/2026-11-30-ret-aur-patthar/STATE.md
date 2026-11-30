# STATE: ret-aur-patthar

- status: in-progress
- format: shorts-hindi
- created: 2026-11-30
- last updated: 2026-11-30
- topic / idea: story "रेत और पत्थर" (sand and stone): a friend's slap is written in sand, his rescue is carved in stone. Theme is forgiveness, the topic of the account's best Instagram reel
- source of script: written by Claude
- art style: Sketchbook Doodle Stickman (same full wording in every image prompt, as in the last packages)
- voice / delivery style: warm, steady storyteller, slight pause before the last two lines
- length target: about 45 seconds
- total scenes / image prompts expected: 12
- image prompts saved so far: 12 / 12

## User instructions for this job
- "Analyze insta reels and create one through GitHub which can go viral this time make story based"
- "Analyze through buffer"
- "Make it using GitHub stickman renderer shorts yml" (so: hacker-sk/stickman-renderer, jobs/package.json, shorts.yml; NOT code-video-shorts)
- Standing rule: once the package is created, commit it right away to start the run, no approval needed

## Checklist
- [x] 1. Plan saved (01_plan.md)
- [x] 2. Script saved (02_script.md)
- [x] 3. Voice / delivery style decided (in 02_script.md and the package voice_style)
- [x] 4. Image prompts saved (03_image_prompts.json, 12 of 12)
- [ ] 5. Final package assembled from the saved files and written once into jobs/package.json (starts the run)
- [ ] 6. Verified, marked done

## Decisions made
- Buffer analysis of ekminute.tv (read 2026-11-30): see 01_plan.md
- A first attempt was started in hacker-sk/code-video-shorts (job 2026-11-30-ret-aur-patthar there) before the user asked for the stickman renderer; it is marked abandoned and never pushed a reel

## Next step
Assemble jobs/package.json from 02_script.md and 03_image_prompts.json (with the _instructions key first) and push it once, then mark this job done.
