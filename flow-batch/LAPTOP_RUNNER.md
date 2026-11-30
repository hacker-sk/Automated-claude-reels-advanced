# Running the Flow workflows on the home laptop (branch `laptop-runner`)

Why: GitHub-hosted runners use a fresh datacentre VM every run, which Google answers with "unusual activity". A self-hosted runner on the home laptop gives Google the same home IP and the same browser profile every time.

## One-time laptop setup (Windows)
1. Install Node.js LTS and **Git for Windows** (the workflows use Git Bash). Install **rclone** (`winget install Rclone.Rclone`) and check `rclone version` works in a new terminal.
2. Power Options: sleep = never (plugged in); "When I close the lid" = Do nothing. Keep the laptop plugged in and signed in (a locked screen is fine, signed out is not).
3. Make the repo **private** (never use a self-hosted runner with a public repo).
4. Repo > Settings > Actions > Runners > New self-hosted runner > Windows. Run `config.cmd` as shown (add `--runasservice` for a background service). A service has no screen, so for the manual sign-in below start the runner with `run.cmd` in your signed-in session instead.

## First run order
1. Run **Flow Manual Login** (choose branch `laptop-runner` in "Use workflow from"). A browser window opens on the laptop: sign in to Google / Flow by hand, finish any check Google asks for (video selfie, phone), and wait for the Flow projects page. The window closes by itself and the session is saved in the runner folder. Needs the runner started with `run.cmd` (the first steps of the job tell you if it is a service).
2. Run **Flow Batch Images** from the same branch with a 3-prompt test.
3. If it works, merge the branch (or keep running from it). `Flow Login Refresh` (automated login) is still there but Google asked it for a video selfie, so prefer the manual sign-in.

## What changed against `main`
- `runs-on: self-hosted`; no xvfb, no apt, no Actions cache for the session (the runner folder keeps it).
- `actions/checkout` uses `clean: false` so `flow-batch/profile`, `session`, `extension`, `node_modules` survive.
- Results of the previous run (`downloads`, `debug`) are deleted before each run.
- The extension is unpacked by `get_extension.js` (pure Node, no unzip needed).
- The run step gets a private empty home folder so `run_flow.js` cannot scan or empty your real Downloads folder.
- The Drive upload writes the rclone config to a temp file and passes `--config`.
- The first step of every job puts Git Bash ahead of the WSL `bash.exe` that Windows ships.
- `manual_login.js` + the `Flow Manual Login` workflow (also on `main`, new files only).
- The nightly schedule of `Flow Batch Images` is paused (commented out) on both `main` and this branch.

## Roll back
Just keep using `main`: it still has the GitHub-hosted version (only the nightly schedule is paused there). Delete the branch if you do not want it.

## Not moved yet
`shorts.yml` and `long_landscape.yml` still run their `flow` jobs on GitHub-hosted runners.
