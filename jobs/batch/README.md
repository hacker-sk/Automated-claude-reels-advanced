# Bulk reels (for Claude and for you)

When the user says "bulk create packages from scripts 6, 7, 8..." (or "make reels from all pending scripts"):

1. Read `pipeline/qwen_settings.json` and say which mode (toon / quality / fast) is set. Switch it first, with a `[skip ci]` commit, only if the user names another mode.
2. Pick the scripts from `reels/queue/<id>.json` (status `pending`). "Script 6" means the 6th pending script counted from the NEWEST `created_at` unless the user says otherwise; list the titles you picked in the reply.
3. Write one package per script, exactly like `jobs/package.json` (same `_instructions` rules, same keys, `image_mode` = `cloudflare`), but WITHOUT the `_instructions` key (it stays only in `jobs/package.json`). Do not add `publish_at`.
4. Name them `jobs/batch/01-<short-latin-slug>.json`, `02-...`, in the order the user wants them posted.
5. Push ALL packages in ONE commit (no `[skip ci]`). That one push starts ONE run of **Shorts Batch** (`.github/workflows/shorts_batch.yml`).
6. Mark every used script `made` in a separate commit ending with `[skip ci]`.

What happens next:

- **Shorts Batch** makes every reel one after another in that single run (no Flow laptop, Qwen on Modal first). Each video goes to Google Drive (`<DRIVE_FOLDER>/videos/<stamp>-<name>.mp4`, deleted after 30 days) and its link is saved in `reels/ready/<stamp>-<name>.json`. Nothing is posted. Finished packages move to `jobs/batch_done/`, failed ones to `jobs/batch_failed/`.
- Only one batch runs at a time. Packages pushed while a batch runs are picked up by the SAME run (it pulls main before each reel), so no second container is started; the queued run then ends in seconds.
- **Reel Scheduler** (`.github/workflows/reel_scheduler.yml`, every hour) posts the oldest ready reel to Buffer (YouTube, Instagram, Facebook) with Buffer's post time = now + 1 minute, at most one every `REEL_GAP_HOURS` (default 2), never from 22:00 to 07:00 India time. Posted reels move to `reels/posted/`, a reel Buffer refused 3 times to `reels/post_failed/`. Schedule state: `state/reel_schedule.json`.
- Post the next reel at once: Actions > Reel Scheduler > Run workflow > tick "post now".
- Settings (repository variables, all optional): `REEL_GAP_HOURS` (2), `REEL_QUIET_START` (22), `REEL_QUIET_END` (7), `BATCH_BUDGET_MIN` (300; a batch longer than that continues in a new run by itself).

One reel right now (old way, posts at once): push `jobs/package.json`.
