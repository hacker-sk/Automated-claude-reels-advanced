// Brings back the images a EARLIER run of the SAME long video already put on Google Drive, so a re-run only makes what is still missing.
//
//   node drive_restore.js <drive sub-folder> <local folder> [package id]     (run inside flow-batch/)
//   e.g.  node drive_restore.js long-0123abcd long_images 0123abcd
//
// The local folder is set aside when it belongs to ANOTHER package (marker file <local folder>.vid holds the package id), so images of an
// old video are never mixed into a new one. They are NOT deleted: they are moved to <local folder>_unsent_<old package id>, where the
// workflow "Recover Flow Images" uploads them to Google Drive (long-<old package id>). Then Drive > <DRIVE_FOLDER or
// FlowBatch>/<sub-folder> is copied into the local folder (existing files are kept).
// Never fails the job: without RCLONE_CONF, without rclone or when the Drive folder does not exist yet, it just logs and carries on.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SUB = (process.argv[2] || "").replace(/[\\/:*?"<>|]/g, "_");
const LOCAL = path.resolve(__dirname, process.argv[3] || "long_images");
const VID = (process.argv[4] || "").trim();
const MARK = LOCAL + ".vid";
const DRIVE_FOLDER = (process.env.DRIVE_FOLDER || "FlowBatch").replace(/^\/+|\/+$/g, "");

function count() { try { return fs.readdirSync(LOCAL).filter((f) => fs.statSync(path.join(LOCAL, f)).isFile()).length; } catch (e) { return 0; } }

if (VID) {
  let old = "";
  try { old = fs.readFileSync(MARK, "utf8").trim(); } catch (e) {}
  if (old !== VID) {
    const n = count();
    console.log("New package (" + VID + "): setting the old image folder " + path.basename(LOCAL) + " aside" + (old ? " (it held package " + old + ")" : ""));
    let moved = false;
    if (old && n > 0) {
      let keep = LOCAL + "_unsent_" + old.replace(/[^A-Za-z0-9_-]/g, "_");
      if (fs.existsSync(keep)) keep += "_" + Date.now();
      try {
        fs.renameSync(LOCAL, keep);
        moved = true;
        console.log("Kept the " + n + " image(s) of the old package in " + path.basename(keep) + " (not deleted; the workflow 'Recover Flow Images' uploads them to Google Drive).");
      } catch (e) { console.log("::warning::Could not set the old images aside: " + String(e && e.message).slice(0, 120)); }
    }
    if (!moved) fs.rmSync(LOCAL, { recursive: true, force: true });
    try { fs.rmSync(path.join(__dirname, "long_debug"), { recursive: true, force: true }); } catch (e) {}
  }
  fs.mkdirSync(LOCAL, { recursive: true });
  fs.writeFileSync(MARK, VID);
} else {
  fs.mkdirSync(LOCAL, { recursive: true });
}
console.log("Images on this laptop before the Drive restore: " + count());

if (!SUB) { console.log("No Drive sub-folder given - nothing to restore"); process.exit(0); }
if (!(process.env.RCLONE_CONF || "").trim()) { console.log("RCLONE_CONF is not set - no Drive restore"); process.exit(0); }
if (spawnSync("rclone", ["version"], { stdio: "ignore" }).status !== 0) { console.log("::warning::rclone not found - no Drive restore"); process.exit(0); }

const CONF = path.join(process.env.RUNNER_TEMP || os.tmpdir(), "rclone-restore-" + process.pid + ".conf");
try {
  fs.writeFileSync(CONF, process.env.RCLONE_CONF, { mode: 0o600 });
  const src = "gdrive:" + DRIVE_FOLDER + "/" + SUB;
  console.log("Restoring earlier images from " + src);
  const r = spawnSync("rclone", ["copy", src, LOCAL, "--ignore-existing", "--retries", "3", "--config", CONF], { stdio: "inherit" });
  if (r.status === 0) console.log("Restore done.");
  else console.log("::notice::Nothing restored from Drive (exit " + r.status + ") - normal for a package that has no Drive folder yet.");
} catch (e) {
  console.log("::warning::Drive restore failed: " + String((e && e.message) || e).slice(0, 160));
} finally {
  try { fs.rmSync(CONF, { force: true }); } catch (e) {}
}
console.log("Images on this laptop after the Drive restore: " + count());
process.exit(0);
