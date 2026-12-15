# CAMOUFOX MIGRATION - PROGRESS LOG (single file, overwrite here only)
Repo: hacker-sk/stickman-renderer | Branch: camoufox-flow-cloud | Goal: replace Playwright Chromium with Camoufox in the long-landscape flow_cloud job (.github/workflows/long_landscape.yml).
User rules: save progress here every ~4-5 steps, ONE file only; push code per finished part; short status text in chat; do not over-test.

## Verified facts
- Chain: long_landscape.yml job flow_cloud -> run_long_cloud.js (string-patches run_long_laptop.js in memory) -> run_long_laptop.js spawns ONE CHILD PER BATCH: node -r ./use_profile_session.js -r ./flow_tab_keep.js -r ./human_type_preload.js run_flow_direct.js, and FORCES env FLOW_LAUNCH=live for them.
- use_profile_session.js live mode = chromium.connectOverCDP(9333). Camoufox is Firefox: NO CDP.
- camoufox-js API (verified): npm i camoufox-js ; npx camoufox-js fetch ; import {launchOptions, launchServer, Camoufox} ; launchServer cannot serve a persistent context ; use firefox.launchPersistentContext(dir, {...await launchOptions({headless})}).
- Only ensure_browser.js + use_profile_session.js use CDP calls. pause_browse.js checks http://127.0.0.1:9333/json/version and just WAITS if unreachable (safe, but no browsing in pauses on Camoufox).
- run_flow_direct.js has no CDP calls.

## DESIGN (chosen)
No shared browser. Each batch child starts its OWN Camoufox (persistent profile flow-batch/camoufox-profile), cookies injected from session/cookies.json if profile has no Google login, cookies saved back at ctx.close. Hook = replacing chromium.launchPersistentContext in a preload. Chromium-only options stripped.
KNOWN TRADE-OFF: the Flow tab no longer survives between batches (browser lives per batch process) -> Flow is reloaded each batch. FLOW_REUSE_FLOW_TAB=1 in later batches must fall back to opening Flow (UNVERIFIED in run_flow_direct.js).

## DONE (pushed to branch)
- [x] flow-batch/camoufox_session.js  (new preload, active only when FLOW_BROWSER=camoufox)
- [x] flow-batch/run_long_cloud.js    (when FLOW_BROWSER=camoufox: swaps "./use_profile_session.js" -> "./camoufox_session.js" in run_long_laptop source; errors if not direct engine)
- [x] .github/workflows/long_landscape.yml job flow_cloud (commit d3f84b7): removed ZAPI extension download + Chromium install + ensure_browser.js; added cache of flow-batch/home/.cache/camoufox, `npm i --no-save camoufox-js`, `npx playwright install-deps firefox`, `npx camoufox-js fetch` (all with HOME=flow-batch/home, same as the pass steps); both passes env FLOW_BROWSER=camoufox, FLOW_ENGINE=direct, FLOW_NO_EXT=1; run = xvfb-run ... "node run_long_cloud.js". Chromium history cache steps removed. Laptop job `flow` untouched (still Chrome + ensure_browser.js).

## TODO
- [ ] Open PR camoufox-flow-cloud -> default branch, then run the workflow once (package with image_mode cloud) to see the first real result. Not tested yet (user rule: no unnecessary tests).
- [ ] If the run fails: read the log. Likely spots: (a) camoufox_session.js launchOptions args (headless vs xvfb), (b) cookies.json format from Flow Cloud Login Refresh (Chromium format -> Firefox sameSite values), (c) run_flow_direct.js / flow_tab_keep.js Chromium-only calls (clipboard permissions, downloads), (d) FLOW_REUSE_FLOW_TAB in later batches.
- [ ] Check 'Flow Cloud Login Refresh' workflow: it still logs in with Chromium; Google may reject cookies made in Chromium when used in Firefox/Camoufox (different fingerprint). If so, that login workflow needs Camoufox too (next part of the task).
- [ ] Optional: pause_browse.js Camoufox support (currently just waits). Stale comment in camoufox_session.js can be deleted.
