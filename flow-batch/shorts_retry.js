#!/usr/bin/env node
// Second Flow pass for Hindi Shorts on the HOME LAPTOP (shorts.yml, job flow_laptop).
//
// Pass 1 (run_flow_patched.js) can end with some scenes without an image (Flow blocked, wrong picture shape, ...). This script lets the
// workflow run a second pass in a NEW browser session that makes ONLY those scenes, and then puts everything together again.
//
//   node shorts_retry.js plan    after pass 1. Finds the scene_NN images in downloads/final, works out which scene positions are missing,
//                                copies the finished images to shorts_keep/final (outside downloads/, which Flow may wipe), empties
//                                downloads/final, and writes prompts/shorts_flow_retry.json (only the missing prompts, same order) and
//                                prompts/shorts_flow_retry_map.json (retry position -> original scene position).
//                                Step output  missing=<count>  (0 = nothing to retry, pass 2 is skipped).
//   node shorts_retry.js merge   after pass 2 (also when pass 2 failed). The retry run names its images scene_01, scene_02 ... by position in
//                                the SHORT prompts file, so each one is renamed back to its real scene number and added to the pass 1
//                                images. downloads/final then holds the full set, exactly as if pass 1 had made everything.
// Nothing here is deleted for good: when merge finds no new image, the pass 1 images are simply put back.
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const PROMPTS = path.join(ROOT, process.env.PROMPTS_FILE || "prompts/shorts_flow.json");
const RETRY = path.join(ROOT, "prompts", "shorts_flow_retry.json");
const MAP = path.join(ROOT, "prompts", "shorts_flow_retry_map.json");
const FINAL = path.join(ROOT, "downloads", "final");
const KEEP = path.join(ROOT, "shorts_keep", "final");
const SCENE = /^scene_(\d+)\.(png|jpe?g|webp)$/i;
const MIN_BYTES = 3000;

function out(k, v) {
  console.log(k + "=" + v);
  if (process.env.GITHUB_OUTPUT) { try { fs.appendFileSync(process.env.GITHUB_OUTPUT, k + "=" + v + "\n"); } catch (e) {} }
}
function sceneFiles(dir) {
  const map = new Map(); // position -> { name, ext, file }
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return map; }
  for (const f of names) {
    const m = SCENE.exec(f);
    if (!m) continue;
    const file = path.join(dir, f);
    let size = 0;
    try { size = fs.statSync(file).size; } catch (e) {}
    if (size < MIN_BYTES) continue;
    map.set(parseInt(m[1], 10), { name: f, ext: m[2].toLowerCase(), file });
  }
  return map;
}
const pad = (n) => String(n).padStart(2, "0");
const rmrf = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) {} };

function plan() {
  let prompts = [];
  try { prompts = JSON.parse(fs.readFileSync(PROMPTS, "utf8")); } catch (e) { console.log("::warning::shorts_retry: cannot read " + PROMPTS + ": " + String(e && e.message).slice(0, 100)); }
  if (!Array.isArray(prompts) || !prompts.length) { out("missing", 0); return; }
  const have = sceneFiles(FINAL);
  const missing = [];
  for (let pos = 1; pos <= prompts.length; pos++) if (!have.has(pos)) missing.push(pos);
  console.log("Pass 1 made " + (prompts.length - missing.length) + " of " + prompts.length + " scenes" + (missing.length ? " | missing: " + missing.join(",") : ""));
  if (!missing.length) { out("missing", 0); return; }
  rmrf(path.join(ROOT, "shorts_keep"));
  fs.mkdirSync(KEEP, { recursive: true });
  for (const [, v] of have) fs.copyFileSync(v.file, path.join(KEEP, v.name));
  console.log("Kept " + have.size + " finished image(s) in shorts_keep/final");
  rmrf(FINAL); // pass 2 starts with an empty final folder, so a new scene_01 can never be taken for the old scene_01
  fs.writeFileSync(RETRY, JSON.stringify(missing.map((p) => prompts[p - 1]), null, 1));
  fs.writeFileSync(MAP, JSON.stringify(missing));
  out("missing", missing.length);
  out("missing_list", missing.join(","));
}

function merge() {
  if (!fs.existsSync(MAP)) { console.log("No retry map, nothing to merge"); return; }
  let map = [];
  try { map = JSON.parse(fs.readFileSync(MAP, "utf8")); } catch (e) {}
  const fresh = sceneFiles(FINAL);
  fs.mkdirSync(KEEP, { recursive: true });
  let added = 0;
  for (const [pos, v] of fresh) {
    const orig = map[pos - 1];
    if (!orig) continue;
    for (const f of fs.readdirSync(KEEP)) { const m = SCENE.exec(f); if (m && parseInt(m[1], 10) === orig) fs.unlinkSync(path.join(KEEP, f)); }
    fs.copyFileSync(v.file, path.join(KEEP, "scene_" + pad(orig) + "." + v.ext));
    console.log("Pass 2 made scene " + orig + " (retry image " + v.name + ")");
    added++;
  }
  rmrf(FINAL);
  fs.mkdirSync(FINAL, { recursive: true });
  for (const f of fs.readdirSync(KEEP)) fs.copyFileSync(path.join(KEEP, f), path.join(FINAL, f));
  const total = sceneFiles(FINAL).size;
  console.log("Merged: " + added + " new image(s) from pass 2, " + total + " scene image(s) in downloads/final");
  rmrf(MAP);
  out("merged_total", total);
}

const cmd = process.argv[2];
if (cmd === "plan") plan();
else if (cmd === "merge") merge();
else { console.error("usage: node shorts_retry.js plan|merge"); process.exit(2); }
