#!/usr/bin/env node
// Hindi Shorts on FLOW CLOUD (GitHub VM) with the DIRECT image engine: the SAME engine and settings the long landscape video uses
// (run_long_cloud.js), started on the Shorts batch runner (run_shorts_laptop.js) instead of the long one. run_shorts_laptop.js itself is not
// touched: only a few lines are changed IN MEMORY, exactly like run_long_cloud.js does with run_long_laptop.js.
//
// What it gives the Shorts job "Flow Cloud" (job flow in .github/workflows/shorts.yml, package image_mode "flow_cloud"):
//   - no ZAPI extension: every prompt is typed into Flow's own prompt box by run_flow_direct.js (human typing, FLOW_TYPE_MODE=type), one image
//     per prompt, the wait for one image is 7 minutes (FLOW_PROMPT_WAIT_SECONDS=420) because typing takes time;
//   - the project step of the redesigned Flow (project_rotation.js: Projects tab / New project, fresh Library per run), the Flow agent side
//     panel is closed so the normal prompt box and the settings chip are on the page (flow_helpers.js), the SAME Flow tab for every batch
//     (flow_tab_keep.js), no reload between batches;
//   - batches of 5 pictures, 45-90 s between two pictures, a random pause of 2-6 minutes between batches (spent browsing random sites like a
//     person, pause_browse.js), "unusual activity" retries inside the session as before;
//   - the pictures of every batch are kept in shorts_keep/ and put into downloads/final/scene_NN.* when the run ends (finalize), the same
//     files the "make" job already takes.
// Every value can be changed by the package (key flow_cloud, read by the workflow step "Flow settings from the package") or by repository
// variables; this file only supplies the defaults when the workflow passes nothing:
//   SHORTS_CHUNK 5 | SHORTS_PAUSE_MIN 2 | SHORTS_PAUSE_MAX 6 | FLOW_DELAY_MIN 45 | FLOW_DELAY_MAX 90 | FLOW_TYPE_MODE type |
//   SHORTS_BATCH_LIMIT_MIN 60 (one batch, room for the block retries) | SHORTS_BUDGET_MIN 205 (whole step).
// Started like the long job does: inside one xvfb display, after ensure_browser.js (the signed-in Playwright Chromium on port 9333, no extension):
//   xvfb-run -a bash -c "node ensure_browser.js && node run_shorts_cloud.js"
const fs = require("fs");
const path = require("path");
const Module = require("module");

const ROOT = __dirname;
const FILE = path.join(ROOT, "run_shorts_laptop.js");
let src = fs.readFileSync(FILE, "utf8").replace(/\r\n/g, "\n").replace(/^#!.*\n/, "");

const dflt = (k, v) => { if (!String(process.env[k] || "").trim()) process.env[k] = String(v); };
process.env.FLOW_ENGINE = "direct";
dflt("FLOW_TYPE_MODE", "type");               // type every prompt key by key (human_type.js)
dflt("FLOW_PROMPT_WAIT_SECONDS", "420");      // the wait for one image also covers the typing time
dflt("FLOW_DELAY_MIN", "45");
dflt("FLOW_DELAY_MAX", "90");
dflt("SHORTS_CHUNK", "5");
dflt("SHORTS_PAUSE_MIN", "2");
dflt("SHORTS_PAUSE_MAX", "6");
dflt("SHORTS_BATCH_LIMIT_MIN", "60");
dflt("SHORTS_BUDGET_MIN", "205");

const CHANGES = [
  // every batch runs the direct script instead of the extension script (same -r preloads: signed-in browser, same Flow tab), plus the human typing layer
  { name: "direct engine (no extension)", from: '"./flow_tab_keep.js", "run_flow_patched.js"]', to: '"./flow_tab_keep.js", "-r", "./human_type_preload.js", "run_flow_direct.js"]' },
  // the Shorts runner caps the pause between batches at 5 minutes; the long video engine pauses up to 6
  { name: "pause minimum cap", from: "const PAUSE_MIN = Math.min(5, Math.max(0, num(process.env.SHORTS_PAUSE_MIN, 1.5)));", to: "const PAUSE_MIN = Math.min(10, Math.max(0, num(process.env.SHORTS_PAUSE_MIN, 2)));" },
  { name: "pause maximum cap", from: "const PAUSE_MAX = Math.min(5, Math.max(PAUSE_MIN, num(process.env.SHORTS_PAUSE_MAX, 3)));", to: "const PAUSE_MAX = Math.min(10, Math.max(PAUSE_MIN, num(process.env.SHORTS_PAUSE_MAX, 6)));" },
  // the direct script has its own time budget per batch (FLOW_MAX_WAIT_MIN, default 90): give it the batch limit of the runner
  { name: "batch time budget", from: "FLOW_STEP_LIMIT_MIN: String(limit),", to: "FLOW_STEP_LIMIT_MIN: String(limit),\n      FLOW_MAX_WAIT_MIN: String(limit)," }
];
for (const c of CHANGES) {
  const n = src.split(c.from).length - 1;
  if (n !== 1) {
    console.error("::error::run_shorts_cloud.js: '" + c.name + "' found its anchor " + n + " time(s) in run_shorts_laptop.js (expected 1) - stopping. run_shorts_laptop.js changed; this wrapper needs an update.");
    process.exit(1);
  }
  src = src.replace(c.from, () => c.to);
}
console.log("run_shorts_cloud.js: Shorts batches on Flow Cloud with the DIRECT engine (typed prompts, no ZAPI extension; batches of " + process.env.SHORTS_CHUNK +
  ", " + process.env.FLOW_DELAY_MIN + "-" + process.env.FLOW_DELAY_MAX + " s between pictures, " + process.env.SHORTS_PAUSE_MIN + "-" + process.env.SHORTS_PAUSE_MAX +
  " min between batches, type mode " + process.env.FLOW_TYPE_MODE + ", same Flow tab for every batch)");

const m = new Module(FILE, module);
m.filename = FILE;
m.paths = Module._nodeModulePaths(ROOT);
require.cache[FILE] = m;
m._compile(src, FILE);
