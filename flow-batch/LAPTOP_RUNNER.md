# Running the Flow workflows on the home laptop

Why: GitHub-hosted runners use a fresh datacentre VM and Playwright's Chromium, which Google rejects ("failed to generate" / "unusual activity"). The home laptop uses the real Google Chrome, the home IP and one signed-in profile.

## Split of the work
- **Laptop (self-hosted runner):** only the Flow image generation, in real Chrome (off-screen by default).
- **Google Drive:** the hand-over. The laptop uploads the images, checks the copy, then deletes them from the laptop.
- **GitHub-hosted runners:** everything else - voiceover, word timing, video assembly, publishing (`Hindi Shorts` workflow).

## One-time laptop setup (Windows)
1. Install Node.js LTS, **Git for Windows** and **Google Chrome**.
2. Power Options: sleep = never (plugged in); lid close = Do nothing. Stay signed in to Windows.
3. Keep the repo **private**.
4. Repo > Settings > Actions > Runners > New self-hosted runner > Windows, run `config.cmd`, then start it with `run.cmd`.
5. Run **Flow Manual Login** once, sign in, add ZAPI FLOW from the Web Store.

## One-time Google Drive setup (rclone)
1. On the laptop: `winget install Rclone.Rclone`, open a NEW terminal.
2. `rclone config` -> `n` (new remote) -> name: `gdrive` -> storage: `drive` -> client_id and client_secret: leave empty -> scope: `1` (full access) -> service_account_file: empty -> advanced config: `n` -> auto config: `y` (a browser opens: sign in with the Google account whose Drive should get the images, Allow) -> shared drive: `n` -> `y` to keep -> `q`.
3. `rclone lsd gdrive:` must list your Drive folders.
4. `rclone config file` shows where rclone.conf is. Open it in Notepad and copy ALL of it.
5. GitHub repo > Settings > Secrets and variables > Actions > New repository secret: name `RCLONE_CONF`, value = the copied text.
6. Optional: a repository **variable** `DRIVE_FOLDER` (default `FlowBatch`).

The secret holds a Drive login: never paste it anywhere else.

## Where things end up
- Flow Batch Images: `Drive > FlowBatch > <date-time>`.
- Hindi Shorts: `Drive > FlowBatch > shorts-<run id>`; the make job downloads them from there.
- Nothing is saved in your own Downloads folder: each Flow step uses a private home folder inside the runner folder.
- Local images are deleted only when `rclone check` confirmed every file on Drive. Otherwise they stay and the run artifact is used.

## Variables
- `FLOW_RUNNER` = `cloud` puts Hindi Shorts back on the old GitHub-hosted Flow job (default: laptop).
- `FLOW_WINDOW` = `visible` to watch the laptop run (default `hidden`).
- `FLOW_MODEL`, `FLOW_ASPECT` as before.

## Not moved yet
`long_landscape.yml` still runs its Flow job on GitHub-hosted runners.
