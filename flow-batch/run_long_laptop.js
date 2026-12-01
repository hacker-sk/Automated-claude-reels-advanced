#!/usr/bin/env node
// Long landscape video on the HOME LAPTOP: run_long.js (rounds, one session for all prompts, cache folder long_images/scene_NNN.*) with
// the changes the laptop needs, applied IN MEMORY - run_long.js itself is not touched (the old cloud way and --check keep working).
//
// What changes (every change must find its anchor exactly once, otherwise this script STOPS instead of running unpatched, because the
// unpatched script would kill all Chrome windows with pkill):
//   1. Each session is  node -r ./use_profile_session.js run_flow_patched_long.js  with FLOW_LAUNCH=live: it attaches to the signed-in real
//      Chrome that ensure_browser.js opened (the same way "Flow Batch Images" works). run_flow_patched_long.js is a generated copy of
//      run_flow_patched.js that patches run_flow_long.js (= run_flow.js with the long wait, written by run_long.js) instead of run_flow.js.
//   2. No pkill (it would close the signed-in Chrome and YOUR Chrome), no deleting the old Chromium profile, no touching <home>/Downloads.
//   3. A portable sleep (the old one calls the Linux command sleep).
//   4. run_long.js's own submit retry is dropped: run_flow_patched.js already has a better one (reload Flow, settings again, fresh extension page).
//   5. "No signed-in browser" / "Session expired" count as a setup problem: the run stops at once instead of repeating rounds.
const fs = require("fs");
const path = require("path");
const Module = require("module");

const ROOT = __dirname;
const read = (n) => fs.readFileSync(path.join(ROOT, n), "utf8").replace(/\r\n/g, "\n");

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

// 1) generated copy of run_flow_patched.js that works on run_flow_long.js
const fp = patch(read("run_flow_patched.js"), [
  { name: "patched -> long source", from: 'const FILE = path.join(__dirname, "run_flow.js");', to: 'const FILE = path.join(__dirname, "run_flow_long.js");' }
], "run_flow_patched.js");
fs.writeFileSync(path.join(ROOT, "run_flow_patched_long.js"), fp);

// 2) run_long.js with the laptop changes
const src = patch(read("run_long.js").replace(/^#!.*\n/, ""), [
  { name: "sleep", from: 'function sleepSec(s) { try { cp.spawnSync("sleep", [String(Math.max(0, Math.round(s)))]); } catch (e) {} }',
    to: 'function sleepSec(s) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, Math.round(s)) * 1000); } catch (e) {} }' },
  { name: "submit retry (drop, 1)", from: "const c = b.replace(oldSubmit, newSubmit);", to: "const c = b; // laptop: run_flow_patched.js has its own submit recovery" },
  { name: "submit retry (drop, 2)", from: 'if (c === b) console.log("::warning::run_flow.js submit retry not patched (text changed?), a blocked extension page is not reopened");', to: "" },
  { name: "keep the profile folders", from: 'for (const d of ["downloads", "debug", "profile"]) rm(path.join(ROOT, d));', to: 'for (const d of ["downloads", "debug"]) rm(path.join(ROOT, d));' },
  { name: "never touch Downloads", from: 'rm(path.join(os.homedir(), "Downloads"));', to: "// laptop: the Downloads folder is never touched" },
  { name: "session command", from: 'const r = cp.spawnSync("node", [FLOW_SCRIPT], {', to: 'const r = cp.spawnSync("node", ["-r", "./use_profile_session.js", "run_flow_patched_long.js"], {' },
  { name: "live mode", from: "FLOW_BLOCK_RETRIES: String(INSESSION) };", to: 'FLOW_BLOCK_RETRIES: String(INSESSION), FLOW_LAUNCH: "live" };' },
  { name: "no pkill", from: 'try { cp.spawnSync("pkill", ["-f", "chrom"]); } catch (e) {}', to: "// laptop: the signed-in Chrome stays open between sessions" },
  { name: "fatal browser errors", from: "Invalid model|Unknown aspect/i;", to: "Invalid model|Unknown aspect|No signed-in browser|Session expired/i;" }
], "run_long.js");

console.log("run_long_laptop.js: laptop patches applied (live Chrome, no pkill, no Downloads cleanup)");
const FILE = path.join(ROOT, "run_long.js");
const m = new Module(FILE, module);
m.filename = FILE;
m.paths = Module._nodeModulePaths(ROOT);
require.cache[FILE] = m;
m._compile(src, FILE);
