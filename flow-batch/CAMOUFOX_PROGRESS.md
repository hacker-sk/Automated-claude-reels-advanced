# CAMOUFOX MIGRATION - PROGRESS LOG (single file, overwrite here only)
Repo: hacker-sk/stickman-renderer | Branch: camoufox-flow-cloud | Goal: replace Playwright Chromium with Camoufox in the long-landscape flow_cloud job (.github/workflows/long_landscape.yml).
User rules: save progress here every ~4-5 steps, ONE file only; push code per finished part; short status text in chat; do not over-test. If a big push_files is refused by the connector, push ONE file at a time with create_or_update_file (that worked on 2026-12-15).

## Verified facts
- Chain: long_landscape.yml job flow_cloud -> run_long_cloud.js (string-patches run_long_laptop.js in memory) -> run_long_laptop.js spawns ONE CHILD PER BATCH (cp.spawnSync, blocking): node -r ./use_profile_session.js -r ./flow_tab_keep.js -r ./human_type_preload.js run_flow_direct.js, FORCES env FLOW_LAUNCH=live, FLOW_KEEP_FLOW_TAB=1, FLOW_REUSE_FLOW_TAB=0|1 (laptopReuse(): 0 in the first batch of a process and after a blocked / empty batch).
- With Chromium the browser is started once by ensure_browser.js (port 9333); every batch child attaches by CDP; flow_tab_keep.js leaves the Flow tab open and the next batch finds it in ctx.pages().
- Camoufox is Firefox: NO CDP. A Playwright launchServer closes the contexts of a client when it disconnects (ConnectedBrowserDispatcher), so the browser/tab cannot be shared between processes. => the batches must run INSIDE the process that owns the browser.
- camoufox-js API (verified): npm i camoufox-js ; npx camoufox-js fetch ; import {launchOptions, launchServer, Camoufox} ; use firefox.launchPersistentContext(dir, {...await launchOptions({headless})}).
- run_flow_direct.js: module-level state, ends with process.exit(0|1), calls chromium.launchPersistentContext(...) then context.newPage() (first = Flow tab), context.close() at the end, pauseBrowse.waitBrowsing(context, flow, ms) in-process for delays. No CDP calls.
- pause_browse.js (run by run_long between batches, as its own process) attaches on port 9333 and just WAITS when unreachable (safe, but no browsing in the 2-6 min pauses on Camoufox).
- login_flow.js (Flow Cloud Login Refresh) uses chromium.launch + newContext, collects Google cookies from context.cookies(), writes session/cookies.json.

## DESIGN (current, 2026-12-15, user wants: all batches of a pass in the SAME session like Chromium; reload only after all in-session retries are used; pass 2 = fresh session; login saved from the same browser)
- camoufox_host.js = ONE long-lived process that owns ONE Camoufox persistent context (profile flow-batch/camoufox-profile) for the whole run. run_long_cloud.js starts it (waits for flow-batch/long_debug/camoufox_host.json) and replaces the batch command by  node camoufox_host.js batch  (client: POSTs its env to http://127.0.0.1:9444/batch, waits, exits with the batch's code). Host runs run_flow_direct.js in-process (fresh require, env replaced, process.exit trapped), hands it a per-batch Proxy facade of the shared context (listeners + extra tabs removed at ctx.close(), cookies saved, browser stays). flow_tab_keep.js + human_type_preload.js are loaded once in the host. At the end run_long_cloud's exit handler runs  node camoufox_host.js stop  (cookies saved, browser closed).
- Fresh Flow load (FLOW_REUSE_FLOW_TAB != 1): host closes old Flow tabs first. Pass 2 = new run_long_cloud.js process = new host = new browser (profile + session/cookies.json kept).
- CAMOUFOX_SHARED=0 = old per-batch browser (camoufox_session.js swap) as a fallback.
- Login: flow-batch/login_flow_camoufox.js patches chromium.launch -> Camoufox firefox.launch, then requires login_flow.js unchanged. flow-login.yml has input browser (camoufox default | chromium), installs camoufox-js + fetch, caches ~/.cache/camoufox, runs LOGIN_SCRIPT.

## DONE (pushed to branch)
- [x] flow-batch/camoufox_session.js (launch replacement; exports saveGoogleCookies + PROFILE)
- [x] flow-batch/camoufox_host.js (shared browser host + batch client + stop)
- [x] flow-batch/run_long_cloud.js (shared host by default, anchor-checked swap of the batch command, host start/stop)
- [x] .github/workflows/long_landscape.yml job flow_cloud (commit d3f84b7): Camoufox cache/install, FLOW_BROWSER=camoufox, FLOW_ENGINE=direct, FLOW_NO_EXT=1 in both passes, xvfb-run node run_long_cloud.js. Laptop job `flow` untouched.
- [x] flow-batch/login_flow_camoufox.js (commit 4a94e20) + .github/workflows/flow-login.yml browser input (commit d70f803). Not run yet.

## TODO
- [ ] Open PR camoufox-flow-cloud -> default branch. Then run 'Flow Cloud Login Refresh' once (browser = camoufox), then one cloud package (image_mode cloud). Nothing has been run yet (user rule: no unnecessary tests).
- [ ] If the login run fails: read debug-login screenshots / log. Google may block Camoufox on a fresh login; fallback = browser: chromium.
- [ ] If the video run fails: read the log. Likely spots: (a) host start (camoufox_host.js wait 180 s, long_debug/camoufox_host.failed), (b) cookies.json format (Chromium -> Firefox sameSite), (c) run_flow_direct.js in-process quirks (leftover timers / listeners of earlier batches, pauseBrowse.waitBrowsing on Firefox), (d) human_type_preload.js loaded before flow_match in the host.
- [ ] Optional: browsing in the 2-6 min pauses on Camoufox (pause_browse.js needs CDP; could call waitBrowsing(ctx, flow, ms) inside the host instead).
