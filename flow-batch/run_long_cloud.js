#!/usr/bin/env node
// Long landscape video on FLOW CLOUD (GitHub VM, Playwright Chromium under xvfb): run_long.js (rounds, cache folder long_images/scene_NNN.*)
// with the cloud changes applied IN MEMORY - run_long.js itself is not touched (the laptop wrapper run_long_laptop.js and --check keep working).
//
// Used only when the package says image_mode "cloud" (the default) - see .github/workflows/long_landscape.yml, job flow_cloud.
//
// What changes (every change must find its anchor exactly once, otherwise this script STOPS instead of running unpatched):
//   1. BROWSING DURING WAITS (the same idea as the laptop, pause_browse.js):
//      a) the wait before a block retry INSIDE a session ("unusual activity", reload Flow, submit again) is spent browsing random sites in a
//         temporary tab of the SAME browser (pause_browse.js waitBrowsing, patched into the generated copy run_flow_long.js). The Flow tab is
//         never closed, reloaded or navigated away for it; when the time is up the tab is closed, the Flow tab comes to the front and the retry
//         goes on in the same Flow project.
//      b) the wait BETWEEN two sessions (a fresh session after a block) has no browser open, so a short-lived Chromium browses instead
//         (pause_browse_cloud.js) and is closed before the next session starts.
//      Every wait still lasts its full time. Browsing is always on in the cloud: nothing (no variable, no flag) changes it.
//   2. Nothing else is changed: sessions, rounds, block retries, the image cache and the collected files work exactly as run_long.js does.
const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const Module = require("module");

const ROOT = __dirname;
const read = (n) => fs.readFileSync(path.join(ROOT, n), "utf8").replace(/\r\n/g, "\n");

// pause_browse.js only browses when this is "on"; the cloud always wants it.
process.env.FLOW_PAUSE_BROWSE = "on";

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

// (a) the generated run_flow_long.js: the wait before a block retry browses random sites. Same anchor and same call as patch 14 of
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

// (b) the wait between two sessions: no browser is open, a short-lived one browses (pause_browse_cloud.js), the rest is slept.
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

const src = patch(read("run_long.js").replace(/^#!.*\n/, ""), [
  { name: "wait between sessions browses", from: 'function sleepSec(s) { try { cp.spawnSync("sleep", [String(Math.max(0, Math.round(s)))]); } catch (e) {} }', to: "function sleepSec(s) { globalThis.__cloudSleep(s); }" },
  { name: "block retry wait inside a session browses", from: "fs.writeFileSync(path.join(ROOT, FLOW_SCRIPT), c);", to: "fs.writeFileSync(path.join(ROOT, FLOW_SCRIPT), globalThis.__cloudPatchFlow(c));" }
], "run_long.js");

console.log("run_long_cloud.js: cloud patches applied (random-site browsing during block retry waits and between sessions)");
const FILE = path.join(ROOT, "run_long.js");
const m = new Module(FILE, module);
m.filename = FILE;
m.paths = Module._nodeModulePaths(ROOT);
require.cache[FILE] = m;
m._compile(src, FILE);
