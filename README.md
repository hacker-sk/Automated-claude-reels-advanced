# stickman-renderer
Renders Stickman Shorts videos on GitHub Actions

## For Claude: read this before any reel / video package task

1. Before writing a Hindi shorts package, read the `_instructions` key at the top of `jobs/package.json` and the docstring at the top of `pipeline/package.py` (fields and rules; the docstring is the real spec). Do NOT read `progress/PACKAGE_FORMAT.md`: it is retired and no longer used.
2. Build the whole package in chat. Do NOT save progress, drafts, plans or checkpoints in the repo: no job folders, no `STATE.md`, no `INDEX.md`, no `wip(...)` commits.
3. Make ONE commit: write the final package straight into `jobs/package.json` (Hindi shorts) or `jobs/long_package.json` (long landscape). That push starts the render.
4. Never write a half-finished package into those files: a push there starts a real run (and posts/uploads). Push only the complete, final package.
5. To re-run the same long package, change `jobs/rerun.txt` only (see `long_landscape.yml`).

## Long landscape package: image_mode (Flow Cloud or Flow Laptop)

The long landscape package (`jobs/long_package.json`) carries ONE extra top-level key that says where the Flow images are made:

```json
{ "image_mode": "cloud" }
```

| value | where the images are made | job in `long_landscape.yml` | login workflow |
| --- | --- | --- | --- |
| `"cloud"` (DEFAULT, also when the key is missing or empty) | Flow Cloud: Google Flow in a browser on a GitHub VM | `flow_cloud` | Flow Cloud Login Refresh |
| `"laptop"` | Flow Laptop: Google Flow in the signed-in Chrome on the home laptop (self-hosted runner) | `flow` | Flow Manual Login |

Rules for writing the key:

1. Write `"image_mode": "laptop"` ONLY when the user asks for the laptop. In every other case leave the key out (cloud is the default) or write `"cloud"`.
2. Spellings that also work: laptop = `laptop`, `flow_laptop`, `flow`, `home`; cloud = `cloud`, `flow_cloud`, `vm`, `github`. Any other value falls back to cloud with a warning in the run log.
3. The package is the ONLY place that picks the mode. There is no run input, no repository variable and no environment flag that changes it, and the Flow settings of both jobs (aspect, model, batch size, pauses) are fixed in `long_landscape.yml` and no longer read from repository variables.
4. Both modes make every image of the video in Flow only (no other image provider), and both modes keep the browser busy during waits: when Flow shows "unusual activity", during retry waits and during the pause between batches, the browser opens random image / art / design sites in a temporary tab, moves the mouse, scrolls and clicks a plain link, then comes back to the Flow tab and carries on (`flow-batch/pause_browse.js`). Laptop: `run_long_laptop.js`. Cloud: `run_long_cloud.js` and `pause_browse_cloud.js`.
5. `image_mode` is read by the `prepare` job and passed to the Flow jobs as an output. It is never copied into the scene prompts.
