#!/usr/bin/env bash
# Downloads the Camoufox browser only when it is not already in $HOME/.cache/camoufox (the restored actions/cache).
# "npx camoufox-js fetch" asks api.github.com for the release list; on a shared runner IP that call is often rate limited
# and used to kill the whole install step, which made every later step of the job skip (no session, no pass 1, no Drive folder).
# Now: cached browser -> skip; otherwise retry with growing pauses; if it still fails, stop with a clear error.
set -u
CACHE="${HOME}/.cache/camoufox"
if [ -d "$CACHE" ] && [ -n "$(ls -A "$CACHE" 2>/dev/null)" ]; then
  echo "Camoufox browser found in the cache ($CACHE) - no download needed"
  exit 0
fi
export GITHUB_TOKEN="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
for i in 1 2 3 4 5; do
  if npx camoufox-js fetch; then echo "Camoufox browser downloaded (try $i)"; exit 0; fi
  echo "::warning::camoufox-js fetch failed (try $i of 5), waiting before the next try"
  sleep $((i * 30))
done
echo "::error::Could not download the Camoufox browser (GitHub API / download blocked). Re-run the job later."
exit 1
