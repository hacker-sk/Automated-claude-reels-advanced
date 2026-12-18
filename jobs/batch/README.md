# Bulk reels (for Claude and for you)

When the user says "bulk create packages from scripts 6, 7, 8..." (or "make reels from all pending scripts"):

1. Read `pipeline/qwen_settings.json` and say which Qwen mode (toon / quality / fast) is set (see `jobs/rules_qwen_modal.md`, MODE SWITCHING). Switch it first, with a `[skip ci]` commit, only if the user names another mode.
2. Pick the scripts from `reels/queue/<id>.json` (status `pending`). "Script 6" means the 6th pending script counted from the NEWEST `created_at` unless the user says otherwise; list the titles you picked in the reply.
3. BEFORE writing any package, read the rule files named by the `_instructions` key of `jobs/package.json` (a short routing note), once each, from the first line to the last: `jobs/rules_common.md` and the provider file of the `image_mode` the batch packages use (see step 4). They are the one and only rulebook, the same for one reel and for a batch; they stay only there and are never copied into a batch package. Then write every batch package under ALL of their rules, exactly as a single package is written: SCENE PLANNING (more pictures, one for each pointed word or short phrase), MEANING FIRST, the picture rules of the provider file (for Qwen, Cloudflare and the free providers the PROMPT WRITING METHOD, FACE AND BODY LOOK and RENDER FAILURE GUARDS inside that file; for Qwen also the MODE GUIDE and, for fast, the FAST MODE RULES with the cue sentence opening every framing; for the paid providers the plain prompt rules of `rules_common.md`), the light chosen per picture from its own time and place (never one fixed light), voice_style, bgm_profile and the CHECK list of the provider file.
4. Every batch package is one `jobs/package.json`-style story without the `_instructions` key and without `_rerun`, and has the same keys: title, description, mood, hashtags, tags, hook, `art_style` = `storybook`, voice_style, bgm, bgm_profile, `image_mode` = `cloudflare` (as this file has always said; write another image_mode only when the user names it, and then read that provider's file), `image_defaults.style` = the ONE ART STYLE sentence of `jobs/rules_common.md` word for word, and scenes (narration plus image with framing, characters, action, setting, light, mood). Do not add `publish_at`.
5. Build each package on its own: its own cast and places decided for that story, its own scene plan and its own lighting. Never copy the cast, scenes, light or wording of another package of the same batch or of an earlier reel. Check each package against the CHECK list of the provider file (lengths for the set mode, banned words, same words for a returning figure) before pushing.
6. Name them `jobs/batch/01-<short-latin-slug>.json`, `02-...`, in the order the user wants them posted.
7. Push ALL packages in ONE commit (no `[skip ci]`). That one push starts ONE run of **Shorts Batch** (`.github/workflows/shorts_batch.yml`).
8. Mark every used script `made` in a separate commit ending with `[skip ci]`.

What happens next:

- **Shorts Batch** makes every reel one after another in that single run (no Flow laptop, Qwen on Modal first). Each video goes to Google Drive (`<DRIVE_FOLDER>/videos/<stamp>-<name>.mp4`, deleted after 30 days) and its link is saved in `reels/ready/<stamp>-<name>.json`. Nothing is posted. Finished packages move to `jobs/batch_done/`, failed ones to `jobs/batch_failed/`.
- Only one batch runs at a time. Packages pushed while a batch runs are picked up by the SAME run (it pulls main before each reel), so no second container is started; the queued run then ends in seconds.
- **Reel Scheduler** (`.github/workflows/reel_scheduler.yml`, every hour) posts the oldest ready reel to Buffer (YouTube, Instagram, Facebook) with Buffer's post time = now + 1 minute, at most one every `REEL_GAP_HOURS` (default 2), never from 22:00 to 07:00 India time. Posted reels move to `reels/posted/`, a reel Buffer refused 3 times to `reels/post_failed/`. Schedule state: `state/reel_schedule.json`.
- Post the next reel at once: Actions > Reel Scheduler > Run workflow > tick "post now".
- Settings (repository variables, all optional): `REEL_GAP_HOURS` (2), `REEL_QUIET_START` (22), `REEL_QUIET_END` (7), `BATCH_BUDGET_MIN` (300; a batch longer than that continues in a new run by itself).

One reel right now (old way, posts at once): push `jobs/package.json`.
