#!/usr/bin/env node
// Runs NEXT TO the Flow run (started by run_long_laptop.js) as its own process, so neither saving nor uploading ever makes image generation wait.
//   - every SIDECAR_FAST_S seconds (default 5): every finished image in downloads/ (and home/Downloads) is copied into long_images/ at once
//     (recover_images.js in fast mode), so an image is safe on the laptop a few seconds after Flow delivered it - also while Flow is
//     blocked, waiting, or the run crashes later;
//   - every SIDECAR_EVERY_S seconds (default 45), when long_images/ changed since the last good upload, the images are copied to Google Drive
//     (drive_upload.js, quick mode). The upload is a SEPARATE child process: while it runs, the 5-second saving carries on, and the Flow run
//     is not slowed down or paused by it. Only one upload runs at a time; images that arrive meanwhile go in the next one.
//   - every SIDECAR_FULL_S seconds (default 300) a full scan of flow-batch/ + your real Downloads folder looks for images saved elsewhere.
// It stops when the run that started it is gone (after one last scan + upload, at most 3 upload tries). Nothing is ever deleted.
// A failed upload only logs a warning and is tried again.
const cp = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const CACHE = path.resolve(ROOT, process.env.LONG_CACHE || "long_images");
const SUB = process.env.LONG_DRIVE_SUB || "";
const CAN_UPLOAD = !!SUB && !!(process.env.RCLONE_CONF || "").trim();
const UP_EVERY_S = Math.max(15, parseInt(process.env.SIDECAR_EVERY_S || "45", 10) || 45);
const FAST_S = Math.max(2, parseInt(process.env.SIDECAR_FAST_S || "5", 10) || 5);
const FULL_S = Math.max(60, parseInt(process.env.SIDECAR_FULL_S || "300", 10) || 300);
const PARENT = parseInt(process.env.SIDECAR_PARENT || "0", 10) || 0;
const log = (...a) => console.log("[drive-sidecar]", ...a);
function alive() { if (!PARENT) return true; try { process.kill(PARENT, 0); return true; } catch (e) { return false; } }
function sig() {
  try { return fs.readdirSync(CACHE).filter((f) => /^scene_\d+\./.test(f)).map((f) => f + ":" + fs.statSync(path.join(CACHE, f)).size).sort().join("|"); }
  catch (e) { return ""; }
}

let lastSig = "", uploading = false, lastUpStart = 0, lastFull = Date.now(), stopping = false;

function recover(fast) {
  const env = Object.assign({}, process.env, { RECOVER_QUIET: "1" });
  if (fast) { env.RECOVER_ONLY = "downloads;home/Downloads"; env.RECOVER_MIN_AGE_MS = "3000"; }
  cp.spawnSync(process.execPath, ["recover_images.js"], { cwd: ROOT, stdio: "inherit", env });
}

// Starts ONE upload in the background; returns false when nothing needs uploading or one is already running.
function startUpload(onDone) {
  const s = sig();
  if (!CAN_UPLOAD || !s || s === lastSig || uploading) return false;
  uploading = true;
  lastUpStart = Date.now();
  let done = false;
  const end = (ok) => {
    if (done) return;
    done = true;
    uploading = false;
    if (ok) { lastSig = s; log("Drive copy is up to date (" + s.split("|").length + " image(s))"); }
    else log("::warning::Drive upload not done (no network?) - tried again in " + UP_EVERY_S + " s");
    if (onDone) onDone(ok);
  };
  try {
    const child = cp.spawn(process.execPath, ["drive_upload.js", SUB], {
      cwd: ROOT, stdio: "inherit", windowsHide: true,
      env: Object.assign({}, process.env, { UPLOAD_SRC: CACHE, UPLOAD_QUICK: "1", GITHUB_OUTPUT: "" })
    });
    child.on("close", (code) => end(code === 0));
    child.on("error", () => end(false));
  } catch (e) { end(false); }
  return true;
}

function tick() {
  try {
    recover(true);
    if (Date.now() - lastFull > FULL_S * 1000) { lastFull = Date.now(); recover(false); }
    if (Date.now() - lastUpStart >= UP_EVERY_S * 1000) startUpload();
  } catch (e) { log("::warning::tick failed: " + String(e && e.message).slice(0, 120)); }
  if (!stopping && !alive()) { stopping = true; finish(); }
}

// The run is gone: one last scan, then upload until up to date (3 tries at most), then stop.
function finish() {
  try { recover(false); } catch (e) {}
  let tries = 0;
  const step = () => {
    if (uploading) return setTimeout(step, 1000);
    if (tries < 3 && startUpload(() => setTimeout(step, 1000))) { tries++; return; }
    log("stopped");
    process.exit(0);
  };
  step();
}

log("started (saves every " + FAST_S + " s, Drive upload every " + UP_EVERY_S + " s in the background, " + (CAN_UPLOAD ? "upload on" : "upload off: RCLONE_CONF or LONG_DRIVE_SUB missing") + ")");
setInterval(tick, FAST_S * 1000);
tick();
