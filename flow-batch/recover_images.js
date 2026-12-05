#!/usr/bin/env node
// Rescues finished Flow images that are on this laptop but never reached long_images/ (so they were never uploaded to Google Drive).
//
// WHY: run_long.js copies the images of a batch into long_images/ only when the whole Flow session ends, and it deletes downloads/ before
// the next session. A cancelled / crashed / network-less session therefore leaves finished images in downloads/ that are never uploaded
// and are wiped later. This script looks for them and copies them into long_images/scene_NNN.<ext>. It never deletes anything.
//
// HOW an image is recognised: every Flow prompt of a long video starts with its scene tag ([s100] ...), and the ZAPI extension names the
// saved file "<time>-[s100]_<first words of the prompt>.jpg". A file is only taken when
//   - its tag belongs to a prompt of THIS package (long/long_flow.json) AND the words in its name are the start of that prompt
//     (so leftovers of another video with the same tag numbers are ignored),
//   - it is a real image of at least 10 KB with the wanted shape (FLOW_ASPECT landscape -> about 16:9; portrait -> about 9:16;
//     any other aspect name: only wider / taller than the other side is checked),
//   - it is not still being written (older than RECOVER_MIN_AGE_MS, default 20 s),
//   - the scene has no image in long_images/ yet.
// A file without a tag (older runs) is taken when the words in its name are the start of exactly one prompt of this package.
// Where it looks: everywhere under flow-batch/ (downloads/, home/Downloads, long_debug/, ...) and your real Downloads folder, except browser
// profiles, node_modules and long_images itself, plus the folders in RECOVER_DIRS (separated by ;), e.g. RECOVER_DIRS=C:\Users\you\Pictures
// (Files named only by a GUID carry no scene information and cannot be mapped.)
// The copy goes through long_images.tmp/ and is renamed into place, so an upload that runs at the same moment never sees a half-written image.
//
//   node recover_images.js          (run inside flow-batch/; exit code is always 0)
// Env: LONG_PROMPTS, LONG_CACHE (same as run_long.js), FLOW_ASPECT, RECOVER_DIRS, RECOVER_QUIET=1 (print only when something was rescued),
//      RECOVER_ONLY = folders (relative to flow-batch/ or full paths, separated by ;) to look in INSTEAD of the whole tree (fast mode of
//      image_sidecar.js: "downloads;home/Downloads"), RECOVER_MIN_AGE_MS (default 20000; the fast mode uses 3000).
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const PROMPTS = path.resolve(ROOT, process.env.LONG_PROMPTS || "long/long_flow.json");
const CACHE = path.resolve(ROOT, process.env.LONG_CACHE || "long_images");
const TMP = CACHE + ".tmp";
const ASPECT = String(process.env.FLOW_ASPECT || "landscape").toLowerCase();
const QUIET = process.env.RECOVER_QUIET === "1";
const MIN_AGE_MS = Math.max(0, parseInt(process.env.RECOVER_MIN_AGE_MS || "20000", 10) || 0);
const SKIP = new Set(["node_modules", "pw-browsers", "tools", "chrome-profile", "profile", "session", "extension", "appdata", ".git", "long_images", "long_images.tmp", "cache", "code cache", "gpucache"]);
const IMG = /\.(png|jpe?g|webp)$/i;
const info = (...a) => { if (!QUIET) console.log("[recover]", ...a); };
const say = (...a) => console.log("[recover]", ...a);

let prompts;
try { prompts = JSON.parse(fs.readFileSync(PROMPTS, "utf8")).map((p) => String(typeof p === "string" ? p : (p && p.prompt) || "")); }
catch (e) { info("no prompts file (" + path.relative(ROOT, PROMPTS) + ") - nothing to match against"); process.exit(0); }
const N = prompts.length;
const pad = (n) => String(n).padStart(3, "0");
const norm = (s) => String(s).toLowerCase().replace(/\[s\d{1,3}\]/g, "").replace(/[^a-z0-9]/g, "");
const byTag = new Map();
prompts.forEach((p, i) => { const m = /^\s*\[s(\d{1,3})\]/i.exec(p); if (m && !byTag.has(+m[1])) byTag.set(+m[1], i + 1); });

fs.mkdirSync(CACHE, { recursive: true });
function have(n) {
  const pre = "scene_" + pad(n) + ".";
  return fs.readdirSync(CACHE).some((f) => f.indexOf(pre) === 0 && fs.statSync(path.join(CACHE, f)).size > 10000);
}

function walk(dir, depth, out) {
  if (depth > 7) return;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name.toLowerCase())) walk(p, depth + 1, out); }
    else if (IMG.test(e.name)) out.push(p);
  }
}

// width / height of a PNG, JPEG or WebP (null when it cannot be read)
function dims(b) {
  try {
    if (b[0] === 0x89 && b[1] === 0x50) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += (m === 0xff ? 1 : 2); continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
        i += 2 + b.readUInt16BE(i + 2);
      }
      return null;
    }
    if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
      const t = b.toString("ascii", 12, 16);
      if (t === "VP8X") return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
      if (t === "VP8L") { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
      if (t === "VP8 ") return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    }
  } catch (e) {}
  return null;
}
// Wanted shape: landscape = 16:9, portrait = 9:16 (both +-6 %). A wrong-ratio image of the same orientation (4:3, 3:2) is NOT taken.
function orientationOk(file) {
  const d = dims(fs.readFileSync(file));
  if (!d || !d.w || !d.h) return true; // cannot tell: do not throw a good image away
  const r = d.w / d.h;
  if (/portrait|9:16/.test(ASPECT)) return Math.abs(r / (9 / 16) - 1) <= 0.06;
  if (/landscape|16:9/.test(ASPECT)) return Math.abs(r / (16 / 9) - 1) <= 0.06;
  return true;
}

let realHome = "";
try { realHome = require("os").userInfo().homedir; } catch (e) {} // the real user folder (the workflow step sets HOME to flow-batch/home)
const only = String(process.env.RECOVER_ONLY || "").split(";").map((s) => s.trim()).filter(Boolean).map((s) => path.resolve(ROOT, s));
const roots = only.length ? only : [ROOT].concat(realHome ? [path.join(realHome, "Downloads")] : []).concat(String(process.env.RECOVER_DIRS || "").split(";").map((s) => s.trim()).filter(Boolean));
const files = [];
for (const r of roots) walk(r, 0, files);

// scene number -> candidate files (newest first)
const pnList = prompts.map(norm);
// Which scene does this file belong to? 1) its [sNN] tag, when the words in the name are the start of that scene's prompt;
// 2) otherwise the words alone, when they are the start of exactly ONE prompt (old runs without tags, other tag numbering).
function resolve(stem) {
  const m = /\[s(\d{1,3})\]/i.exec(stem);
  const rest = m ? stem.slice(m.index + m[0].length) : stem.replace(/^\d{1,4}[\s._-]+/, "");
  const full = norm(rest);
  // The extension adds "_2", "_3" ... to the name when one prompt gives several images ("..._musi_2.jpg"), so the name is tried as it is
  // AND without those trailing digits (a prompt that really has digits there still matches the first way).
  const variants = [full];
  const cut = full.replace(/\d{1,2}$/, "");
  if (cut !== full) variants.push(cut);
  for (const dn of variants) {
    if (m) {
      const tag = parseInt(m[1], 10);
      const idx = byTag.size ? (byTag.get(tag) || 0) : (tag >= 1 && tag <= N ? tag : 0);
      if (idx && dn.length >= 6 && pnList[idx - 1].startsWith(dn.slice(0, 20))) return { idx, how: "tag" };
    }
  }
  for (const dn of variants) {
    if (dn.length >= 14) {
      const k = Math.min(dn.length, 24);
      let hit = 0, cnt = 0;
      for (let i = 0; i < N && cnt < 2; i++) if (pnList[i].length >= 14 && pnList[i].slice(0, k) === dn.slice(0, k)) { hit = i + 1; cnt++; }
      if (cnt === 1) return { idx: hit, how: "text" };
    }
  }
  return null;
}
const cands = new Map();
let seen = 0;
for (const f of files) {
  const stem = path.basename(f).replace(/^\d{10,}-/, "").replace(IMG, "");
  const r = resolve(stem);
  if (!r) continue;
  seen++;
  let st;
  try { st = fs.statSync(f); } catch (e) { continue; }
  if (st.size <= 10000 || Date.now() - st.mtimeMs < MIN_AGE_MS) continue;
  if (!cands.has(r.idx)) cands.set(r.idx, []);
  cands.get(r.idx).push({ f, mtime: st.mtimeMs, how: r.how });
}

const got = [];
for (const [idx, list] of [...cands.entries()].sort((a, b) => a[0] - b[0])) {
  if (have(idx)) continue;
  list.sort((a, b) => b.mtime - a.mtime);
  for (const c of list) {
    if (!orientationOk(c.f)) continue;
    const ext = path.extname(c.f).toLowerCase().replace("jpeg", "jpg");
    try {
      fs.mkdirSync(TMP, { recursive: true });
      const tmp = path.join(TMP, "scene_" + pad(idx) + ext);
      fs.copyFileSync(c.f, tmp);
      fs.renameSync(tmp, path.join(CACHE, "scene_" + pad(idx) + ext));
      got.push(idx);
      say("scene " + pad(idx) + " rescued (" + c.how + ") from " + (c.f.indexOf(ROOT) === 0 ? path.relative(ROOT, c.f) : c.f));
      break;
    } catch (e) { say("::warning::could not copy " + c.f + ": " + String(e && e.message).slice(0, 100)); }
  }
}
if (got.length) say("rescued " + got.length + " image(s) into " + path.relative(ROOT, CACHE) + ": scenes " + got.join(","));
else info("nothing to rescue (" + files.length + " image file(s) looked at, " + seen + " matched a scene of this package)");
