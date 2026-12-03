# stickman-renderer
Renders Stickman Shorts videos on GitHub Actions

## For Claude: read this before any reel / video package task

1. Before writing a Hindi shorts package, read `progress/PACKAGE_FORMAT.md` (fields and rules for `jobs/package.json`).
2. Build the whole package in chat. Do NOT save progress, drafts, plans or checkpoints in the repo: no job folders, no `STATE.md`, no `INDEX.md`, no `wip(...)` commits.
3. Make ONE commit: write the final package straight into `jobs/package.json` (Hindi shorts) or `jobs/long_package.json` (long landscape). That push starts the render.
4. Never write a half-finished package into those files: a push there starts a real run (and posts/uploads). For Hindi shorts, push only when the user says so.
5. To re-run the same long package, change `jobs/rerun.txt` only (see `long_landscape.yml`).
