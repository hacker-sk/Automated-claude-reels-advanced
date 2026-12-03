// Copies the finished images (downloads/final: scene_NN.* + manifest.json) to Google Drive, CHECKS the copy, and only then tells the
// workflow that the local files may be deleted (step output "verified=true" -> the "Free laptop space" step).
//
//   node drive_upload.js <sub-folder>        run inside flow-batch/, e.g.   node drive_upload.js shorts-123456789
//
// Needs the repository secret RCLONE_CONF (an rclone config with a remote named "gdrive"; see LAPTOP_RUNNER.md / the chat steps) and
// rclone on PATH (the workflow's "Get rclone" step installs it on the laptop). Optional repository variable DRIVE_FOLDER (default FlowBatch).
// Optional env UPLOAD_SRC = another folder (relative to flow-batch/) to upload instead of downloads/final (the long video uses long_images).
// Optional env UPLOAD_QUICK=1 = copy only (no listing, no hash check, failures are warnings, "verified" is never written). Used while the
// Flow run is still going (after every batch and by image_sidecar.js); the workflow's last upload step does the checked copy.
// A network failure is retried (4 tries, growing pauses; 2 tries in quick mode). Two uploads never run at the same time (lock file).
// Result: gdrive:<DRIVE_FOLDER>/<sub-folder>/...
// Without the secret, without rclone, with no images or when the upload or the check fails: nothing is deleted later, the images stay
// on the laptop (and in the run artifact). A failed upload or check ends with an error so the run shows it.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SUB = (process.argv[2] || "").replace(/[\\/:*?"<>|]/g, "_");
if (!SUB) { console.error("::error::drive_upload.js needs a sub-folder name"); process.exit(1); }
const SRC = process.env.UPLOAD_SRC ? path.resolve(__dirname, process.env.UPLOAD_SRC) : path.join(__dirname, "downloads", "final");
const DEBUG = path.join(__dirname, "debug");
const DRIVE_FOLDER = (process.env.DRIVE_FOLDER || "FlowBatch").replace(/^\/+|\/+$/g, "");
const DEST = "gdrive:" + DRIVE_FOLDER + "/" + SUB;
const QUICK = process.env.UPLOAD_QUICK === "1";
const LOCK = path.join(__dirname, ".drive_upload.lock");

if (!(process.env.RCLONE_CONF || "").trim()) {
  console.log("::warning::RCLONE_CONF is not set - the images are NOT uploaded to Google Drive (they stay on this laptop and in the run artifact)");
  process.exit(0);
}
const files = fs.existsSync(SRC) ? fs.readdirSync(SRC).filter((f) => fs.statSync(path.join(SRC, f)).isFile()) : [];
if (!files.length) { console.log("No valid images to upload"); process.exit(0); }
if (spawnSync("rclone", ["version"], { stdio: "ignore" }).status !== 0) {
  console.log("::warning::rclone is not installed / not on PATH - skipping the Drive upload (the images stay on this laptop and in the run artifact)");
  process.exit(0);
}

function sleepS(s) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000); } catch (e) {} }
function pidAlive(p) { try { process.kill(p, 0); return true; } catch (e) { return false; } }
let locked = false;
function takeLock(maxWaitS) {
  const end = Date.now() + maxWaitS * 1000;
  for (;;) {
    try { const fd = fs.openSync(LOCK, "wx"); fs.writeSync(fd, String(process.pid)); fs.closeSync(fd); locked = true; return true; }
    catch (e) {
      let pid = 0;
      try { pid = parseInt(fs.readFileSync(LOCK, "utf8"), 10) || 0; } catch (e2) {}
      let old = true;
      try { old = Date.now() - fs.statSync(LOCK).mtimeMs > 40 * 60000; } catch (e3) {}
      if ((pid && !pidAlive(pid)) || old) { try { fs.unlinkSync(LOCK); } catch (e4) {} continue; }
      if (Date.now() > end) return false;
      sleepS(5);
    }
  }
}

const CONF = path.join(process.env.RUNNER_TEMP || os.tmpdir(), "rclone-flow-" + process.pid + ".conf");
function rclone(args, capture) {
  return spawnSync("rclone", args.concat(["--config", CONF]), capture ? { encoding: "utf8" } : { stdio: "inherit" });
}

let code = 0;
try {
  if (!takeLock(QUICK ? 180 : 1200)) {
    if (QUICK) throw new Error("another upload is still running");
    console.log("::warning::another upload still holds the lock after 20 min - uploading anyway");
  }
  fs.writeFileSync(CONF, process.env.RCLONE_CONF, { mode: 0o600 });
  console.log("Uploading " + files.length + " file(s) to Google Drive: " + DEST + (QUICK ? " (quick)" : ""));
  const tries = QUICK ? 2 : 4;
  let ok = false;
  for (let a = 1; a <= tries && !ok; a++) {
    const up = rclone(["copy", SRC, DEST, "--retries", "3", "--low-level-retries", "20", "--timeout", "90s", "--contimeout", "30s"].concat(QUICK ? [] : ["--verbose"]));
    ok = up.status === 0;
    if (!ok) {
      const w = 20 * a;
      console.log("::warning::rclone copy try " + a + " of " + tries + " failed (exit " + up.status + ", usually no network)" + (a < tries ? " - trying again in " + w + " s" : ""));
      if (a < tries) sleepS(w);
    }
  }
  if (!ok) throw new Error("rclone copy failed after " + tries + " tries");
  if (QUICK) {
    console.log("Drive copy done (quick): " + files.length + " file(s) in " + DEST);
  } else {
    const ls = rclone(["ls", DEST], true);
    fs.mkdirSync(DEBUG, { recursive: true });
    fs.writeFileSync(path.join(DEBUG, "drive-listing.txt"), (ls.stdout || "") + (ls.stderr || ""));
    console.log(ls.stdout || "");
    // Same size + hash for every local file, or nothing is called "verified".
    const ck = rclone(["check", SRC, DEST, "--one-way"]);
    if (ck.status !== 0) throw new Error("rclone check found a difference between the laptop files and the Drive copy (exit " + ck.status + ")");
    console.log("Drive copy verified: " + files.length + " file(s) in " + DEST);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, "verified=true\n");
  }
} catch (e) {
  console.log((QUICK ? "::warning::Google Drive upload not done: " : "::error::Google Drive upload NOT confirmed - the images stay on the laptop: ") + String((e && e.message) || e));
  code = 1;
} finally {
  try { fs.rmSync(CONF, { force: true }); } catch (e) {}
  if (locked) { try { fs.unlinkSync(LOCK); } catch (e) {} }
}
process.exit(code);
