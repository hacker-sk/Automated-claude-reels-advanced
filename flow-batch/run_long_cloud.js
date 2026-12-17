#!/usr/bin/env node
// Long landscape video on FLOW CLOUD (GitHub VM): the SAME engine as the laptop job (run_long_laptop.js: one live browser, one Flow tab for
// every batch, batches with pauses, background save + Google Drive upload, internet watch, random-site browsing in every wait), started on
// the VM instead of the home laptop. run_long_laptop.js itself is not touched: only its timing values are changed IN MEMORY.
//
// Used when the package says image_mode "cloud" (the default) - see .github/workflows/long_landscape.yml, job flow_cloud - AND, since
// 2026-12-15, by the LAPTOP job of the same workflow (job flow, image_mode "laptop"), so the home laptop makes its images exactly the way
// Flow Cloud does: the laptop job sets FLOW_ENGINE=direct and FLOW_NO_EXT=1 (ensure_browser.js then starts the real Chrome without extensions)
// and starts this file instead of run_long_laptop.js. Every setting below therefore applies to both places; change it here once.
//
// IMAGE ENGINE (2026-12-14): image_engine.txt (one word) or the variable FLOW_ENGINE picks how the images are made on the VM:
//   direct     every prompt is typed into Flow's own prompt box by run_flow_direct.js. The ZAPI extension is NOT in the browser at all:
//              ensure_browser.js starts Chromium with --disable-extensions (it reads the same switch). The prompt is TYPED key by key
//              (human_type.js: varying speed, pauses, hesitation inside words, rare corrected typos; FLOW_TYPE_MODE=type is the default here,
//              mixed / paste are still possible) and the wait for one image is 7 minutes (typing takes time), FLOW_PROMPT_WAIT_SECONDS.
//   extension  (anything else / missing) the old way: run_flow_patched_long.js drives the ZAPI FLOW extension.
//
// CAMOUFOX (2026-12-15): FLOW_BROWSER=camoufox (set by the flow_cloud job) makes every batch run in Camoufox (stealth Firefox) instead of
// Chromium. Direct engine only (the ZAPI extension is a Chrome extension). Camoufox has no CDP, so the batches cannot attach to a shared
// browser from separate processes. Default (CAMOUFOX_SHARED unset or 1): this file starts camoufox_host.js, ONE process that owns ONE Camoufox
// browser for the whole run and runs every batch inside itself; the batch command of run_long_laptop.js becomes  node camoufox_host.js batch
// (sends the batch to the host and waits). Result = the Chromium behaviour: one browser, one login, one Flow tab, batches one after another
// without a reload; Flow is loaded again only after a blocked batch (all in-session retries used) and in the first batch of every pass (pass 2
// is a new process = a new browser). CAMOUFOX_SHARED=0: old way, every batch starts its own Camoufox (camoufox_session.js).
// 2026-12-16: the PAUSE between batches and the wait before an extra attempt (pause_browse.js attaches over CDP, which Firefox does not have)
// now run inside the host too:  node camoufox_host.js pause <seconds>  -> the host browses random sites in its own browser, like Chromium.
// If the pause command is not found in run_long_laptop.js this only logs a warning and the pauses are plain waits.
//
// Differences to the old laptop settings (all fixed here, nothing in the workflow or the repository variables changes them):
//   - batches of RANDOM size, 2 to 7 images (2026-12-17, long_random_batches.js; FLOW_BATCH_MIN / FLOW_BATCH_MAX change the range,
//     FLOW_RANDOM_BATCH=off goes back to fixed batches of 5). Before: fixed batches of 5 (2026-12-14, was 20: Flow blocked the account with
//     "unusual activity" after ~15 images in 10 minutes; the last batch makes whatever is left), not 26;
//   - the "random delay" between two images of a batch is 45 to 90 seconds (2026-12-14, was 5-15 s; the laptop used 5-15). Speed does not
//     matter for this video, finishing all images does. (Extension engine: the browser stays on the Flow tab during these delays, because the
//     extension works on the active tab. Direct engine: waits of a minute or more are spent browsing in a temporary tab.)
//   - a random pause of 2 to 6 minutes between batches, not 1.5 to 2.5. The pause is spent browsing random sites like a person (pause_browse.js
//     attaches to the live browser on port 9333: it reads the screen, scrolls long and short, hovers and clicks real titles / buttons, types a
//     search into a site's search box with the same human typing, then closes its temporary tab and brings the Flow tab back);
//   - on the VM the browser is Playwright's Chromium (with the ZAPI extension loaded from its folder only in the extension engine)
//     (FLOW_BROWSER=chromium, set by the workflow), started by ensure_browser.js under xvfb, because the VM has no hand-installed Chrome.
//     On the laptop it is the real signed-in Chrome (hidden window), started by ensure_browser.js without extensions (FLOW_NO_EXT=1).
// Everything else is as on the laptop: ALL batches of a pass use the same Flow session and the same Flow tab (no reload between batches); Flow
// is reloaded only after the 5 in-session "unusual activity" retries are used up, and then the workflow's pass 2 starts a fresh browser.
const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const Module = require("module");
require("./flow_guard"); // stop after repeated blocks, save each image at once (see flow_guard.js); must load before anything is compiled or started

const ROOT = __dirname;
const FILE = path.join(ROOT, "run_long_laptop.js");
let src = fs.readFileSync(FILE, "utf8").replace(/\r\n/g, "\n").replace(/^#!.*\n/, "");

const ENGINE = (() => {
  const e = String(process.env.FLOW_ENGINE || "").trim().toLowerCase();
  if (e) return e;
  try { return fs.readFileSync(path.join(ROOT, "image_engine.txt"), "utf8").trim().toLowerCase(); } catch (x) { return ""; }
})();
const DIRECT = ENGINE === "direct";
const CAMOUFOX = String(process.env.FLOW_BROWSER || "").trim().toLowerCase() === "camoufox";
const SHARED = CAMOUFOX && String(process.env.CAMOUFOX_SHARED || "1").trim() !== "0";
const WHERE = process.env.FLOW_NO_EXT === "1" ? "on the home LAPTOP" : "on the VM";
const RANDOM_BATCH = String(process.env.FLOW_RANDOM_BATCH || "on").trim().toLowerCase() !== "off";
if (CAMOUFOX && !DIRECT) {
  console.error("::error::run_long_cloud.js: FLOW_BROWSER=camoufox needs the direct image engine (FLOW_ENGINE=direct or image_engine.txt = direct): the ZAPI extension cannot run in Firefox.");
  process.exit(1);
}
if (DIRECT) {
  process.env.FLOW_ENGINE = "direct";
  if (!process.env.FLOW_TYPE_MODE) process.env.FLOW_TYPE_MODE = "type";                 // type every prompt key by key (human_type.js)
  if (!process.env.FLOW_PROMPT_WAIT_SECONDS) process.env.FLOW_PROMPT_WAIT_SECONDS = "420"; // the wait for one image also covers the typing time
}

const CHANGES = [
  { name: "batch size 5", from: 'LONG_CHUNK: "26",', to: 'LONG_CHUNK: "5",' },
  { name: "pause minimum 2 min", from: 'FLOW_LONG_PAUSE_MIN: "1.5",', to: 'FLOW_LONG_PAUSE_MIN: "2",' },
  { name: "pause maximum 6 min", from: 'FLOW_LONG_PAUSE_MAX: "2.5",', to: 'FLOW_LONG_PAUSE_MAX: "6",' },
  { name: "delay minimum 45 s", from: 'FLOW_DELAY_MIN: "5",', to: 'FLOW_DELAY_MIN: "45",' },
  { name: "delay maximum 90 s", from: 'FLOW_DELAY_MAX: "15",', to: 'FLOW_DELAY_MAX: "90",' }
];
// Random batch sizes (long_random_batches.js, 2026-12-17): its patches are appended to the list run_long_laptop.js applies to run_long.js in memory.
// FLOW_RANDOM_BATCH=off -> not hooked in, fixed batches of 5.
if (RANDOM_BATCH) CHANGES.push({ name: "random batch sizes (hook)", from: '], "run_long.js");', to: '].concat(require("./long_random_batches.js")), "run_long.js");' });
// Direct engine: every batch runs run_flow_direct.js instead of the extension script (same -r preloads: signed-in browser, same Flow tab),
// plus human_type_preload.js, which makes its typing human (human_type.js).
if (DIRECT) CHANGES.push({ name: "direct engine (no extension)", from: '"./flow_tab_keep.js", "run_flow_patched_long.js"]', to: '"./flow_tab_keep.js", "-r", "./human_type_preload.js", "run_flow_direct.js"]' });
for (const c of CHANGES) {
  const n = src.split(c.from).length - 1;
  if (n !== 1) {
    console.error("::error::run_long_cloud.js: '" + c.name + "' found its anchor " + n + " time(s) in run_long_laptop.js (expected 1) - stopping. run_long_laptop.js changed; this wrapper needs an update.");
    process.exit(1);
  }
  src = src.replace(c.from, () => c.to);
}

// Camoufox, shared browser: starts camoufox_host.js and waits (synchronously: the code below runs spawnSync batches) until its browser is up.
function startCamoufoxHost() {
  const stateFile = path.join(ROOT, "long_debug", "camoufox_host.json");
  const failFile = path.join(ROOT, "long_debug", "camoufox_host.failed");
  try { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.rmSync(stateFile, { force: true }); fs.rmSync(failFile, { force: true }); } catch (e) {}
  const host = cp.spawn(process.execPath, ["camoufox_host.js"], { cwd: ROOT, stdio: "inherit", env: process.env });
  host.unref();
  const sleepMs = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) {} };
  const end = Date.now() + 180000;
  while (!fs.existsSync(stateFile)) {
    if (fs.existsSync(failFile)) {
      console.error("::error::run_long_cloud.js: the Camoufox host could not start the browser: " + (() => { try { return fs.readFileSync(failFile, "utf8"); } catch (e) { return ""; } })());
      try { host.kill(); } catch (e) {}
      process.exit(1);
    }
    if (Date.now() > end) {
      console.error("::error::run_long_cloud.js: the Camoufox host was not ready after 180 s.");
      try { host.kill(); } catch (e) {}
      process.exit(1);
    }
    sleepMs(500);
  }
  // end of the run: the host saves the Google cookies, closes the browser and ends (synchronous, so the step does not end before that)
  process.on("exit", () => {
    try { cp.spawnSync(process.execPath, ["camoufox_host.js", "stop"], { cwd: ROOT, stdio: "inherit", env: process.env, timeout: 90000 }); } catch (e) {}
    try { host.kill(); } catch (e) {}
  });
}

if (CAMOUFOX && SHARED) {
  // The batch command becomes  node camoufox_host.js batch  (the host runs run_flow_direct.js inside the one shared browser).
  const A = '["-r", "./use_profile_session.js", "-r", "./flow_tab_keep.js", "-r", "./human_type_preload.js", "run_flow_direct.js"]';
  const n = src.split(A).length - 1;
  if (n !== 1) {
    console.error("::error::run_long_cloud.js: camoufox batch command found " + n + " time(s) in run_long_laptop.js (expected 1) - stopping. run_long_laptop.js changed; this wrapper needs an update.");
    process.exit(1);
  }
  src = src.replace(A, () => '["camoufox_host.js", "batch"]');
  // The pause between batches / the wait before an extra attempt: pause_browse.js would attach over CDP (port 9333), which Firefox does not have,
  // so it could only wait. The host browses in its own browser instead. Not found = only a warning: the pauses are then plain waits.
  const P = '["pause_browse.js", String(Math.round(s))]';
  const np = src.split(P).length - 1;
  if (np === 1) {
    src = src.replace(P, () => '["camoufox_host.js", "pause", String(Math.round(s))]');
    console.log("run_long_cloud.js: pauses between batches browse inside the Camoufox host (camoufox_host.js pause)");
  } else {
    console.log("::warning::run_long_cloud.js: the pause command was found " + np + " time(s) in run_long_laptop.js (expected 1) - the pauses between batches will be plain waits (no browsing). run_long_laptop.js changed; this wrapper needs an update.");
  }
  startCamoufoxHost();
  console.log("run_long_cloud.js: CAMOUFOX browser - ONE shared browser for all batches (camoufox_host.js); every batch is sent to the host");
} else if (CAMOUFOX) {
  // Old way (CAMOUFOX_SHARED=0): the batch preload use_profile_session.js (attaches to Chromium over CDP) becomes camoufox_session.js
  // (starts its own Camoufox). Every occurrence is replaced (the spawn line may exist more than once); at least one must exist.
  const A = '"./use_profile_session.js"';
  const n = src.split(A).length - 1;
  if (n < 1) {
    console.error("::error::run_long_cloud.js: camoufox swap found " + A + " " + n + " times in run_long_laptop.js (expected 1 or more) - stopping. run_long_laptop.js changed; this wrapper needs an update.");
    process.exit(1);
  }
  src = src.split(A).join('"./camoufox_session.js"');
  console.log("run_long_cloud.js: CAMOUFOX browser - " + n + " batch preload(s) use_profile_session.js -> camoufox_session.js (every batch starts its own Camoufox)");
}
console.log("run_long_cloud.js: laptop engine " + WHERE + " (" + (RANDOM_BATCH ? "random batches of " + (process.env.FLOW_BATCH_MIN || "2") + "-" + (process.env.FLOW_BATCH_MAX || "7") + " images" : "batches of 5") + ", 45-90 s between images, random 2-6 min pause with human-like browsing, same Flow session for every batch) | image engine: " + (DIRECT ? "DIRECT (Flow's own prompt box, human typing, no ZAPI extension in the browser; type mode " + process.env.FLOW_TYPE_MODE + ")" : "extension (ZAPI FLOW)") + " | browser: " + (CAMOUFOX ? (SHARED ? "CAMOUFOX (Firefox), one shared browser" : "CAMOUFOX (Firefox), one browser per batch") : "Chromium/Chrome"));

const m = new Module(FILE, module);
m.filename = FILE;
m.paths = Module._nodeModulePaths(ROOT);
require.cache[FILE] = m;
m._compile(src, FILE);
