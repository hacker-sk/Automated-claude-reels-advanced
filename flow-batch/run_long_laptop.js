#!/usr/bin/env node
// Long landscape video on the HOME LAPTOP: run_long.js (rounds, cache folder long_images/scene_NNN.*) with the changes the laptop needs,
// applied IN MEMORY - run_long.js itself is not touched (the old cloud way and --check keep working).
//
// What changes (every change must find its anchor exactly once, otherwise this script STOPS instead of running unpatched, because the
// unpatched script would kill all Chrome windows with pkill):
//   1. Each batch is  node -r ./use_profile_session.js run_flow_patched_long.js  with FLOW_LAUNCH=live: it attaches to the signed-in real
//      Chrome that ensure_browser.js opened (the same way "Flow Batch Images" works). run_flow_patched_long.js is a generated copy of
//      run_flow_patched.js that patches run_flow_long.js (= run_flow.js with the long wait, written by run_long.js) instead of run_flow.js.
//   2. No pkill (it would close the signed-in Chrome and YOUR Chrome), no deleting the old Chromium profile, no touching <home>/Downloads.
//   3. A portable sleep (the old one calls the Linux command sleep).
//   4. run_long.js's own submit retry is dropped: run_flow_patched.js already has a better one (reload Flow, settings again, fresh extension page).
//   5. "No signed-in browser" / "Session expired" count as a setup problem: the run stops at once instead of repeating rounds.
//   6. BATCHES WITH PAUSES (one run, one signed-in Chrome that stays open the whole time): the prompts are made in batches of LONG_CHUNK
//      (the workflow default is 30). After every batch except the last one the run waits FLOW_LONG_PAUSE_MIN minutes (default 10, plus a
//      random 0-20 %) and then starts the next batch. A pause is skipped when the time budget could not fit it plus another batch.
//      FLOW_LONG_PAUSE_MIN=0 switches the pause off.
//   7. After EVERY batch the images made so far are copied to Google Drive (drive_upload.js, folder LONG_DRIVE_SUB, needs RCLONE_CONF).
//      Nothing is deleted by this; a failed upload only logs a warning. The workflow's final upload step still does the checked copy that
//      allows the laptop files to be deleted.
//   8. The Flow warm-up (2-3 throwaway images) runs only in the FIRST batch of this process; later batches skip it. Set
//      FLOW_LONG_WARMUP_EACH=true to warm up before every batch again.
//   9. The wait for ONE batch is capped at max(90 min, 4 min per prompt of the batch) instead of the whole remaining budget.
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

// Code that is put into run_long.js (as text) by the patches below.
const SLEEP_TO = [
  'function sleepSec(s) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, Math.round(s)) * 1000); } catch (e) {} }',
  'let laptopChunkNo = 0;',
  '// warm-up only before the first batch of this process (FLOW_LONG_WARMUP_EACH=true: before every batch). "" = the config.json default.',
  'function laptopWarmup() { laptopChunkNo += 1; return (laptopChunkNo > 1 && process.env.FLOW_LONG_WARMUP_EACH !== "true") ? "0" : (process.env.FLOW_COOLDOWN_IMAGES || ""); }'
].join("\n");

const UPLOAD_TO = [
  'console.log("session " + ci + " kept " + got + " of " + list.length + " new image(s)" + (blocked ? " | Flow blocked this session" : ""));',
  '  // laptop: copy what exists so far to Google Drive after EVERY batch (nothing is deleted here; the workflow does the checked final copy)',
  '  try {',
  '    const dsub = process.env.LONG_DRIVE_SUB || "";',
  '    if (dsub && (process.env.RCLONE_CONF || "").trim() && fs.existsSync(CACHE) && fs.readdirSync(CACHE).length) {',
  '      console.log("Uploading the images made so far to Google Drive (" + dsub + ")");',
  '      const up = cp.spawnSync("node", ["drive_upload.js", dsub], { cwd: ROOT, stdio: "inherit", env: Object.assign({}, process.env, { UPLOAD_SRC: CACHE, GITHUB_OUTPUT: "" }) });',
  '      console.log(up.status === 0 ? "Drive copy after this batch: verified" : "::warning::Drive upload after this batch was not confirmed (the final upload step tries again)");',
  '    }',
  '  } catch (e) { console.log("::warning::Drive upload after the batch failed to run: " + String(e && e.message).slice(0, 160)); }'
].join("\n");

const PAUSE_TO = [
  'runChunk(passNo, ci, miss.slice(i, i + CHUNK));',
  '    if (!blocked && !fatal && i + CHUNK < miss.length) {',
  '      const pm = Math.max(0, parseFloat(process.env.FLOW_LONG_PAUSE_MIN || "10") || 0);',
  '      if (pm > 0) {',
  '        const pauseS = Math.round(pm * 60 + Math.random() * pm * 12);',
  '        const leftB = BUDGET_MS - (Date.now() - started);',
  '        if (leftB < (pauseS + 15 * 60) * 1000) { outOfTime = true; console.log("::warning::not enough time budget left for the pause and another batch - stopping here (the images made so far are kept)"); break; }',
  '        console.log("== pause " + Math.round(pauseS / 60) + " min before the next batch of " + CHUNK + " (" + (miss.length - i - CHUNK) + " image(s) still to make in this round). Chrome stays open.");',
  '        sleepSec(pauseS);',
  '      }',
  '    }'
].join("\n");

// 2) run_long.js with the laptop changes
const src = patch(read("run_long.js").replace(/^#!.*\n/, ""), [
  { name: "sleep (+ warm-up helper)", from: 'function sleepSec(s) { try { cp.spawnSync("sleep", [String(Math.max(0, Math.round(s)))]); } catch (e) {} }', to: SLEEP_TO },
  { name: "submit retry (drop, 1)", from: "const c = b.replace(oldSubmit, newSubmit);", to: "const c = b; // laptop: run_flow_patched.js has its own submit recovery" },
  { name: "submit retry (drop, 2)", from: 'if (c === b) console.log("::warning::run_flow.js submit retry not patched (text changed?), a blocked extension page is not reopened");', to: "" },
  { name: "keep the profile folders", from: 'for (const d of ["downloads", "debug", "profile"]) rm(path.join(ROOT, d));', to: 'for (const d of ["downloads", "debug"]) rm(path.join(ROOT, d));' },
  { name: "never touch Downloads", from: 'rm(path.join(os.homedir(), "Downloads"));', to: "// laptop: the Downloads folder is never touched" },
  { name: "cap the wait of one batch", from: "const waitMin = Math.max(10, Math.floor((BUDGET_MS - (Date.now() - started)) / 60000));", to: "const waitMin = Math.max(10, Math.min(Math.max(90, list.length * 4), Math.floor((BUDGET_MS - (Date.now() - started)) / 60000)));" },
  { name: "session command", from: 'const r = cp.spawnSync("node", [FLOW_SCRIPT], {', to: 'const r = cp.spawnSync("node", ["-r", "./use_profile_session.js", "run_flow_patched_long.js"], {' },
  { name: "live mode + warm-up only in the first batch", from: "FLOW_BLOCK_RETRIES: String(INSESSION) };", to: 'FLOW_BLOCK_RETRIES: String(INSESSION), FLOW_LAUNCH: "live", FLOW_COOLDOWN_IMAGES: laptopWarmup() };' },
  { name: "no pkill", from: 'try { cp.spawnSync("pkill", ["-f", "chrom"]); } catch (e) {}', to: "// laptop: the signed-in Chrome stays open between batches" },
  { name: "upload after every batch", from: 'console.log("session " + ci + " kept " + got + " of " + list.length + " new image(s)" + (blocked ? " | Flow blocked this session" : ""));', to: UPLOAD_TO },
  { name: "pause between batches", from: "runChunk(passNo, ci, miss.slice(i, i + CHUNK));", to: PAUSE_TO },
  { name: "fatal browser errors", from: "Invalid model|Unknown aspect/i;", to: "Invalid model|Unknown aspect|No signed-in browser|Session expired/i;" }
], "run_long.js");

console.log("run_long_laptop.js: laptop patches applied (live Chrome, no pkill, batches of " + (process.env.LONG_CHUNK || "all") + " with a " + (process.env.FLOW_LONG_PAUSE_MIN || "10") + " min pause, Drive upload after every batch)");
const FILE = path.join(ROOT, "run_long.js");
const m = new Module(FILE, module);
m.filename = FILE;
m.paths = Module._nodeModulePaths(ROOT);
require.cache[FILE] = m;
m._compile(src, FILE);
