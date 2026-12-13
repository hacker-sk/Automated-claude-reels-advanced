#!/usr/bin/env node
// Long landscape video on FLOW CLOUD (GitHub VM, Playwright Chromium under xvfb): run_long.js (rounds, cache folder long_images/scene_NNN.*)
// with the cloud changes applied IN MEMORY - run_long.js itself is not touched (the laptop wrapper run_long_laptop.js and --check keep working).
//
// Used only when the package says image_mode "cloud" (the default) - see .github/workflows/long_landscape.yml, job flow_cloud.
//
// What changes (every change must find its anchor exactly once, otherwise this script STOPS instead of running unpatched):
//   1. BATCHES OF 20 (fixed here, nothing overrides it): the missing prompts are made in batches of 20, each batch in its own fresh Flow session
//      (run_long.js starts a new browser for every batch). After every batch except the last one the run waits a RANDOM 2 to 6 minutes.
//   2. BROWSER WARM-UP (pause_browse.js / pause_browse_cloud.js): random image / art / design sites (warm_sites.js), curved mouse paths, small
//      scrolls, a click on a plain same-site link now and then, media muted, pop-ups and downloads blocked. It runs
//      a) at the START of every fresh Flow session (also the first one when the job starts): 1 to 2.5 minutes in a short-lived browser,
//         then the session opens Flow;
//      b) during the 2-6 minute pause between batches (short-lived browser);
//      c) during the wait between two sessions after a block (short-lived browser);
//      d) during the wait before a block retry INSIDE a session ("unusual activity", reload Flow, submit again): a temporary tab of the SAME
//         browser (pause_browse.js waitBrowsing, patched into the generated copy run_flow_long.js). The Flow tab is never closed, reloaded
//         or navigated away for it; when the time is up the tab is closed, the Flow tab comes to the front and the retry goes on in the same
//         Flow project.
//      Every wait still lasts its full time. Browsing is always on in the cloud: nothing (no variable, no flag) changes it.
//   3. Nothing else is changed: sessions, rounds, block retries, the image cache and the collected files work exactly as run_long.js does.
const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const Module = require("module");

const ROOT = __dirname;
const read = (n) => fs.readFileSync(path.join(ROOT, n), "utf8").replace(/\r\n/g, "\n");

// Fixed here (nothing in the workflow or the repository variables changes these).
process.env.FLOW_PAUSE_BROWSE = "on";
process.env.LONG_CHUNK = "20";

function patch(src, list, label) {
  for (const p of list) {
    const n = src.split(p.from).length - 1;
    if (n !== 1) {
      console.error("::error::run_long_cloud.js: patch '" + p.name + "' found its anchor " + n + " time(s) in " + label + " (expected 1) - stopping. run_long.js changed; this wrapper needs an update.");
      process.exit(1);
    }
    src = src.replace(p.from, () => p.to);
  }
  return src;
}

// (d) the generated run_flow_long.js: the wait before a block retry browses random sites. Same anchor and same call as patch 14 of
// run_flow_patched.js (the laptop). Without the anchor the wait stays a plain wait and a warning is printed.
const PB_ANCHOR = "    await flow.waitForTimeout(waitMs);";
const PB_TO = "    await require(\"./pause_browse\").waitBrowsing(context, flow, waitMs);";
globalThis.__cloudPatchFlow = function (src) {
  const n = src.split(PB_ANCHOR).length - 1;
  if (n !== 1) {
    console.log("::warning::run_flow_long.js: the block retry wait was NOT patched for browsing (anchor found " + n + " times) - it stays a plain wait");
    return src;
  }
  console.log("run_flow_long.js patch applied: random-site browsing during the block retry waits (cloud)");
  return src.replace(PB_ANCHOR, () => PB_TO);
};

// (b, c) a wait with no browser open: a short-lived one browses (pause_browse_cloud.js), the rest is slept.
globalThis.__cloudSleep = function (s) {
  const t0 = Date.now();
  if (s >= 40) {
    try {
      cp.spawnSync(process.execPath, ["pause_browse_cloud.js", String(Math.round(s))], { cwd: ROOT, stdio: "inherit", timeout: (s + 90) * 1000, killSignal: "SIGKILL" });
    } catch (e) { console.log("::warning::pause browsing could not run: " + String(e && e.message).slice(0, 120)); }
  }
  const left = s - (Date.now() - t0) / 1000;
  if (left > 0.5) { try { cp.spawnSync("sleep", [String(Math.round(left))]); } catch (e) {} }
};

// (a) warm-up at the start of every fresh Flow session: 60 to 150 seconds of browsing, then the session opens Flow.
globalThis.__cloudWarmStart = function () {
  const s = Math.round(60 + Math.random() * 90);
  console.log("== browser warm-up before the Flow session: " + s + " s of random-site browsing");
  globalThis.__cloudSleep(s);
};

// (1) pause between batches: random 2 to 6 minutes, spent browsing.
const PAUSE_TO = [
  "runChunk(passNo, ci, miss.slice(i, i + CHUNK));",
  "    if (!blocked && !fatal && i + CHUNK < miss.length) {",
  "      const pauseS = Math.round((2 + Math.random() * 4) * 60);",
  "      const leftB = BUDGET_MS - (Date.now() - started);",
  "      if (leftB < (pauseS + 12 * 60) * 1000) { outOfTime = true; console.log(\"::warning::not enough time budget left for the pause and another batch - stopping here (the images made so far are kept)\"); break; }",
  "      console.log(\"== pause \" + (pauseS / 60).toFixed(1) + \" min before the next batch of \" + CHUNK + \" (\" + (miss.length - i - CHUNK) + \" image(s) still to make in this round). Random-site browsing runs during the pause.\");",
  "      sleepSec(pauseS);",
  "    }"
].join("\n");

const src = patch(read("run_long.js").replace(/^#!.*\n/, ""), [
  { name: "wait between sessions browses", from: 'function sleepSec(s) { try { cp.spawnSync("sleep", [String(Math.max(0, Math.round(s)))]); } catch (e) {} }', to: "function sleepSec(s) { globalThis.__cloudSleep(s); }" },
  { name: "block retry wait inside a session browses", from: "fs.writeFileSync(path.join(ROOT, FLOW_SCRIPT), c);", to: "fs.writeFileSync(path.join(ROOT, FLOW_SCRIPT), globalThis.__cloudPatchFlow(c));" },
  { name: "warm-up at the start of every session", from: 'const r = cp.spawnSync("node", [FLOW_SCRIPT], {', to: 'globalThis.__cloudWarmStart();\n  const r = cp.spawnSync("node", [FLOW_SCRIPT], {' },
  { name: "pause between batches", from: "runChunk(passNo, ci, miss.slice(i, i + CHUNK));", to: PAUSE_TO }
], "run_long.js");

console.log("run_long_cloud.js: cloud patches applied (batches of 20, random 2-6 min pause between batches, browser warm-up at every session start, during pauses and during block waits)");
const FILE = path.join(ROOT, "run_long.js");
const m = new Module(FILE, module);
m.filename = FILE;
m.paths = Module._nodeModulePaths(ROOT);
require.cache[FILE] = m;
m._compile(src, FILE);
