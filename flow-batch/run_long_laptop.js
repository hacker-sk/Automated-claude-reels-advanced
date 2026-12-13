#!/usr/bin/env node
// Long landscape video on the HOME LAPTOP: run_long.js (rounds, cache folder long_images/scene_NNN.*) with the changes the laptop needs,
// applied IN MEMORY - run_long.js itself is not touched (the old cloud way and --check keep working).
//
// What changes (every change must find its anchor exactly once, otherwise this script STOPS instead of running unpatched, because the
// unpatched script would kill all Chrome windows with pkill):
//   1. Each batch is  node -r ./use_profile_session.js -r ./flow_tab_keep.js run_flow_patched_long.js  with FLOW_LAUNCH=live: it attaches to the signed-in real
//      Chrome that ensure_browser.js opened (the same way "Flow Batch Images" works). run_flow_patched_long.js is a generated copy of
//      run_flow_patched.js that patches run_flow_long.js (= run_flow.js with the long wait, written by run_long.js) instead of run_flow.js.
//   2. No pkill (it would close the signed-in Chrome and YOUR Chrome), no deleting the old Chromium profile, no touching <home>/Downloads.
//   3. A portable sleep (the old one calls the Linux command sleep).
//   4. run_long.js's own submit retry is dropped: run_flow_patched.js already has a better one (reload Flow, settings again, fresh extension page).
//   5. "No signed-in browser" / "Session expired" count as a setup problem: the run stops at once instead of repeating rounds.
//   6. BATCHES WITH PAUSES (one run, one signed-in Chrome that stays open the whole time): the prompts are made in batches of LONG_CHUNK
//      (26 here, see item 14). After every batch except the last one the run waits a RANDOM time between FLOW_LONG_PAUSE_MIN (1.5)
//      and FLOW_LONG_PAUSE_MAX (2.5) minutes - never more than 10 - and then starts the next batch. A pause is skipped when the time
//      budget could not fit it plus another batch. FLOW_LONG_PAUSE_MIN=0 switches the pause off.
//   7. NO IMAGE WAITS FOR THE END, AND NOTHING WAITS FOR THE UPLOAD: image_sidecar.js runs as its own process next to the Flow run. Every 5 s it
//      copies each new finished image from downloads/ into long_images/ (recover_images.js, fast mode), and every ~45 s it uploads
//      long_images/ to Google Drive in a separate background process when it changed - also while Flow is blocked or waiting between
//      retries. Saving and uploading run at the same time as the generation, so an upload never slows the images down. After every batch only
//      a quick local save is done here (no upload: the background uploader is already doing it during the pause). Before downloads/ is wiped
//      for the next session, and once at the start of the run, leftovers of failed / cancelled sessions are rescued too. Nothing is deleted. The
//      workflow's final upload step still does the checked copy that allows the laptop files to be deleted. FLOW_SIDECAR=off switches the
//      background uploader off.
//   8. The Flow warm-up (1 throwaway image) runs only in the FIRST batch of this process; later batches skip it. Set
//      FLOW_LONG_WARMUP_EACH=true to warm up before every batch again.
//   9. The wait for ONE batch is capped at max(90 min, 4 min per prompt of the batch) instead of the whole remaining budget.
//  10. A batch is only a "block" when Flow really blocked it AND none of its scenes exist in long_images afterwards. Fix of 2026-12-04: the
//      background uploader (item 7) copies finished images into long_images/ BEFORE run_long.js collects them, so run_long.js counted
//      "kept 0 new images", saw the warm-up block flag and ended the whole run after one healthy batch of 15 (the warm-up image alone hits
//      the unusual-activity notice quite often). The count now looks at what is in long_images/, not at what run_long.js copied itself.
//  11. SAME FLOW TAB FOR EVERY BATCH (2026-12-04): a batch is a separate node process, and it used to close its Flow tab, then the next batch
//      browsed the history warm-up sites, reloaded Flow, ran the project rotation and created a new Library. Now flow_tab_keep.js leaves the
//      Flow tab open and the next batch continues in it: no reload, no history warm-up, no new Library, same project and collection.
//      Flow is only loaded again when the previous batch was blocked (all its in-session retries used) or made no image, when the kept tab
//      shows the unusual-activity notice or is gone, and in the first batch of every pass. FLOW_REUSE_TAB=off switches the reuse off.
//  12. WAITS AFTER A BLOCK (2026-12-08): random, and short for the first tries. Inside a batch, retries 1 and 2 wait 2-3 minutes and
//      retries 3 to 5 wait 5-7 minutes. Before an extra attempt of this run the wait is 4-6 minutes. FLOW_BLOCK_WAITS and
//      LONG_BLOCK_WAITS_S are not used on the laptop.
//  13. CONTINUOUS INTERNET / GITHUB WATCH (2026-12-08, net_gate.js): a watcher process runs next to the Flow run, checks GitHub and Flow every
//      10 s and writes every event (offline, online, previous run cut off) to long_debug/net_state.json. Before every session the run WAITS
//      until both are reachable (LONG_NET_WAIT_MIN, default 600 minutes, the step timeout is the real cap). When the connection was lost
//      during a session, that session is NOT counted as a Flow "unusual activity" block and NOT as a round without progress: the run waits
//      for the connection and goes on with the images that are still missing. NET_WATCH=off switches the watcher off. A run that GitHub cut off
//      (runner lost) is continued by the "Long Landscape Auto Resume" workflow, which re-runs the failed jobs; the images already on Drive
//      and on the laptop are reused, so only the missing ones are made.
//  14. FASTER TIMINGS (2026-12-08): batches of 26, pause 1.5-2.5 min, ZAPI random delay 5-15 s, 1 warm-up image, 20 s download settle.
//      These values are set below and WIN over the workflow env and the repository variables FLOW_LONG_CHUNK / FLOW_LONG_PAUSE_*.
//  15. BROWSING DURING PAUSES AND WAITS (2026-12-13, pause_browse.js): the waits are no longer spent with the Flow page just sitting there. During
//      the pause between batches, the wait before an extra attempt, and the waits before the in-session block retries (run_flow_patched.js,
//      patch 14), a temporary tab in the signed-in Chrome visits a few random image / art / design sites (warm_sites.js), moves the mouse, scrolls
//      and clicks a link or two of the same site, and when the time is up the tab is closed and the Flow tab is brought back to the front. The Flow
//      tab itself is never closed, reloaded or navigated away for this, so the next batch still continues in the same project. Every wait still
//      lasts its full time. Waits for the internet (item 13) do not browse. FLOW_PAUSE_BROWSE=off switches it off.
const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const Module = require("module");

const ROOT = __dirname;
const read = (n) => fs.readFileSync(path.join(ROOT, n), "utf8").replace(/\r\n/g, "\n");

// Item 14: set before any child process starts, so every batch gets them.
Object.assign(process.env, {
  LONG_CHUNK: "26",
  FLOW_LONG_PAUSE_MIN: "1.5",
  FLOW_LONG_PAUSE_MAX: "2.5",
  FLOW_DELAY_MIN: "5",
  FLOW_DELAY_MAX: "15",
  FLOW_COOLDOWN_IMAGES: "1",
  FLOW_PAUSE_BROWSE: process.env.FLOW_PAUSE_BROWSE === "off" ? "off" : "on" // item 15
});

function patch(src, list, label) {
  for (const p of list) {
    const n = src.split(p.from).length - 1;
    if (n !== 1) {
      console.error("::error::run_long_laptop.js: patch '" + p.name + "' found its anchor " + n + " time(s) in " + label + " (expected 1) - stopping. run_long.js or run_flow_patched.js changed; this wrapper needs an update.");
      process.exit(1);
    }
    src = src.replace(p.from, () => p.to);
  }
  return src;
}

// Random wait after a block, in seconds (shared text for run_flow_patched_long.js and run_long.js, see item 12).
// retry = number of the retry inside a batch; no retry number = extra attempt of this run.
const BLOCK_WAIT_FN = [
  'function __blockWaitSec(retry) {',
  '  const r = !retry ? [4, 6] : retry <= 2 ? [2, 3] : [5, 7];',
  '  return Math.round((r[0] + Math.random() * (r[1] - r[0])) * 60);',
  '}'
].join("\n");

// Put into run_flow_patched_long.js just before it compiles the patched run_flow source: block retry waits and the shorter settle time.
const FLOW_WAIT_TO = [
  BLOCK_WAIT_FN.replace("function __blockWaitSec(retry)", "global.__blockWaitSec = function (retry)").replace(/\}$/, "};"),
  '{',
  '  const WAIT_OLD = "const waitMs = Math.round((w[0] + Math.random() * (w[1] - w[0])) * 1000);";',
  '  if (src.split(WAIT_OLD).length === 2) {',
  '    src = src.replace(WAIT_OLD, () => "const waitMs = Math.round(global.__blockWaitSec(n) * 1000);");',
  '    console.log("run_flow patch applied: random-block-waits (laptop, retries 1-2: 2-3 min, retries 3-5: 5-7 min)");',
  '  } else console.log("::warning::run_flow patch random-block-waits NOT applied (anchor not found exactly once)");',
  '  const SETTLE_OLD = "cfg.settleSeconds * 1000";',
  '  const settleN = src.split(SETTLE_OLD).length - 1;',
  '  src = src.split(SETTLE_OLD).join("20 * 1000");',
  '  console.log("run_flow patch applied: settle-20s (laptop long video, " + settleN + " places)");',
  '}',
  '// Compile the patched source as if it were run_flow.js itself (same __dirname, same require paths).'
].join("\n");

// 1) generated copy of run_flow_patched.js that works on run_flow_long.js
const fp = patch(read("run_flow_patched.js"), [
  { name: "patched -> long source", from: 'const FILE = path.join(__dirname, "run_flow.js");', to: 'const FILE = path.join(__dirname, "run_flow_long.js");' },
  { name: "random block waits inside a batch", from: "// Compile the patched source as if it were run_flow.js itself (same __dirname, same require paths).", to: FLOW_WAIT_TO }
], "run_flow_patched.js");
fs.writeFileSync(path.join(ROOT, "run_flow_patched_long.js"), fp);

// Code that is put into run_long.js (as text) by the patches below.
const SLEEP_TO = [
  'function sleepSec(s) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, Math.round(s)) * 1000); } catch (e) {} }',
  '// pause with browsing (pause_browse.js, item 15): in the signed-in Chrome a temporary tab visits a few random sites (mouse, scrolls, a click or two), then the Flow tab comes back to the front. The pause always lasts its full time.',
  'function pauseBrowse(s) {',
  '  const t0 = Date.now();',
  '  if (process.env.FLOW_PAUSE_BROWSE !== "off" && s >= 40) {',
  '    try { cp.spawnSync(process.execPath, ["pause_browse.js", String(Math.round(s))], { cwd: ROOT, stdio: "inherit", env: Object.assign({}, process.env, { FLOW_CURSOR_FILE: CURSOR_FILE }), timeout: (s + 90) * 1000, killSignal: "SIGKILL" }); }',
  '    catch (e) { console.log("::warning::pause browsing could not run: " + String(e && e.message).slice(0, 120)); }',
  '  }',
  '  const left = s - (Date.now() - t0) / 1000;',
  '  if (left > 0.5) sleepSec(left);',
  '}',
  'let laptopChunkNo = 0;',
  '// warm-up only before the first batch of this process (FLOW_LONG_WARMUP_EACH=true: before every batch). "" = the config.json default.',
  'function laptopWarmup() { laptopChunkNo += 1; return (laptopChunkNo > 1 && process.env.FLOW_LONG_WARMUP_EACH !== "true") ? "0" : (process.env.FLOW_COOLDOWN_IMAGES || ""); }',
  '// "1" = this batch continues in the Flow tab the previous batch left open (flow_tab_keep.js). Only after a healthy batch; call it AFTER laptopWarmup().',
  'function laptopReuse() { return (laptopChunkNo > 1 && !globalThis.__laptopFresh && process.env.FLOW_REUSE_TAB !== "off") ? "1" : "0"; }',
  '// internet / GitHub watch (net_gate.js, item 13): true when the connection is down now or the watcher saw it go down after ts.',
  'function netLostSince(ts) {',
  '  try { if (cp.spawnSync(process.execPath, ["net_gate.js", "check"], { cwd: ROOT, stdio: "ignore" }).status !== 0) return true; } catch (e) {}',
  '  try { const s = JSON.parse(fs.readFileSync(path.join(ROOT, "long_debug", "net_state.json"), "utf8")); return (s.events || []).some((e) => e.ev === "offline" && Date.parse(e.t) >= ts); } catch (e) { return false; }',
  '}',
  '// waits until GitHub and Flow are reachable (up to LONG_NET_WAIT_MIN minutes, default 600); gives up only after that.',
  'function netGate(label) {',
  '  const r = cp.spawnSync(process.execPath, ["net_gate.js", "wait"], { cwd: ROOT, stdio: "inherit" });',
  '  if (r.status !== 0) { outOfTime = true; console.log("::warning::" + label + ": no internet within the wait limit (LONG_NET_WAIT_MIN) - stopping here, the images made so far are kept"); }',
  '}',
  BLOCK_WAIT_FN
].join("\n");

const UPLOAD_TO = [
  'globalThis.__laptopFresh = blocked || !list.some((p) => have(p)); // the next batch loads Flow again only after a block or a batch without images',
  '  console.log("session " + ci + " kept " + got + " of " + list.length + " new image(s)" + (blocked ? " | Flow blocked this session" : ""));',
  '  // laptop: save every finished image right now (local, takes a moment). The upload to Google Drive is NOT done here: image_sidecar.js',
  '  // uploads in the background every ~45 s (also during the pause that follows), so nothing waits for the upload.',
  '  try { cp.spawnSync(process.execPath, ["recover_images.js"], { cwd: ROOT, stdio: "inherit" }); } catch (e) { console.log("::warning::image rescue after the batch failed to run: " + String(e && e.message).slice(0, 160)); }'
].join("\n");

const PAUSE_TO = [
  'runChunk(passNo, ci, miss.slice(i, i + CHUNK));',
  '    if (!blocked && !fatal && i + CHUNK < miss.length) {',
  '      const pMin = Math.min(10, Math.max(0, parseFloat(process.env.FLOW_LONG_PAUSE_MIN || "4") || 0));',
  '      const pMax = Math.min(10, Math.max(pMin, parseFloat(process.env.FLOW_LONG_PAUSE_MAX || "8") || pMin));',
  '      if (pMin > 0) {',
  '        const pauseS = Math.round((pMin + Math.random() * (pMax - pMin)) * 60);',
  '        const leftB = BUDGET_MS - (Date.now() - started);',
  '        if (leftB < (pauseS + 12 * 60) * 1000) { outOfTime = true; console.log("::warning::not enough time budget left for the pause and another batch - stopping here (the images made so far are kept)"); break; }',
  '        console.log("== pause " + (pauseS / 60).toFixed(1) + " min before the next batch of " + CHUNK + " (" + (miss.length - i - CHUNK) + " image(s) still to make in this round). Chrome and the Flow tab stay open, the images made so far are being uploaded to Drive in the background." + (process.env.FLOW_PAUSE_BROWSE === "off" ? "" : " Random-site browsing runs during the pause, then the Flow tab comes back to the front."));',
  '        pauseBrowse(pauseS);',
  '      }',
  '    }'
].join("\n");

// 2) run_long.js with the laptop changes
const src = patch(read("run_long.js").replace(/^#!.*\n/, ""), [
  { name: "sleep (+ warm-up helper)", from: 'function sleepSec(s) { try { cp.spawnSync("sleep", [String(Math.max(0, Math.round(s)))]); } catch (e) {} }', to: SLEEP_TO },
  { name: "submit retry (drop, 1)", from: "const c = b.replace(oldSubmit, newSubmit);", to: "const c = b; // laptop: run_flow_patched.js has its own submit recovery" },
  { name: "submit retry (drop, 2)", from: 'if (c === b) console.log("::warning::run_flow.js submit retry not patched (text changed?), a blocked extension page is not reopened");', to: "" },
  { name: "rescue leftovers, keep the profile folders", from: 'for (const d of ["downloads", "debug", "profile"]) rm(path.join(ROOT, d));', to: 'try { cp.spawnSync(process.execPath, ["recover_images.js"], { cwd: ROOT, stdio: "inherit" }); } catch (e) {}\n  for (const d of ["downloads", "debug"]) rm(path.join(ROOT, d));' },
  { name: "never touch Downloads", from: 'rm(path.join(os.homedir(), "Downloads"));', to: "// laptop: the Downloads folder is never touched" },
  { name: "cap the wait of one batch", from: "const waitMin = Math.max(10, Math.floor((BUDGET_MS - (Date.now() - started)) / 60000));", to: "const waitMin = Math.max(10, Math.min(Math.max(90, list.length * 4), Math.floor((BUDGET_MS - (Date.now() - started)) / 60000)));" },
  { name: "session command (+ wait for the internet before it)", from: 'const r = cp.spawnSync("node", [FLOW_SCRIPT], {', to: 'const __sessStart = Date.now();\n  globalThis.__netLost = false;\n  netGate("before the session");\n  const r = cp.spawnSync("node", ["-r", "./use_profile_session.js", "-r", "./flow_tab_keep.js", "run_flow_patched_long.js"], {' },
  { name: "live mode + warm-up only in the first batch + same Flow tab", from: "FLOW_BLOCK_RETRIES: String(INSESSION) };", to: 'FLOW_BLOCK_RETRIES: String(INSESSION), FLOW_LAUNCH: "live", FLOW_COOLDOWN_IMAGES: laptopWarmup(), FLOW_KEEP_FLOW_TAB: "1", FLOW_REUSE_FLOW_TAB: laptopReuse(), FLOW_HISTORY: (laptopReuse() === "1" ? "off" : (process.env.FLOW_HISTORY || "")) };' },
  { name: "no pkill", from: 'try { cp.spawnSync("pkill", ["-f", "chrom"]); } catch (e) {}', to: "// laptop: the signed-in Chrome stays open between batches" },
  { name: "internet lost during the session is not a block", from: 'blocked = fs.existsSync(path.join(ROOT, "debug", "blocked-final.flag"));', to: 'blocked = fs.existsSync(path.join(ROOT, "debug", "blocked-final.flag"));\n  globalThis.__netLost = netLostSince(__sessStart);\n  if (globalThis.__netLost) { blocked = false; console.log("::warning::Internet / GitHub connection was lost during this session - not counted as a Flow block or as a round without progress. Waiting for it to come back, then the run goes on with the missing images."); netGate("after the session"); }' },
  { name: "block only when no scene of the batch exists", from: "if (!blocked && !fatal && got === 0 && (warmBlocked || startDisabled)) {", to: "if (!blocked && !fatal && got === 0 && !globalThis.__netLost && !list.some((p) => have(p)) && (warmBlocked || startDisabled)) {" },
  { name: "save after every batch (upload is the background uploader's job)", from: 'console.log("session " + ci + " kept " + got + " of " + list.length + " new image(s)" + (blocked ? " | Flow blocked this session" : ""));', to: UPLOAD_TO },
  { name: "pause between batches", from: "runChunk(passNo, ci, miss.slice(i, i + CHUNK));", to: PAUSE_TO },
  { name: "random wait before an extra attempt after a block", from: "const w = FRESH_WAITS_S[Math.min(freshRuns, FRESH_WAITS_S.length - 1)];", to: "const w = __blockWaitSec();" },
  { name: "wait before an extra attempt browses too", from: "    sleepSec(w);", to: "    pauseBrowse(w);" },
  { name: "no progress does not count when the internet was lost", from: "if (!blocked && !fatal && !outOfTime && N - missing().length === before) {", to: "if (!blocked && !fatal && !outOfTime && !globalThis.__netLost && N - missing().length === before) {" },
  { name: "a round lost to the internet is not counted", from: "rounds += 1;", to: "if (!globalThis.__netLost) rounds += 1;" },
  { name: "fatal browser errors", from: "Invalid model|Unknown aspect/i;", to: "Invalid model|Unknown aspect|No signed-in browser|Session expired/i;" }
], "run_long.js");

// Rescue images that an earlier failed / cancelled run left on this laptop, BEFORE run_long.js looks at what is missing.
try { cp.spawnSync(process.execPath, ["recover_images.js"], { cwd: ROOT, stdio: "inherit" }); } catch (e) {}

// Background rescue + Google Drive upload next to the Flow run (stops by itself when this process ends).
if (process.env.FLOW_SIDECAR !== "off") {
  try {
    const sc = cp.spawn(process.execPath, ["image_sidecar.js"], { cwd: ROOT, stdio: "inherit", env: Object.assign({}, process.env, { SIDECAR_PARENT: String(process.pid), GITHUB_OUTPUT: "" }) });
    process.on("exit", () => { try { sc.kill(); } catch (e) {} });
  } catch (e) { console.log("::warning::background uploader not started: " + String(e && e.message).slice(0, 120)); }
}

// Continuous internet / GitHub watch (item 13): logs every offline / online event to long_debug/net_state.json and notes a cut-off previous run.
if (process.env.NET_WATCH !== "off") {
  try {
    const nw = cp.spawn(process.execPath, ["net_gate.js", "watch"], { cwd: ROOT, stdio: "inherit", env: Object.assign({}, process.env, { NET_PARENT: String(process.pid), GITHUB_OUTPUT: "" }) });
    process.on("exit", () => {
      try { nw.kill(); } catch (e) {}
      try { cp.spawnSync(process.execPath, ["net_gate.js", "end"], { cwd: ROOT, stdio: "ignore" }); } catch (e) {}   // only a run that ends by itself gets here
    });
  } catch (e) { console.log("::warning::internet watcher not started: " + String(e && e.message).slice(0, 120)); }
}

console.log("run_long_laptop.js: laptop patches applied (live Chrome, no pkill, batches of " + (process.env.LONG_CHUNK || "all") + " with a " + (process.env.FLOW_LONG_PAUSE_MIN || "4") + "-" + (process.env.FLOW_LONG_PAUSE_MAX || "8") + " min pause (max 10), ZAPI delay " + process.env.FLOW_DELAY_MIN + "-" + process.env.FLOW_DELAY_MAX + " s, same Flow tab for every batch (FLOW_REUSE_TAB=" + (process.env.FLOW_REUSE_TAB === "off" ? "off" : "on") + "), block waits 2-3 min (retries 1-2) and 5-7 min (retries 3-5), every image saved within ~5 s and uploaded to Drive in the background every ~45 s, random-site browsing in the waits " + (process.env.FLOW_PAUSE_BROWSE === "off" ? "off" : "on") + ", internet/GitHub watch " + (process.env.NET_WATCH === "off" ? "off" : "on (waits up to " + (process.env.LONG_NET_WAIT_MIN || "600") + " min)") + ")");
const FILE = path.join(ROOT, "run_long.js");
const m = new Module(FILE, module);
m.filename = FILE;
m.paths = Module._nodeModulePaths(ROOT);
require.cache[FILE] = m;
m._compile(src, FILE);
