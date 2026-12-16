#!/usr/bin/env bash
# Sends ONLY the Flow browser through the phone (Tailscale exit node). The VM itself (GitHub, rclone, npm) stays on its own network.
# Needs: secret TS_AUTHKEY, variable TS_EXIT_NODE (the phone's 100.x.y.z Tailscale IP). No TS_AUTHKEY = skipped, nothing changes.
# If the phone cannot be reached the job FAILS; it never falls back to the GitHub IP.
set -euo pipefail

if [ -z "${TS_AUTHKEY:-}" ]; then
  echo "TS_AUTHKEY is not set: the browser uses the GitHub VM network"
  exit 0
fi
if [ -z "${TS_EXIT_NODE:-}" ]; then
  echo "::error::Set the repository variable TS_EXIT_NODE to the phone's Tailscale IP (100.x.y.z)"
  exit 1
fi

curl -fsSL https://tailscale.com/install.sh | sh
SOCK=/tmp/tailscaled-flow.sock
nohup tailscaled --tun=userspace-networking --socks5-server=127.0.0.1:1055 --state=mem: --socket="$SOCK" > /tmp/tailscaled-flow.log 2>&1 &
sleep 5
tailscale --socket="$SOCK" up --authkey="$TS_AUTHKEY" --hostname="gh-flow-${GITHUB_RUN_ID:-local}" --accept-dns=false --timeout=60s
tailscale --socket="$SOCK" set --exit-node="$TS_EXIT_NODE"

DIRECT="$(curl -fsS --max-time 20 https://api.ipify.org || true)"
for i in 1 2 3 4 5 6; do
  VIA="$(curl -fsS --max-time 30 --socks5-hostname 127.0.0.1:1055 https://api.ipify.org || true)"
  if [ -n "$VIA" ] && [ "$VIA" != "$DIRECT" ]; then
    echo "::add-mask::$VIA"
    echo "FLOW_PROXY=socks5://127.0.0.1:1055" >> "$GITHUB_ENV"
    echo "Phone exit node works: the browser will use the phone's IP"
    exit 0
  fi
  echo "Phone not reachable yet (try $i of 6)"
  sleep 15
done
echo "::error::Cannot reach the internet through the phone. Check: Tailscale is on, 'Run as exit node' is on and approved, mobile data works."
exit 1
