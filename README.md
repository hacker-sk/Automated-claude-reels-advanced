# stickman-renderer
Renders Stickman Shorts videos on GitHub Actions

## For Claude: read this before any reel / video package task

1. Before writing a Hindi shorts package, read the `_instructions` key at the top of `jobs/package.json` and the docstring at the top of `pipeline/package.py` (fields and rules; the docstring is the real spec). Do NOT read `progress/PACKAGE_FORMAT.md`: it is retired and no longer used.
2. Build the whole package in chat. Do NOT save progress, drafts, plans or checkpoints in the repo: no job folders, no `STATE.md`, no `INDEX.md`, no `wip(...)` commits.
3. Make ONE commit: write the final package straight into `jobs/package.json` (Hindi shorts) or `jobs/long_package.json` (long landscape). That push starts the render.
4. Never write a half-finished package into those files: a push there starts a real run (and posts/uploads). Push only the complete, final package.
5. To re-run the same long package, change `jobs/rerun.txt` only (see `long_landscape.yml`).
