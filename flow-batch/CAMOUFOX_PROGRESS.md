# CAMOUFOX MIGRATION - PROGRESS LOG (single file, append/overwrite here only)
Repo: hacker-sk/stickman-renderer | Branch: camoufox-flow-cloud | Goal: replace Playwright Chromium with Camoufox in the long-landscape flow_cloud job (long_landscape.yml).
Rule from user: save progress here every ~4-5 steps, one file only, push code per finished part, give short status text in chat.

## Findings (session 3, 2026-12-15)
- Chain: long_landscape.yml job flow_cloud -> ensure_browser.js (starts Chromium, port 9333, xvfb, cookie injection from session/cookies.json) -> run_long_cloud.js (string-patches run_long_laptop.js in memory) -> run_long_laptop.js spawns ONE CHILD PROCESS PER BATCH: node -r ./use_profile_session.js -r ./flow_tab_keep.js -r ./human_type_preload.js run_flow_direct.js
- Everything attaches to the live browser via chromium.connectOverCDP(http://127.0.0.1:9333). Camoufox = Firefox, NO CDP.
- ensure_browser.js CDP-only calls: browser.newBrowserCDPSession (Browser.close), ctx.newCDPSession (window move; not needed under xvfb Camoufox), /json/version port check, spawn of Chrome with --user-data-dir/--remote-debugging-port.
- run_flow_direct.js has NO CDP-session calls (ok on Firefox once given a Camoufox context).
- Files that attach over CDP (from earlier sessions): use_profile_session.js (main), pause_browse.js, ensure_browser.js. Still to confirm: flow_tab_keep.js, login_flow.js, manual_login.js, run_long_laptop.js, human_type_preload.js.
- Playwright cannot do persistent profile in server mode -> DESIGN: use Camoufox launchServer (wsEndpoint) + firefox.connect(ws) from child processes, auth via cookie injection from session/cookies.json (no profile needed on cloud). Fallback if server mode fails: single-process design.

## Plan
1. [ ] Read use_profile_session.js, pause_browse.js, flow_tab_keep.js; confirm camoufox-js API (launchServer, Camoufox({headless, humanize, geoip})), npm package name camoufox-js + fetch binary: npx camoufox-js fetch
2. [ ] New flow-batch/camoufox_server.js: launchServer, inject cookies, write ws endpoint to flow-batch/session/camoufox_ws.txt (+GITHUB_ENV CAMOUFOX_WS), keep alive (detached).
3. [ ] Patch ensure_browser.js: when FLOW_BROWSER=camoufox -> call camoufox path (no CDP calls, signedIn check via firefox.connect).
4. [ ] Patch use_profile_session.js: when FLOW_BROWSER=camoufox, replace chromium.connectOverCDP with firefox.connect(ws) shim.
5. [ ] Patch pause_browse.js / flow_tab_keep.js: remove/guard CDP sessions.
6. [ ] Patch long_landscape.yml job flow_cloud: npm i camoufox-js, npx camoufox-js fetch, env FLOW_BROWSER=camoufox, xvfb.
7. [ ] Push + report.

## Done so far
- Read ensure_browser.js, run_long_cloud.js, flow-batch dir listing. Branch created. Nothing coded yet.
