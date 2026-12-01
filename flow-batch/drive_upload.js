// Copies the finished images (downloads/final: scene_NN.* + manifest.json) to Google Drive, CHECKS the copy, and only then tells the
// workflow that the local files may be deleted (step output "verified=true" -> the "Free laptop space" step).
//
//   node drive_upload.js <sub-folder>        run inside flow-batch/, e.g.   node drive_upload.js shorts-123456789
//
// Needs the repository secret RCLONE_CONF (an rclone config with a remote named "gdrive"; see LAPTOP_RUNNER.md / the chat steps) and
// rclone on PATH (the workflow's "Get rclone" step installs it on the laptop). Optional repository variable DRIVE_FOLDER (default FlowBatch).
// Optional env UPLOAD_SRC = another folder (relative to flow-batch/) to upload instead of downloads/final (the long video uses long_images).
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

const CONF = path.join(process.env.RUNNER_TEMP || os.tmpdir(), "rclone-flow-" + process.pid + ".conf");
function rclone(args, capture) {
  return spawnSync("rclone", args.concat(["--config", CONF]), capture ? { encoding: "utf8" } : { stdio: "inherit" });
}

let code = 0;
try {
  fs.writeFileSync(CONF, process.env.RCLONE_CONF, { mode: 0o600 });
  console.log("Uploading " + files.length + " file(s) to Google Drive: " + DEST);
  const up = rclone(["copy", SRC, DEST, "--verbose", "--retries", "3"]);
  if (up.status !== 0) throw new Error("rclone copy failed (exit " + up.status + ")");
  const ls = rclone(["ls", DEST], true);
  fs.mkdirSync(DEBUG, { recursive: true });
  fs.writeFileSync(path.join(DEBUG, "drive-listing.txt"), (ls.stdout || "") + (ls.stderr || ""));
  console.log(ls.stdout || "");
  // Same size + hash for every local file, or nothing is called "verified".
  const ck = rclone(["check", SRC, DEST, "--one-way"]);
  if (ck.status !== 0) throw new Error("rclone check found a difference between the laptop files and the Drive copy (exit " + ck.status + ")");
  console.log("Drive copy verified: " + files.length + " file(s) in " + DEST);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, "verified=true\n");
} catch (e) {
  console.log("::error::Google Drive upload NOT confirmed - the images stay on the laptop: " + String((e && e.message) || e));
  code = 1;
} finally {
  try { fs.rmSync(CONF, { force: true }); } catch (e) {}
}
process.exit(code);
