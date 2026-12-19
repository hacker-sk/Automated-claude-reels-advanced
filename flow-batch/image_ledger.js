// Image ledger: one identity and one history for every prompt and every image Flow makes, so nothing can get lost without a trace.
//
// Files (long_debug/ is uploaded with the debug files of the run):
//   long_debug/image_ledger.jsonl   every event, one JSON line each, all batches and passes of the run (append only)
//   long_debug/image_ledger.md      the readable table, one row per scene, rewritten at the end of every batch
//
// Identity:
//   scene      the scene number (FLOW_SCENE_IDS, else the [sNN] tag at the start of the prompt, else the position in the batch)
//   prompt_id  8 hex characters of the SHA-256 of the prompt text (the same prompt always has the same id)
//   image id   S<scene>-A<attempt>-C<candidate>-<8 hex of the picture's SHA-256>, e.g. S007-A1-C2-3f9a1c2b
//              (candidate = which picture of that attempt; the picture's own hash is part of the id)
// Events: prompt | attempt | result (done / rejected / failed / timeout / blocked / recovered / error) | candidate (every picture captured, with
// size, verdict chosen / rejected + reason, and file) | grid (every picture that appeared on the Flow page, with its position in the page) |
// saved (the file in downloads/final and long_images, checked after writing) | recovery | block_recovery_start / _end | note.
// Verdict of a scene at the end of a batch (reconcile):
//   SAVED                  a picture is saved under the scene's name (and in the cache for the video)
//   CREATED BUT NOT USED   Flow made a picture (captured or seen on the page) but no file was saved for it - a loud ::error:: with the ids
//   BLOCKED                Flow's "unusual activity" notice stopped the prompt, nothing was made
//   FAILED / TIMEOUT       Flow reported a failure or no picture came in time
//   NOT STARTED            the prompt was never sent in this run
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DIR = path.join(__dirname, "long_debug");
const JSONL = path.join(DIR, "image_ledger.jsonl");
const MD = path.join(DIR, "image_ledger.md");
const RUN = String(process.env.GITHUB_RUN_ID || "local");
let PKG = "";
try { PKG = require("./package_key").key(); } catch (e) {}

const sha8 = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);
const pad = (n, w) => String(n).padStart(w, "0");
const tagOf = (text) => { const m = /\[s(\d{1,4})\]/i.exec(String(text || "").slice(0, 40)); return m ? parseInt(m[1], 10) : 0; };

function write(ev, data) {
  const row = Object.assign({ t: new Date().toISOString(), run: RUN, pkg: PKG, ev }, data);
  try { fs.mkdirSync(DIR, { recursive: true }); fs.appendFileSync(JSONL, JSON.stringify(row) + "\n"); } catch (e) {}
  return row;
}

const imageId = (scene, attempt, k, buf) => "S" + pad(scene, 3) + "-A" + attempt + "-C" + k + "-" + sha8(buf);
const prompt = (scene, no, text) => write("prompt", { scene, prompt_no: no, prompt_id: sha8(Buffer.from(String(text || ""))), tag: tagOf(text), chars: String(text || "").length, head: String(text || "").replace(/\s+/g, " ").slice(0, 70) });
const attempt = (scene, no, n) => write("attempt", { scene, prompt_no: no, attempt: n });
const result = (scene, no, n, res, extra) => write("result", Object.assign({ scene, prompt_no: no, attempt: n, result: res }, extra || {}));
const candidate = (scene, d) => write("candidate", Object.assign({ scene }, d));
const saved = (scene, d) => write("saved", Object.assign({ scene }, d));
const grid = (scene, d) => write("grid", Object.assign({ scene }, d));
const recovery = (scene, d) => write("recovery", Object.assign({ scene }, d));
const event = (scene, name, d) => write(name, Object.assign({ scene }, d || {}));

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
    if (st === "SAVED") tail = (p.file ? "final/" + p.file : "already in the cache") + (s && s.saved ? " | image " + s.saved.id + " " + (s.saved.w ? s.saved.w + "x" + s.saved.h : "") : "");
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
  return { problems };
}

module.exports = { prompt, attempt, result, candidate, saved, grid, recovery, event, reconcile, imageId, sha8, tagOf };
