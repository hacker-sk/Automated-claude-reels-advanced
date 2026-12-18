# stickman-renderer
Renders Stickman Shorts videos on GitHub Actions

## For Claude: read this before any reel / video package task

0. FIRST settle the image provider: there is NO default provider. Use the provider the user named in the very first command; if it names none, ask which one (and the one setting it needs) before doing anything else. See PROVIDER CHOICE in `jobs/rules_common.md`.
1. Before writing a Hindi shorts package, read the `_instructions` key at the top of `jobs/package.json`: it is a short routing note that says which rule files in `jobs/` to read. Read `jobs/rules_common.md` and the ONE provider file of the package's image_mode (`rules_qwen_modal.md`, `rules_gemini_paid.md`, `rules_flow_laptop.md`, `rules_flow_cloud.md`, `rules_cloudflare.md`; the free providers pollinations and hfspace are covered by `rules_cloudflare.md`), and the docstring at the top of `pipeline/package.py` (fields; where it differs, the rule files win). The picture rules and render failure guards for the weak models are inside `rules_qwen_modal.md` and `rules_cloudflare.md`; the paid providers (Gemini paid API, Flow) use the plain prompt rules of `rules_common.md`. Do NOT read `progress/PACKAGE_FORMAT.md`: it is retired and no longer used.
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
| `"cloud"` (the workflow falls back to this when the key is missing, empty or not understood; never rely on that, always write the value the user chose) | Flow Cloud: Google Flow in a browser on a GitHub VM | `flow_cloud` | Flow Cloud Login Refresh |
| `"laptop"` | Flow Laptop: Google Flow in the signed-in Chrome on the home laptop (self-hosted runner) | `flow` | Flow Manual Login |

Rules for writing the key:

1. The user chooses cloud or laptop in the first command. When the first command names neither, ask which one before writing the package (PROVIDER CHOICE in `jobs/rules_common.md`) and always write the key the user chose.
2. Spellings that also work: laptop = `laptop`, `flow_laptop`, `flow`, `home`; cloud = `cloud`, `flow_cloud`, `vm`, `github`. Any other value falls back to cloud with a warning in the run log.
3. The package is the ONLY place that picks the mode. There is no run input, no repository variable and no environment flag that changes it, and the Flow settings of both jobs (aspect, model, batch size, pauses) are fixed in `long_landscape.yml` / `run_long_laptop.js` / `run_long_cloud.js`, not read from repository variables.
4. Both modes use the SAME engine and the SAME Google Drive folder (`<DRIVE_FOLDER or FlowBatch>/long-<package id>`). The package id is the hash of the package WITHOUT its `image_mode` key, so switching the key between `"cloud"` and `"laptop"` and re-running keeps the same id: every image already on Drive is copied back first and only the missing ones are made, in whichever mode the key now says. The make job joins the images of both modes. (Write the key BEFORE the first run: a package that had no `image_mode` key at all has an id made from the whole file, so adding the key later starts a new set.) Both modes need the repository secret `RCLONE_CONF`.
5. Batches: Flow Laptop makes 26 images per batch with a random 1.5-2.5 minute pause; Flow Cloud makes 20 per batch with a random 2-6 minute pause. The last batch makes whatever is left (e.g. 7). All batches of a pass use the same Flow session and the same Flow tab; Flow is reloaded only after the 5 "unusual activity" retries inside the session are used up, and the next pass (pass 2) starts a fresh browser and makes only the missing images.
6. Browser warm-up: in every wait (the pause between batches, the "unusual activity" retry waits, the wait before an extra attempt) the browser opens random image / art / design sites in a temporary tab, moves the mouse, scrolls and clicks a plain link, then comes back to the Flow tab and carries on (`flow-batch/pause_browse.js`). Both modes.
7. `image_mode` is read by the `prepare` job and passed to the Flow jobs as an output. It is never copied into the scene prompts.
