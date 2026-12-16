# CAMOUFOX MIGRATION - PROGRESS LOG (single file, overwrite here only)
Repo: hacker-sk/stickman-renderer | Branch: camoufox-flow-cloud | Goal: replace Playwright Chromium with Camoufox in the long-landscape flow_cloud job (.github/workflows/long_landscape.yml).
User rules: save progress here every ~4-5 steps, ONE file only; push code per finished part; short status text in chat; do not over-test. If a big push_files is refused by the connector, push ONE file at a time with create_or_update_file (that worked on 2026-12-15).

## Verified facts
- Chain: long_landscape.yml job flow_cloud -> run_long_cloud.js (string-patches run_long_laptop.js in memory) -> run_long_laptop.js spawns ONE CHILD PER BATCH (cp.spawnSync, blocking): node -r ./use_profile_session.js -r ./flow_tab_keep.js -r ./human_type_preload.js run_flow_direct.js, FORCES env FLOW_LAUNCH=live, FLOW_KEEP_FLOW_TAB=1, FLOW_REUSE_FLOW_TAB=0|1 (laptopReuse(): 0 in the first batch of a process and after a blocked / empty batch), FLOW_HISTORY=off when reusing.
- run_long_laptop.js also spawns  node pause_browse.js <s>  (pauseBrowse(s)) for the pause between batches and before an extra attempt; that attaches by CDP on port 9333.
- With Chromium the browser is started once by ensure_browser.js (port 9333); every batch child attaches by CDP; flow_tab_keep.js leaves the Flow tab open and the next batch finds it in ctx.pages().
- Camoufox is Firefox: NO CDP. A Playwright launchServer closes the contexts of a client when it disconnects, so the browser/tab cannot be shared between processes. => the batches must run INSIDE the process that owns the browser.
- camoufox-js API (verified): npm i camoufox-js ; npx camoufox-js fetch ; import {launchOptions, launchServer, Camoufox} ; use firefox.launchPersistentContext(dir, {...await launchOptions({headless})}).
- run_flow_direct.js: module-level state, ends with process.exit(0|1), calls chromium.launchPersistentContext(...) then context.newPage() (first = Flow tab), context.close() at the end, pauseBrowse.waitBrowsing(context, flow, ms) in-process for delays. No CDP calls (checked 2026-12-16). Block retries (5, waits 2-3 / 5-7 min) stay on the SAME page, no reload.
- human.js keeps "once per process" state (lib.done fresh Library, warm.done history warm-up) and starts an idle mouse loop per page; in the host the Flow page is seen by every batch.
- Not read / unverified for Chromium-only API use: flow_helpers.js, flow_utils.js, flow_match.js, fresh_library.js, warm_sites.js, human_type.js. If a video run fails with a Firefox "not supported" error, check these first.

## DESIGN (2026-12-16)
- camoufox_host.js = ONE long-lived process that owns ONE Camoufox persistent context (profile session/camoufox-profile) for the whole run. run_long_cloud.js starts it (waits for long_debug/camoufox_host.json) and replaces (a) the batch command by  node camoufox_host.js batch  (POSTs env to http://127.0.0.1:9444/batch), (b) the pause command by  node camoufox_host.js pause <s>  (host runs pause_browse.browseFor(real, ...) in a temp tab of the same browser; client always exits 0). Host runs run_flow_direct.js in-process (fresh require, env replaced, process.exit trapped), hands it a per-batch Proxy facade of the shared context (listeners + extra tabs removed at ctx.close(), cookies saved, browser stays). flow_tab_keep.js + human_type_preload.js loaded once in the host. At the end  node camoufox_host.js stop.
- Fresh Flow load (FLOW_REUSE_FLOW_TAB != 1): host closes old Flow tabs, and resets human.js once-per-process state (new Library / project rotation, history warm-up) like a new Chromium batch process. Pass 2 = new run_long_cloud.js process = new host = new browser (profile + session/cookies.json kept).
- human.js is loaded in the host from a copy patched IN MEMORY (file untouched, 3 anchors, falls back to the original with a warning): page hook once per page (no duplicate idle loops / goto wrappers), page.__hold stops idle drifts between batches/pauses, __resetRun export.
- CAMOUFOX_SHARED=0 = old per-batch browser (camoufox_session.js swap), pauses are plain waits.
- Login: login_flow_camoufox.js patches chromium.launch -> Camoufox (same fingerprint via camoufox_fp.applyFingerprint), requires login_flow.js unchanged, and on exit removes session/camoufox-profile when cookies.json was rewritten (the job only injects cookies.json when the profile holds no Google login). flow-login.yml: input browser (camoufox default | chromium).

## DONE (pushed to branch)
- [x] camoufox_session.js, camoufox_host.js (batch / pause / stop), run_long_cloud.js, long_landscape.yml job flow_cloud (Camoufox cache/install, FLOW_BROWSER=camoufox, FLOW_ENGINE=direct, FLOW_NO_EXT=1; laptop job untouched)
- [x] login_flow_camoufox.js + flow-login.yml browser input
- [x] audit 2026-12-16: pause browsing in the shared browser, human.js fresh-load reset, no duplicate idle loops, stale-profile removal after login
- [x] PR form opened for camoufox-flow-cloud -> main (user submits it)

## TODO
- [ ] Run 'Flow Cloud Login Refresh' once (browser = camoufox), then one cloud package (image_mode cloud). Nothing has been run yet (user rule: no unnecessary tests).
- [ ] If the login run fails: read debug-login screenshots / log. Google may block Camoufox on a fresh login; fallback = browser: chromium.
- [ ] If the video run fails: read the log. Likely spots: (a) host start (180 s wait, long_debug/camoufox_host.failed), (b) cookies.json format (Chromium -> Firefox sameSite), (c) in-process quirks (leftover timers of earlier batches), (d) the unverified files listed above.
