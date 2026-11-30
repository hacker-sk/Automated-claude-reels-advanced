# Running the Flow workflows on the home laptop (branch `laptop-runner`)

Why: GitHub-hosted runners use a fresh datacentre VM every run, which Google answers with "unusual activity". A self-hosted runner on the home laptop gives Google the same home IP and the same browser profile every time.

## One-time laptop setup (Windows)
1. Install Node.js LTS and **Git for Windows** (the workflows use Git Bash). Install **rclone** (`winget install Rclone.Rclone`) and check `rclone version` works in a new terminal.
2. Power Options: sleep = never (plugged in); "When I close the lid" = Do nothing. Keep the laptop plugged in and signed in (a locked screen is fine, signed out is not).
3. Make the repo **private** (never use a self-hosted runner with a public repo).
4. Repo > Settings > Actions > Runners > New self-hosted runner > Windows. Run the shown commands, keep the default labels, then run `svc install` and `svc start`. If the service cannot open a visible window, run `run.cmd` in your signed-in session instead (or put it in Startup).

## First run order
1. Run **Flow Login Refresh** (choose branch `laptop-runner` in "Use workflow from"). It logs in from this laptop and saves the session in the runner folder.
2. Run **Flow Batch Images** from the same branch with a 3-prompt test.
3. If both work, merge the branch (or keep running from it). Nothing on `main` changes until you merge.

## What changed against `main`
- `runs-on: self-hosted`; no xvfb, no apt, no Actions cache for the session (the runner folder keeps it).
- `actions/checkout` uses `clean: false` so `flow-batch/profile`, `session`, `extension`, `node_modules` survive.
- Results of the previous run (`downloads`, `debug`) are deleted before each run.
- The extension is unpacked by `get_extension.js` (pure Node, no unzip needed).
- The run step gets a private empty home folder so `run_flow.js` cannot scan or empty your real Downloads folder.
- The Drive upload writes the rclone config to a temp file and passes `--config`.

## Roll back
Just keep using `main`: it still has the GitHub-hosted version. Delete the branch if you do not want it.

## Not moved yet
`shorts.yml` and `long_landscape.yml` still run their `flow` jobs on GitHub-hosted runners.
