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
#   - WHO MAKES THE PICTURES is decided by each package (key image_mode):
#       no key / qwen   Qwen on Modal with the free fallbacks, as always (the prefetch above works for these packages only).
#       gemini_paid     paid Gemini grids (pipeline/gemini_grid.py, secret GEMINI_PAID_API_KEY only). Package keys gemini_grid, gemini_ratio,
#                       gemini_size and gemini_mode:
#                       "batch"  the voice and tagged prompts are made ONCE here, saved on Drive with a Gemini batch job, and the package
#                                moves to jobs/batch_waiting/. The workflow 'Gemini Check' (every 3 hours) puts it back into jobs/batch/ with
#                                gemini_ready when the pictures are done; this script then takes the pictures AND the voice from Drive
#                                (no second voice), renders the reel and writes reels/ready/ for the Reel Scheduler as for every other reel.
#                       "now"    the pictures are made and sliced here, the reel is rendered at once.
#                       A failed sheet is retried once, then the reel fails loudly (jobs/batch_failed/). Nothing falls back to full price.
set -uo pipefail
shopt -s nullglob

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"

ORDER="$(printf '%s' "${IMAGE_PROVIDER_ORDER:-}" | tr ',' '\n' | tr -d ' ' | grep -vix 'nvidia' | paste -sd, -)"
export IMAGE_PROVIDER_ORDER="${ORDER:-qwenmodal,cloudflare,pollinations,hfspace}"
echo "Image provider order: $IMAGE_PROVIDER_ORDER"

stamp="$(date -u +%Y%m%d%H%M)"
deadline=$(( $(date +%s) + ${BATCH_BUDGET_MIN:-300} * 60 ))
made=(); failed=(); waiting_list=(); left=0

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

# Paid Gemini, step 1 (modes batch and now): the voice, the word timing and the tagged prompts, made ONCE. $1 = package file.
gemini_prepare() {
  rm -rf flow-batch/prompts/shorts_flow* gemini_out flow_in
  mkdir -p flow-batch/prompts
  cp "$1" /tmp/gpkg_orig.json
  python pipeline/gemini_grid.py flowmode < "$1" > /tmp/gpkg.json || return 1
  python pipeline/image_mode.py prepare /tmp/gpkg.json || return 1
  python pipeline/flow_images.py prepare --package /tmp/gpkg.json --prompts flow-batch/prompts/shorts_flow.json \
    --meta flow-batch/prompts/shorts_flow_meta.json --voice flow-batch/prompts/shorts_flow_voice.wav \
    || echo "::warning::Voice preparation failed, the renderer makes the voice itself"
  [ -s flow-batch/prompts/shorts_flow.json ]
}

# Paid Gemini, step 2 for the reels that render now: $1 = package file, $2 = now | ready. Leaves the pictures and the prep in flow_in/.
gemini_images() {
  if [ "$2" = ready ]; then
    rm -rf flow_in gemini_out
    python pipeline/gemini_grid.py fetch "$(jq -r .gemini_ready "$1")" flow_in || return 1
  else
    gemini_prepare "$1" || return 1
    python pipeline/gemini_grid.py run --package /tmp/gpkg_orig.json --prompts flow-batch/prompts/shorts_flow.json --out gemini_out || return 1
    mkdir -p flow_in/images flow_in/prep
    cp gemini_out/images/* flow_in/images/ || return 1
    cp flow-batch/prompts/shorts_flow* flow_in/prep/
  fi
}

# Renders the reel from flow_in/ (pictures + prep) the way shorts.yml does for gemini_paid. $1 = package file, $2 = reel name.
render_flow() {
  local pkg molded chain old st
  pkg="$(python pipeline/gemini_grid.py flowmode < "$1")" || return 1
  molded="$(printf '%s' "$pkg" | python pipeline/image_mode.py cloudflare 2>/dev/null)" && [ -n "$molded" ] && pkg="$molded"
  chain="$(printf '%s' "$pkg" | python pipeline/image_mode.py order 2>/dev/null || true)"
  old="$IMAGE_PROVIDER_ORDER"
  [ -n "$chain" ] && export IMAGE_PROVIDER_ORDER="$chain"
  FLOW_DIR="$PWD/flow_in" RENDER_SCRIPT="$PWD/render_hindi_flow.py" PACKAGE="$pkg" \
    python pipeline/run_batch.py "$2" "reels/ready/$2.json" "$1"
  st=$?
  export IMAGE_PROVIDER_ORDER="$old"
  return $st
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
  rm -rf work output flow_in gemini_out

  ok=false
  waiting=false
  if jq -e 'type == "object"' "$f" > /dev/null 2>&1; then
    GM=""
    if ! GM="$(python pipeline/gemini_grid.py peek "$f")"; then
      echo "::error::$f has a bad Gemini setting (see above), the reel is not made"
    elif [ "$GM" = batch ]; then
      # image_mode gemini_paid, gemini_mode batch: voice + prompts once, submit the Gemini batch job, no render now.
      if gemini_prepare "$f" && python pipeline/gemini_grid.py run --package /tmp/gpkg_orig.json \
           --prompts flow-batch/prompts/shorts_flow.json --prep flow-batch/prompts --origin batch --name "$base"; then
        ok=true; waiting=true
      fi
    elif [ -n "$GM" ]; then
      # gemini_paid with gemini_mode now, or ready (pictures and voice come from Drive): render now.
      if gemini_images "$f" "$GM" && render_flow "$f" "$name"; then ok=true; fi
    else
      PKG="$(cat "$f")"
      MOLDED="$(printf '%s' "$PKG" | python pipeline/image_mode.py cloudflare 2>/dev/null)" && [ -n "$MOLDED" ] && PKG="$MOLDED"
      if PACKAGE="$PKG" python pipeline/run_batch.py "$name" "reels/ready/$name.json" "$f"; then ok=true; fi
    fi
  else
    echo "::error::$f is not valid JSON"
  fi
  # keep the Gemini paid API debug files of this reel (gemini_out is wiped for the next reel); uploaded as an artifact by the workflow
  if [ -d gemini_out/report ]; then
    mkdir -p "gemini_debug/$base"
    cp -r gemini_out/report/. "gemini_debug/$base/" 2>/dev/null || true
  fi
  echo "::endgroup::"

  if $ok && $waiting; then dest=jobs/batch_waiting; waiting_list+=("$base")
  elif $ok; then dest=jobs/batch_done; made+=("$base")
  else dest=jobs/batch_failed; failed+=("$base"); fi
  mkdir -p "$dest"
  git mv "$f" "$dest/$(basename "$f")"
  [ -f "reels/ready/$name.json" ] && git add "reels/ready/$name.json"
  git commit -q -m "Shorts batch: $base $( $ok && { $waiting && echo 'waiting for Gemini pictures' || echo ready; } || echo failed ) [skip ci]"
  push_main || true
done

stop_prefetch
trap - EXIT

{
  echo "## Shorts Batch"
  echo "- Ready for the scheduler: ${#made[@]} ${made[*]:-}"
  echo "- Waiting for paid Gemini pictures (jobs/batch_waiting/): ${#waiting_list[@]} ${waiting_list[*]:-}"
  echo "- Failed (packages in jobs/batch_failed/): ${#failed[@]} ${failed[*]:-}"
  [ "$left" -gt 0 ] && echo "- Time budget used: $left package(s) left, a new run was started for them"
} >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"

if [ "$left" -gt 0 ]; then
  gh workflow run shorts_batch.yml --ref main || echo "::warning::Could not start the follow-up run; run Shorts Batch by hand"
fi
[ ${#failed[@]} -eq 0 ]
