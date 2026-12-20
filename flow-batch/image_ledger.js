// Image ledger: one identity and one history for every prompt and every image Flow makes, so nothing can get lost without a trace.
//
// Files (long_debug/ is uploaded with the debug files of the run):
//   long_debug/image_ledger.jsonl   every event, one JSON line each, all batches and passes of the run (append only, kept between runs on the laptop)
//   long_debug/image_ledger.md      the readable table, one row per scene, rewritten at the end of every batch
//   long_debug/prior_ledgers/       copies of earlier runs' ledgers of the SAME package, restored from Google Drive (see "Cross-run link")
//
// Identity:
//   scene      the scene number (FLOW_SCENE_IDS, else the [sNN] tag at the start of the prompt, else the position in the batch)
//   prompt_id  8 hex characters of the SHA-256 of the prompt text (the same prompt always has the same id)
//   image id   S<scene>-A<attempt>-C<candidate>-<8 hex of the picture's SHA-256>, e.g. S007-A1-C2-3f9a1c2b
//              (candidate = which picture of that attempt; the picture's own hash is part of the id)
// Events: prompt | attempt | result (done / rejected / failed / timeout / blocked / recovered / error) | candidate (every picture captured, with
// size, tier, verdict chosen / rejected + reason, and file) | grid (every picture that appeared on the Flow page, with its position in the page,
// its address and the hash of its bytes: sha8) | saved (the file in downloads/final and long_images, checked after writing) | recovery |
// block_recovery_start / _end | note.
// Verdict of a scene at the end of a batch (reconcile):
//   SAVED                  a picture is saved under the scene's name (and in the cache for the video)
//   CREATED BUT NOT USED   Flow made a picture (captured or seen on the page) but no file was saved for it - a loud ::error:: with the ids
//   BLOCKED                Flow's "unusual activity" notice stopped the prompt, nothing was made
//   FAILED / TIMEOUT       Flow reported a failure or no picture came in time
//   NOT STARTED            the prompt was never sent in this run
//
// Cross-run link (2026-12-19): a run that was cancelled and is started again with the SAME package (same package key, see package_key.js)
// reads the history of the earlier run(s) of that package (prior()). A scene whose last earlier attempt was cut off / timed out / failed / was rejected
// and that has pictures on the page of the reused Library is NOT sent again first: those pictures are found again and saved (run_flow_direct.js,
// recoverFromEarlierRun) - by the HASH of the picture on the reopened Library page (sha8 of every grid row), or by the stored address.
// The history is kept on the laptop (long_debug/) and, when RCLONE_CONF is set, copied to Google Drive
// (<DRIVE_FOLDER or FlowBatch>/ledger-<package key>/run-<id>.jsonl) and restored from there at the start (restoreHistory / pushHistory).
// The link only works when the package key comes from the package (see package_key.js: automatic for the long landscape job and the shorts).
// "Batch" = one load of run_flow_direct.js. The Camoufox host keeps this module loaded for every batch of a pass, so a new batch is recognised by
// the first prompt (prompt number 1) and gets its own id (PROC): what an EARLIER batch of the same host saw counts as "earlier" for a retry.
// The history is backed up to Drive at most every 20 s after a result (pushHistory, NOT blocking: rclone runs as a separate process) and always at
// the end of a batch (reconcile, waits for it), so a crash or a cancel loses at most the last few seconds.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

const DIR = path.join(__dirname, "long_debug");
const JSONL = path.join(DIR, "image_ledger.jsonl");
const MD = path.join(DIR, "image_ledger.md");
const PRIOR_DIR = path.join(DIR, "prior_ledgers");
const RUN = String(process.env.GITHUB_RUN_ID || "local");
const newProc = () => RUN + "-" + process.pid + "-" + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
let PROC = newProc(); // this batch (see the note above); a re-run job of the same GitHub run is another batch
const DRIVE_FOLDER = (process.env.DRIVE_FOLDER || "FlowBatch").replace(/^\/+|\/+$/g, "");
let PKG = "";
let PKG_SOURCE = "";
try { const inf = require("./package_key").info(); PKG = inf.key; PKG_SOURCE = inf.source; } catch (e) {}

const sha8 = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);
const pad = (n, w) => String(n).padStart(w, "0");
const tagOf = (text) => { const m = /\[s(\d{1,4})\]/i.exec(String(text || "").slice(0, 40)); return m ? parseInt(m[1], 10) : 0; };

function write(ev, data) {
  const row = Object.assign({ t: new Date().toISOString(), run: RUN, proc: PROC, pkg: PKG, ev }, data);
  try { fs.mkdirSync(DIR, { recursive: true }); fs.appendFileSync(JSONL, JSON.stringify(row) + "\n"); } catch (e) {}
  return row;
}

const imageId = (scene, attempt, k, buf) => "S" + pad(scene, 3) + "-A" + attempt + "-C" + k + "-" + sha8(buf);
const prompt = (scene, no, text) => {
  if (no === 1) PROC = newProc(); // the first prompt of a batch: a new batch starts (the module stays loaded in the Camoufox host)
  return write("prompt", { scene, prompt_no: no, prompt_id: sha8(Buffer.from(String(text || ""))), tag: tagOf(text), chars: String(text || "").length, head: String(text || "").replace(/\s+/g, " ").slice(0, 70) });
};
const attempt = (scene, no, n) => write("attempt", { scene, prompt_no: no, attempt: n });
const result = (scene, no, n, res, extra) => {
  const row = write("result", Object.assign({ scene, prompt_no: no, attempt: n, result: res }, extra || {}));
  pushHistory(); // throttled and not blocking: a crash or a cancel right after loses almost nothing
  return row;
};
const candidate = (scene, d) => write("candidate", Object.assign({ scene }, d));
const saved = (scene, d) => write("saved", Object.assign({ scene }, d));
const grid = (scene, d) => write("grid", Object.assign({ scene }, d));
const recovery = (scene, d) => write("recovery", Object.assign({ scene }, d));
const event = (scene, name, d) => write(name, Object.assign({ scene }, d || {}));

// ---- cross-run link ----
const canLink = () => !!PKG && PKG_SOURCE === "package";

// rclone against the Drive of the run (best effort, never throws, never prints the config).
let rcloneBad = "";
let rcloneChecked = false;
// Returns { cf } (a temporary config file) or { why } when rclone cannot be used.
function rcloneSetup() {
  if (rcloneBad) return { why: rcloneBad };
  const conf = (process.env.RCLONE_CONF || "").trim();
  if (!conf) return { why: "RCLONE_CONF is not set" };
  if (!rcloneChecked) {
    rcloneChecked = true;
    try { if (spawnSync("rclone", ["version"], { stdio: "ignore", timeout: 15000 }).status !== 0) rcloneBad = "rclone not found"; }
    catch (e) { rcloneBad = "rclone not found"; }
    if (rcloneBad) return { why: rcloneBad };
  }
  const cf = path.join(process.env.RUNNER_TEMP || os.tmpdir(), "rclone-ledger-" + process.pid + "-" + Date.now().toString(36) + ".conf");
  try { fs.writeFileSync(cf, conf, { mode: 0o600 }); return { cf }; } catch (e) { return { why: String(e && e.message).slice(0, 100) }; }
}
const dropConf = (cf) => { try { fs.rmSync(cf, { force: true }); } catch (e) {} };
// blocking (start of a run, end of a batch)
function rclone(args) {
  const s = rcloneSetup();
  if (!s.cf) return { ok: false, why: s.why };
  try {
    const r = spawnSync("rclone", args.concat(["--config", s.cf, "--retries", "2"]), { stdio: "ignore", timeout: 45000 });
    return { ok: r.status === 0, why: "exit " + r.status };
  } catch (e) { return { ok: false, why: String(e && e.message).slice(0, 100) }; }
  finally { dropConf(s.cf); }
}
// not blocking (after every result): the Flow run never waits for Google Drive
let pushing = false;
function rcloneAsync(args, done) {
  const s = rcloneSetup();
  if (!s.cf) { done({ ok: false, why: s.why }); return; }
  let finished = false;
  const end = (r) => { if (finished) return; finished = true; dropConf(s.cf); pushing = false; done(r); };
  try {
    pushing = true;
    const c = spawn("rclone", args.concat(["--config", s.cf, "--retries", "2"]), { stdio: "ignore" });
    const timer = setTimeout(() => { try { c.kill(); } catch (e) {} end({ ok: false, why: "timeout" }); }, 45000);
    if (timer.unref) timer.unref();
    c.on("close", (code) => { clearTimeout(timer); end({ ok: code === 0, why: "exit " + code }); });
    c.on("error", (e) => { clearTimeout(timer); end({ ok: false, why: String(e && e.message).slice(0, 100) }); });
  } catch (e) { end({ ok: false, why: String(e && e.message).slice(0, 100) }); }
}
const driveDir = () => "gdrive:" + DRIVE_FOLDER + "/ledger-" + PKG;
let restored = false;
// Start of the run: bring back the ledgers of earlier runs of this package from Drive (the laptop's own long_debug/ is read as well).
function restoreHistory() {
  if (restored || !canLink()) return;
  restored = true;
  try { fs.mkdirSync(PRIOR_DIR, { recursive: true }); } catch (e) {}
  const r = rclone(["copy", driveDir(), PRIOR_DIR, "--ignore-existing"]);
  console.log("Image ledger: earlier history of package " + PKG + " from Google Drive: " + (r.ok ? "restored" : "not restored (" + r.why + ") - the laptop's own long_debug/ is still used"));
}
// Backup of this run's ledger to Drive. Without force it runs at most every 20 s and in the background; with force (end of a batch, a crash) it
// waits for rclone, but not when a forced copy was made in the last 5 seconds.
let lastPush = 0;
let pushWarned = false;
const pushDone = (r) => { if (!r.ok && !/not set/.test(r.why) && !pushWarned) { pushWarned = true; console.log("::warning::Image ledger: the history could not be copied to Google Drive (" + r.why + ")"); } };
function pushHistory(force) {
  if (!canLink()) return;
  const dest = driveDir() + "/run-" + RUN + ".jsonl";
  if (!force) {
    if (pushing || Date.now() - lastPush < 20000) return;
    lastPush = Date.now();
    rcloneAsync(["copyto", JSONL, dest], pushDone);
    return;
  }
  if (Date.now() - lastPush < 5000 && !pushing) return;
  lastPush = Date.now();
  pushDone(rclone(["copyto", JSONL, dest]));
}

// What the EARLIER batches and runs of this package left behind, per scene. Only scenes with NO saved picture and whose last attempt gave
// nothing usable (cut off by a cancel = no result, or timeout / failed / rejected / error) and that have pictures on the page are returned:
//   Map scene -> { prompt_id, run, attempt, result, pics: [{ src, w, h, sha8 }] }
function prior() {
  const out = new Map();
  if (!canLink()) return out;
  const files = [JSONL];
  try { for (const f of fs.readdirSync(PRIOR_DIR)) if (/\.jsonl$/i.test(f)) files.push(path.join(PRIOR_DIR, f)); } catch (e) {}
  const S = new Map();
  const seen = new Set();
  for (const file of files) {
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch (e) { continue; }
    for (const line of text.split("\n")) {
      if (!line.trim() || seen.has(line)) continue;
      seen.add(line);
      let r = null;
      try { r = JSON.parse(line); } catch (e) { continue; }
      if (!r || r.pkg !== PKG || r.proc === PROC || r.scene == null) continue;
      let s = S.get(r.scene);
      if (!s) { s = { prompt_id: "", saved: false, att: new Map() }; S.set(r.scene, s); }
      const att = () => {
        const k = (r.proc || r.run) + "#" + (r.attempt || 0);
        let x = s.att.get(k);
        if (!x) { x = { run: r.run, attempt: r.attempt || 0, t: "", result: null, pics: new Map() }; s.att.set(k, x); }
        if (r.t && r.t > x.t) x.t = r.t;
        return x;
      };
      if (r.ev === "prompt") s.prompt_id = r.prompt_id || s.prompt_id;
      else if (r.ev === "saved") s.saved = true;
      else if (r.ev === "attempt") att();
      else if (r.ev === "result") { const x = att(); x.result = r.result; if (r.result === "recovered") s.saved = true; }
      else if (r.ev === "grid" && (r.src || r.sha8)) att().pics.set(r.sha8 || r.src, { src: r.src || "", w: r.w || 0, h: r.h || 0, sha8: r.sha8 || "" });
    }
  }
  for (const [scene, s] of S) {
    if (s.saved || !s.prompt_id || !s.att.size) continue;
    let last = null;
    for (const x of s.att.values()) if (!last || x.t > last.t) last = x;
    if (!last || !last.pics.size) continue;
    if (last.result && ["timeout", "failed", "rejected", "error"].indexOf(last.result) === -1) continue;
    out.set(scene, { prompt_id: s.prompt_id, run: last.run, attempt: last.attempt, result: last.result || "cut off (no result)", pics: [...last.pics.values()] });
  }
  return out;
}

// Folds the events of THIS run into one record per scene.
function fold() {
  const S = new Map();
  let text = "";
  try { text = fs.readFileSync(JSONL, "utf8"); } catch (e) { return S; }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r = null;
    try { r = JSON.parse(line); } catch (e) { continue; }
    if (!r || r.run !== RUN || r.scene == null) continue;
    let s = S.get(r.scene);
    if (!s) { s = { scene: r.scene, prompt_no: null, prompt_id: "", tag: 0, attempts: 0, results: [], cands: [], saved: null, grid: [], recovered: 0, blocks: 0 }; S.set(r.scene, s); }
    if (r.ev === "prompt") { s.prompt_no = r.prompt_no; s.prompt_id = r.prompt_id; s.tag = r.tag; }
    else if (r.ev === "attempt") s.attempts = Math.max(s.attempts, r.attempt || 0);
    else if (r.ev === "result") { s.results.push(r.result); if (r.result === "blocked") s.blocks++; }
    else if (r.ev === "candidate") s.cands.push(r);
    else if (r.ev === "saved") s.saved = r;
    else if (r.ev === "grid") s.grid.push(r);
    else if (r.ev === "recovery" && r.ok) s.recovered++;
  }
  return S;
}

function statusOf(s, haveFile) {
  if (haveFile || (s && s.saved)) return "SAVED";
  if (!s) return "NOT STARTED";
  if (s.cands.length || s.grid.length) return "CREATED BUT NOT USED";
  if (s.blocks > 0 || s.results.indexOf("blocked") !== -1) return "BLOCKED";
  const last = s.results[s.results.length - 1];
  if (last === "failed") return "FAILED";
  if (last === "timeout") return "TIMEOUT";
  if (last) return String(last).toUpperCase();
  return "NOT STARTED";
}

// plan: [{ scene, prompt_no, file, cached }] of the batch that just ended. Prints one line per scene, writes the table, returns { problems }.
let lastReconcile = 0;
function reconcile(plan, opt) {
  const S = fold();
  const problems = [];
  const counts = { SAVED: 0, "CREATED BUT NOT USED": 0, BLOCKED: 0, other: 0 };
  console.log("Image ledger" + (opt && opt.early ? " (the batch ended early)" : "") + " - one line per scene of this batch:");
  for (const p of plan) {
    const s = S.get(p.scene);
    const have = !!(p.file || p.cached);
    const st = statusOf(s, have);
    counts[counts[st] !== undefined ? st : "other"]++;
    let tail = "";
    if (st === "SAVED") tail = (p.file ? "final/" + p.file : "already in the cache") + (s && s.saved ? " | image " + s.saved.id + " " + (s.saved.w ? s.saved.w + "x" + s.saved.h : "") + (s.saved.tier && s.saved.tier < 3 ? " (kept as it is: " + (s.saved.tier === 2 ? "small" : "another shape") + ")" : "") : "");
    else if (s) tail = "attempts " + s.attempts + " | results " + (s.results.join(",") || "-") + " | pictures seen: network/page " + s.cands.length + "/" + s.grid.length;
    console.log("LEDGER scene " + pad(p.scene, 3) + " | prompt " + p.prompt_no + (s && s.prompt_id ? " (id " + s.prompt_id + ")" : "") + " | " + st + (tail ? " | " + tail : ""));
    if (st === "CREATED BUT NOT USED") {
      const ids = s.cands.map((c) => c.id + (c.reason ? " [" + c.reason + "]" : "")).concat(s.grid.map((g) => "page image #" + g.grid_index + " " + g.w + "x" + g.h));
      problems.push(p.scene);
      console.log("::error::LEDGER scene " + pad(p.scene, 3) + ": Flow CREATED a picture for this prompt but NO file was saved for it - " + ids.join("; ").slice(0, 400) + " (files in downloads/rejected, see long_debug/image_ledger.md)");
    } else if (st === "BLOCKED") {
      console.log("::warning::LEDGER scene " + pad(p.scene, 3) + ": blocked by Flow ('unusual activity'), nothing was created for it");
    }
  }
  console.log("Image ledger: " + plan.length + " scene(s) in this batch | saved " + counts.SAVED + " | created but not used " + counts["CREATED BUT NOT USED"] + " | blocked " + counts.BLOCKED + " | other missing " + counts.other);

  // the readable table of the whole run
  try {
    const rows = [...S.values()].sort((a, b) => a.scene - b.scene);
    const lines = ["# Image ledger - run " + RUN + ", package key " + PKG, "", "Updated " + new Date().toISOString(), "",
      "| scene | prompt | prompt id | attempts | results | pictures (network / page) | saved as | status |", "|---|---|---|---|---|---|---|---|"];
    for (const s of rows) {
      const st = statusOf(s, false);
      lines.push("| " + pad(s.scene, 3) + " | " + (s.prompt_no || "") + " | " + (s.prompt_id || "") + " | " + s.attempts + " | " + (s.results.join(", ") || "-") + " | " + s.cands.length + " / " + s.grid.length + " | " +
        (s.saved ? s.saved.file + " (" + s.saved.id + ")" : "-") + " | " + st + " |");
    }
    lines.push("", "Every picture, every block and every retry is in image_ledger.jsonl.");
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(MD, lines.join("\n") + "\n");
  } catch (e) {}
  lastReconcile = Date.now();
  pushHistory(true); // end of a batch: the Drive copy is always brought up to date
  return { problems };
}

module.exports = { prompt, attempt, result, candidate, saved, grid, recovery, event, reconcile, imageId, sha8, tagOf, prior, restoreHistory, pushHistory };
