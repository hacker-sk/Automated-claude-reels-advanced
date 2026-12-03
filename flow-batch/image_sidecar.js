#!/usr/bin/env node
// Runs NEXT TO the Flow run (started by run_long_laptop.js) so images never wait for a batch or a whole session to end:
// every SIDECAR_EVERY_S seconds (default 45)
//   1. recover_images.js copies new finished images from downloads/ etc. into long_images/ (also while Flow is blocked or waiting),
//   2. when long_images/ changed since the last good upload, the images are copied to Google Drive (drive_upload.js, quick mode).
// It stops when the run that started it is gone. Nothing is ever deleted. A failed upload only logs a warning and is tried again.
const cp = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const CACHE = path.resolve(ROOT, process.env.LONG_CACHE || "long_images");
const SUB = process.env.LONG_DRIVE_SUB || "";
const CAN_UPLOAD = !!SUB && !!(process.env.RCLONE_CONF || "").trim();
const EVERY_S = Math.max(20, parseInt(process.env.SIDECAR_EVERY_S || "45", 10) || 45);
const PARENT = parseInt(process.env.SIDECAR_PARENT || "0", 10) || 0;
const log = (...a) => console.log("[drive-sidecar]", ...a);
function sleep(s) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000); } catch (e) {} }
function alive() { if (!PARENT) return true; try { process.kill(PARENT, 0); return true; } catch (e) { return false; } }
function sig() {
  try { return fs.readdirSync(CACHE).filter((f) => /^scene_\d+\./.test(f)).map((f) => f + ":" + fs.statSync(path.join(CACHE, f)).size).sort().join("|"); }
  catch (e) { return ""; }
}

let lastSig = "";
function tick() {
  cp.spawnSync(process.execPath, ["recover_images.js"], { cwd: ROOT, stdio: "inherit", env: Object.assign({}, process.env, { RECOVER_QUIET: "1" }) });
  const s = sig();
  if (CAN_UPLOAD && s && s !== lastSig) {
    const r = cp.spawnSync(process.execPath, ["drive_upload.js", SUB], {
      cwd: ROOT, stdio: "inherit",
      env: Object.assign({}, process.env, { UPLOAD_SRC: CACHE, UPLOAD_QUICK: "1", GITHUB_OUTPUT: "" })
    });
    if (r.status === 0) { lastSig = s; log("Drive copy is up to date (" + s.split("|").length + " image(s))"); }
    else log("::warning::Drive upload not done (no network?) - tried again in " + EVERY_S + " s");
  }
}

log("started (every " + EVERY_S + " s, Drive upload " + (CAN_UPLOAD ? "on" : "off: RCLONE_CONF or LONG_DRIVE_SUB missing") + ")");
for (;;) {
  const wasAlive = alive();
  try { tick(); } catch (e) { log("::warning::tick failed: " + String(e && e.message).slice(0, 120)); }
  if (!wasAlive) break;
  sleep(EVERY_S);
}
log("stopped");
