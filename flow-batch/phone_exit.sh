#!/usr/bin/env bash
# Sends ONLY the Flow browser through the phone (Tailscale exit node). The VM itself (GitHub, rclone, npm) stays on its own network.
# Needs: secret TS_AUTHKEY, variable TS_EXIT_NODE (the phone's 100.x.y.z Tailscale IP). No TS_AUTHKEY = skipped, nothing changes.
# If the phone cannot be reached the job FAILS; it never falls back to the GitHub IP.
#
# LOGS (for debugging a run, good or bad):
#   - the step log in GitHub Actions shows every stage below (lines start with "phone_exit:")
#   - the Tailscale daemon log is written to flow-batch/long_debug/tailscaled-flow.log for the WHOLE run (not /tmp), and
#     flow-batch/long_debug/phone_exit.log keeps the stage lines + tailscale status; both go into the "long-flow-debug" artifact
#   - on a failure the last lines of the daemon log and the tailscale status are printed in the step log
# The phone's public IP is masked in the logs (::add-mask::).
#
# BROWSER CLOCK: once the phone works, its timezone is looked up through the phone (ip-api.com) and written to CAMOUFOX_TZ, so the Camoufox
# browser clock matches the phone's location (camoufox_session.js). If the lookup fails nothing changes (the browser keeps its own clock).
set -euo pipefail

if [ -z "${TS_AUTHKEY:-}" ]; then
  echo "TS_AUTHKEY is not set: the browser uses the GitHub VM network"
  exit 0
fi
if [ -z "${TS_EXIT_NODE:-}" ]; then
  echo "::error::Set the repository variable TS_EXIT_NODE to the phone's Tailscale IP (100.x.y.z)"
  exit 1
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DBG="$HERE/long_debug"
mkdir -p "$DBG"
DLOG="$DBG/tailscaled-flow.log"
PLOG="$DBG/phone_exit.log"
SOCK=/tmp/tailscaled-flow.sock
: > "$PLOG"

say() { local m; m="phone_exit: $(date -u +%H:%M:%S) $*"; echo "$m"; echo "$m" >> "$PLOG"; }

dump_on_fail() {
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "::group::phone_exit: FAILED (exit $rc) - last 60 lines of the Tailscale daemon log"
    tail -n 60 "$DLOG" 2>/dev/null || true
    echo "::endgroup::"
    echo "::group::phone_exit: tailscale status"
    tailscale --socket="$SOCK" status 2>&1 | sed -E 's/[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/x.x.x.x/g' | tee -a "$PLOG" || true
    echo "::endgroup::"
  fi
}
trap dump_on_fail EXIT

say "installing Tailscale"
curl -fsSL https://tailscale.com/install.sh | sh >> "$PLOG" 2>&1
say "starting tailscaled (userspace networking, SOCKS5 on 127.0.0.1:1055)"
nohup tailscaled --tun=userspace-networking --socks5-server=127.0.0.1:1055 --state=mem: --socket="$SOCK" > "$DLOG" 2>&1 &
sleep 5
say "joining the tailnet as gh-flow-${GITHUB_RUN_ID:-local}"
tailscale --socket="$SOCK" up --authkey="$TS_AUTHKEY" --hostname="gh-flow-${GITHUB_RUN_ID:-local}" --accept-dns=false --timeout=60s
say "selecting the phone as exit node"
tailscale --socket="$SOCK" set --exit-node="$TS_EXIT_NODE"
tailscale --socket="$SOCK" status 2>&1 | sed -E 's/[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/x.x.x.x/g' >> "$PLOG" || true

DIRECT="$(curl -fsS --max-time 20 https://api.ipify.org || true)"
[ -n "$DIRECT" ] && echo "::add-mask::$DIRECT"
for i in 1 2 3 4 5 6; do
  VIA="$(curl -fsS --max-time 30 --socks5-hostname 127.0.0.1:1055 https://api.ipify.org || true)"
  if [ -n "$VIA" ] && [ "$VIA" != "$DIRECT" ]; then
    echo "::add-mask::$VIA"
    echo "FLOW_PROXY=socks5://127.0.0.1:1055" >> "$GITHUB_ENV"
    say "OK: the browser will use the phone's IP (the VM's own IP is different, try $i)"
    # the phone's timezone, so the browser clock matches the phone's location (never fails the step)
    TZN="$(curl -fsS --max-time 20 --socks5-hostname 127.0.0.1:1055 'http://ip-api.com/json/?fields=status,timezone' 2>/dev/null | python3 -c 'import sys, json
try:
    d = json.load(sys.stdin)
    print(d.get("timezone", "") if d.get("status") == "success" else "")
except Exception:
    print("")' 2>/dev/null || true)"
    if [[ "$TZN" =~ ^[A-Za-z_]+/[A-Za-z_+/-]+$ ]]; then
      echo "CAMOUFOX_TZ=$TZN" >> "$GITHUB_ENV"
      say "the browser clock will match the phone's location: $TZN"
    else
      say "could not read the phone's timezone - the browser keeps its own clock"
    fi
    exit 0
  fi
  if [ -z "$VIA" ]; then WHY="no answer through the phone"; else WHY="answered with the same IP as the VM (exit node not applied)"; fi
  say "phone not reachable yet (try $i of 6): $WHY"
  sleep 15
done
echo "::error::Cannot reach the internet through the phone. Check: Tailscale is on, 'Run as exit node' is on and approved, mobile data works."
exit 1
