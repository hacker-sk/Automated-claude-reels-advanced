"use strict";
// Safety guard for the Flow runners. Like the run_*_cloud.js wrappers it changes sources IN MEMORY.
//   1. STOP after FLOW_BLOCK_STOP (3) "unusual activity" notices in a row: no more retries, batches, rounds or passes in this run.
//      A saved image resets the count. Nothing restarts the run by itself.
//   2. Flow's placeholder (perlin.png) is never taken for a generated image (it made prompt 1 of a batch be sent twice).
//   3. Long video: every image is saved to long_images/ at once, so a cancelled run does not lose it.
//   4. Long video: a real block stays a block when the network also dropped during the session.
// Loaded by one require; child node processes get it through NODE_OPTIONS.
// 2026-12-19: the anchor of edit 2 follows run_flow_direct.js (onResponse now keeps the full address in a variable called full).
const fs = require("fs");
const path = require("path");
const Module = require("module");

const SELF = __filename.replace(/\\/g, "/");
const STATE = path.join(__dirname, "long_debug", "block_streak.json");
const LIMIT = Math.max(1, parseInt(process.env.FLOW_BLOCK_STOP || "3", 10) || 3);
// One count per workflow run (and attempt), shared by every process of the run.
const RUN = process.env.GITHUB_RUN_ID ? process.env.GITHUB_RUN_ID + "-" + (process.env.GITHUB_RUN_ATTEMPT || "1") : "local";

function read() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE, "utf8"));
    if (s.run === RUN && (RUN !== "local" || Date.now() - s.at < 6 * 3600000)) return s;
  } catch (e) {}
  return { run: RUN, streak: 0 };
}
function write(streak) {
  try { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify({ run: RUN, streak, at: Date.now() })); }
  catch (e) { console.log("::warning::flow_guard.js: could not write the block count: " + e.message); }
}
const stopped = () => read().streak >= LIMIT;
function hit() {
  const n = read().streak + 1;
  write(n);
  console.log("::warning::'unusual activity' " + n + " of " + LIMIT + " in a row");
  if (n >= LIMIT) console.log("::error::" + LIMIT + " blocks in a row: stopping the whole run. The images made so far are kept.");
}
function saved() { const s = read().streak; if (s > 0 && s < LIMIT) write(0); }
module.exports = { stopped, hit, saved };

const G = "require(" + JSON.stringify(SELF) + ")";
const PH = "/\\/perlin\\.png|^https:\\/\\/www\\.gstatic\\.com\\//i";
const TARGETS = {
  "run_flow_direct.js": [
    ["async function main() {\n", "async function main() {\n  if (" + G + ".stopped()) { console.log(\"::error::Run already stopped after repeated blocks - Flow is not opened\"); process.exit(1); }\n"],
    ["const key = normUrl(full);", "if (" + PH + ".test(full)) return;\n      const key = normUrl(full);"],
    ["for (const x of imgs.slice(0, 4)) {", "for (const x of imgs.filter((y) => !" + PH + ".test(y.src)).slice(0, 4)) {"],
    ["return \"blocked\"; // cur stays set", G + ".hit();\n      return \"blocked\"; // cur stays set"],
    ["while (blockRetriesUsed < BLOCK_RETRIES) {", "while (blockRetriesUsed < BLOCK_RETRIES && !" + G + ".stopped()) {"],
    ["return \"saved\";", G + ".saved();\n  return \"saved\";"]
  ],
  "run_long.js": [
    ["FLOW_COUNT: \"1\", ", "FLOW_COUNT: \"1\", FLOW_SCENE_IDS: list.join(\",\"), "],
    ["globalThis.__netLost = netLostSince(__sessStart);", "globalThis.__netLost = !blocked && netLostSince(__sessStart);"],
    ["if (!blocked && !fatal && got === 0 && ", "got = list.filter((p) => have(p)).length;\n  if (!blocked && !fatal && got === 0 && "],
    ["if (!miss.length) break;", "if (!miss.length) break;\n  if (" + G + ".stopped()) { blocked = true; break; }"]
  ]
};

if (!global.__flowGuard) {
  global.__flowGuard = true;
  if (String(process.env.NODE_OPTIONS || "").indexOf("flow_guard.js") === -1) {
    process.env.NODE_OPTIONS = ((process.env.NODE_OPTIONS || "") + " --require \"" + SELF + "\"").trim();
  }
  const orig = Module.prototype._compile;
  Module.prototype._compile = function (content, filename) {
    const name = filename && path.dirname(path.resolve(filename)) === __dirname ? path.basename(filename) : "";
    if (TARGETS[name]) {
      content = content.replace(/\r\n/g, "\n");
      for (const [from, to] of TARGETS[name]) {
        const n = content.split(from).length - 1;
        // fail loudly: running without the stop guard is worse than not running
        if (n !== 1) throw new Error("flow_guard.js: anchor found " + n + " time(s) in " + name + " (expected 1): " + from.trim());
        content = content.replace(from, () => to);
      }
      console.log("flow_guard.js applied to " + name);
    }
    return orig.call(this, content, filename);
  };
}

// 2026-12-17: loud, detailed problem reports for the Flow direct engine (Hindi shorts AND the long landscape video, every process that gets this
// guard). Unusual activity, not signed in, prompt box, settings, scenes without image: see direct_error_log.js. Never stops a run.
try { require("./direct_error_log"); } catch (e) { console.log("::warning::direct_error_log.js not loaded (" + String(e && e.message).slice(0, 120) + ") - the detailed problem reports are off, the run is not affected"); }
