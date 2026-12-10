#!/usr/bin/env bash
# Makes every package in jobs/batch/ one after another IN THIS ONE RUN (see .github/workflows/shorts_batch.yml).
#   - Order: file name order (01-..., 02-...). Before each reel it pulls main again, so packages pushed while the run is going are
#     made in this same run too, instead of starting a new run (and a new Qwen container).
#   - Each finished reel: package -> jobs/batch_done/, Drive link -> reels/ready/<stamp>-<name>.json, committed and pushed at once,
#     so nothing is lost if the run is stopped later. A failed reel: package -> jobs/batch_failed/, the batch goes on.
#   - Time budget BATCH_BUDGET_MIN (default 300 min): when it is used up, the rest stays in jobs/batch/ and the run starts a new
#     run of itself to finish them.
#   - PICTURES RUN AHEAD: pipeline/qwen_prefetch.py runs in the background for the whole batch and makes the Qwen pictures of every
#     reel without pauses, while this loop voices, times and assembles the reels one by one. The renderer takes the finished pictures
#     from QWEN_CACHE_DIR (or waits for the one being made), so the GPU container never sits idle during video work.
set -uo pipefail
shopt -s nullglob

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"

ORDER="$(printf '%s' "${IMAGE_PROVIDER_ORDER:-}" | tr ',' '\n' | tr -d ' ' | grep -vix 'nvidia' | paste -sd, -)"
export IMAGE_PROVIDER_ORDER="${ORDER:-qwenmodal,cloudflare,pollinations,hfspace}"
echo "Image provider order: $IMAGE_PROVIDER_ORDER"

stamp="$(date -u +%Y%m%d%H%M)"
deadline=$(( $(date +%s) + ${BATCH_BUDGET_MIN:-300} * 60 ))
made=(); failed=(); left=0

export QWEN_CACHE_DIR="$PWD/.qwen_cache"
export BATCH_DEADLINE="$deadline"
rm -rf "$QWEN_CACHE_DIR"; mkdir -p "$QWEN_CACHE_DIR"
python pipeline/qwen_prefetch.py &
PREFETCH_PID=$!
stop_prefetch() {
  touch "$QWEN_CACHE_DIR/stop"
  for i in $(seq 1 30); do kill -0 "$PREFETCH_PID" 2>/dev/null || return 0; sleep 2; done
  kill "$PREFETCH_PID" 2>/dev/null || true
}
trap stop_prefetch EXIT

push_main() {
  for i in 1 2 3 4 5; do
    if git pull --rebase --autostash -q origin main && git push -q origin HEAD:main; then return 0; fi
    sleep $(( i * 5 ))
  done
  echo "::error::Could not push after 5 tries"
  return 1
}

while :; do
  git pull --rebase --autostash -q origin main || true
  files=(jobs/batch/*.json)
  if [ ${#files[@]} -eq 0 ]; then break; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then left=${#files[@]}; break; fi

  f="${files[0]}"
  base="$(basename "$f" .json)"
  name="${stamp}-${base}"
  echo "::group::Reel $base"
  rm -rf work output

  ok=false
  if jq -e 'type == "object"' "$f" > /dev/null 2>&1; then
    PKG="$(cat "$f")"
    MOLDED="$(printf '%s' "$PKG" | python pipeline/image_mode.py cloudflare 2>/dev/null)" && [ -n "$MOLDED" ] && PKG="$MOLDED"
    if PACKAGE="$PKG" python pipeline/run_batch.py "$name" "reels/ready/$name.json" "$f"; then ok=true; fi
  else
    echo "::error::$f is not valid JSON"
  fi
  echo "::endgroup::"

  if $ok; then dest=jobs/batch_done; made+=("$base"); else dest=jobs/batch_failed; failed+=("$base"); fi
  mkdir -p "$dest"
  git mv "$f" "$dest/$(basename "$f")"
  [ -f "reels/ready/$name.json" ] && git add "reels/ready/$name.json"
  git commit -q -m "Shorts batch: $base $( $ok && echo ready || echo failed ) [skip ci]"
  push_main || true
done

stop_prefetch
trap - EXIT

{
  echo "## Shorts Batch"
  echo "- Ready for the scheduler: ${#made[@]} ${made[*]:-}"
  echo "- Failed (packages in jobs/batch_failed/): ${#failed[@]} ${failed[*]:-}"
  [ "$left" -gt 0 ] && echo "- Time budget used: $left package(s) left, a new run was started for them"
} >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"

if [ "$left" -gt 0 ]; then
  gh workflow run shorts_batch.yml --ref main || echo "::warning::Could not start the follow-up run; run Shorts Batch by hand"
fi
[ ${#failed[@]} -eq 0 ]
