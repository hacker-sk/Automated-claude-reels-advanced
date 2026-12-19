// Flow runner WITHOUT the ZAPI extension ("direct mode"), rebuilt for the long landscape video engine.
//
// Instead of the extension queue, every prompt is typed into Flow's own prompt box like a person, sent with the arrow button, and the run waits
// for that one image before it goes on. Between two prompts it waits a random 45-90 seconds (FLOW_DELAY_MIN / FLOW_DELAY_MAX); when that wait is
// a minute or longer it is spent browsing 1-2 random sites in a temporary tab (pause_browse.js, FLOW_PAUSE_BROWSE=on), then the Flow tab comes back.
//
// Where it fits: run_long.js starts one of these per batch  (node -r ./use_profile_session.js -r ./flow_tab_keep.js run_flow_direct.js), exactly
// like it starts run_flow_patched_long.js for the extension. Same login (the signed-in browser on port 9333), same Flow tab kept between
// batches, same settings check (applyFlowSettings), same output the engine reads:
//   downloads/final/scene_NN.<ext>   (NN = position in this batch's prompts file)  + downloads/final/manifest.json
//   debug/blocked-final.flag         (only when Flow is STILL blocked after every in-session retry)
// and, when the engine passes FLOW_SCENE_IDS (the scene numbers of this batch), every image is ALSO saved at once as
//   long_images/scene_NNN.<ext>      (NNN = the scene number), so the background uploader sends it to Google Drive within ~45 s.
//
// How an image is captured (no downloads, no extension): the network responses of the Flow page are watched; while a prompt waits, every NEW
// image response (png / jpeg / webp, at least 30 KB, the wanted shape and width) is a candidate and the largest one is kept. If nothing came
// through the network, the page itself is read: new <img> / blob images of the gallery are fetched (second way). An image that is already in
// long_images or was already saved in this run (same SHA-256) is never saved a second time.
//
// Features (all switchable):
//   - typing: the first 18-45 characters are typed key by key with human timing (human.js), the rest is pasted like a copied prompt
//     (FLOW_TYPE_MODE=mixed, default | type = all keys | paste = all pasted)
//   - clicks go through human.js (curved path, detours, overshoot); idle mouse drifts while waiting
//   - a prompt that failed ("have not been charged" / "failed to generate") or timed out is tried once more, after a delay
//   - "We noticed some unusual activity": up to FLOW_BLOCK_RETRIES (default 5, max 5) retries INSIDE the session. The waits are random: 2-3 min for
//     retries 1-2, 5-7 min for 3-5, spent browsing sites. A retry does NOT reload Flow: it waits on the SAME Flow page, removes the failed tile,
//     re-checks the settings, and sends the same prompt again. Flow is only reloaded when a new pass / session starts.
//   - when the internet is gone the run waits for it (DNS check) instead of counting that as a block
//   - time budget FLOW_MAX_WAIT_MIN (set by run_long.js): no new prompt is started in the last 4 minutes
//   - library guard (library_guard.js, 2026-12-19): before the settings and the first prompt, this run's own new Library (run-<time>-<runid>) must be in
//     Flow's sidebar; when it is not, it is created now, and when that fails the batch stops with a loud error (FLOW_LIBRARY_GUARD=off to switch off)
//   - cross-run link (image_ledger.js, 2026-12-19): a re-run of a cancelled package reuses the package's Library; pictures the earlier run made there
//     but did not save are fetched again and saved BEFORE any prompt is sent (recoverFromEarlierRun), so nothing is paid for twice
//   - SHORTS FIXES (2026-12-19, second round):
//       * ANY SHAPE (Hindi shorts only, FLOW_ACCEPT_ANY_SHAPE=on|off to force): a picture Flow made for a prompt is ALWAYS kept as that prompt's scene,
//         whatever its shape or size. Order of preference: right shape + wide enough > right shape but small (a thumbnail, when no bigger copy can be
//         fetched) > another shape. A picture of another shape is only taken when this package's own Library is open (nothing else is on the page)
//         and the picture does not belong to another prompt (address / hash seen for another prompt). The video step centres it (render_hindi_flow.py).
//       * bigger copies: a second version of the same picture that arrives while the prompt waits is kept (before, the same address was dropped), and
//         a small picture is asked again in bigger sizes (upgradeSmall)
//       * the page-watch timer is stopped at the end of every batch (the shared Camoufox host runs every batch in ONE process: old timers used to
//         log the next batch's pictures under the old batch's last scene)
//       * a batch that crashes still writes its ledger verdict (the host replaces process.exit, so the on-exit hook never ran there)
//       * every picture seen on the page is hashed; a re-run finds its earlier pictures by that hash on the reopened Library page (no stored address needed)
//
// Env: PROMPTS_FILE, FLOW_COUNT (forced to 1), FLOW_MODEL, FLOW_ASPECT, FLOW_SCENE_IDS, LONG_CACHE, FLOW_MAX_WAIT_MIN, FLOW_DELAY_MIN / FLOW_DELAY_MAX (s),
// FLOW_DELAY_BROWSE_MIN (s, default 60), FLOW_PROMPT_WAIT_SECONDS (default 180), FLOW_MIN_WIDTH (default 600), FLOW_BLOCK_RETRIES, FLOW_TYPE_MODE.
"use strict";
const fs = require("fs");
const path = require("path");
const dns = require("dns");
const crypto = require("crypto");
const { chromium } = require("playwright");
const { applyFlowSettings, resolveAspect, matchesAspect } = require("./flow_helpers");
const { validateModel } = require("./flow_utils");
try { require("./flow_match"); } catch (e) { console.log("::warning::flow_match.js (human layer) not loaded:", String(e && e.message).slice(0, 120)); } // loads and installs human.js
const human = require("./human");
let pauseBrowse = null;
try { pauseBrowse = require("./pause_browse"); } catch (e) { pauseBrowse = null; }

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
const FLOW_URL = process.env.FLOW_URL || cfg.flowUrl;
const DL_DIR = path.resolve(__dirname, "downloads");
const FINAL_DIR = path.join(DL_DIR, "final");
const REJECTED_DIR = path.join(DL_DIR, "rejected");
const DEBUG_DIR = path.resolve(__dirname, "debug");
const CACHE = path.resolve(__dirname, process.env.LONG_CACHE || "long_images");
const PROMPTS_FILE = path.resolve(__dirname, process.env.PROMPTS_FILE || "prompts/batch.json");
for (const d of [FINAL_DIR, DEBUG_DIR]) fs.mkdirSync(d, { recursive: true });

const NL = String.fromCharCode(10);
const SCRIPT_START = Date.now();
const rand = (a, b) => a + Math.random() * (b - a);
const num = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) && n >= 0 ? n : d; };
const BUDGET_MS = (num(process.env.FLOW_MAX_WAIT_MIN, 0) || 90) * 60000;
const PROMPT_WAIT_MS = (num(process.env.FLOW_PROMPT_WAIT_SECONDS, 180) || 180) * 1000;
const DELAY_MIN = num(process.env.FLOW_DELAY_MIN, 45);
const DELAY_MAX = Math.max(DELAY_MIN, num(process.env.FLOW_DELAY_MAX, 90));
const BROWSE_MIN_S = num(process.env.FLOW_DELAY_BROWSE_MIN, 60);
const MIN_WIDTH = parseInt(process.env.FLOW_MIN_WIDTH || "600", 10) || 0;
const SETTLE_MS = 6000; // after the first candidate image: wait a little for a larger version of the same image
const TYPE_MODE = String(process.env.FLOW_TYPE_MODE || "mixed").toLowerCase();
const BLOCK_RETRIES = (() => { const n = parseInt(process.env.FLOW_BLOCK_RETRIES || "5", 10); return Number.isNaN(n) ? 5 : Math.max(0, Math.min(n, 5)); })();
const timeLeft = () => SCRIPT_START + BUDGET_MS - Date.now();
const blockWaitSec = (n) => { const r = n <= 2 ? [2, 3] : [5, 7]; return Math.max(1, Math.round((r[0] + Math.random() * (r[1] - r[0])) * 60 * num(process.env.FLOW_BLOCK_WAIT_SCALE, 1))); }; // FLOW_BLOCK_WAIT_SCALE only for tests

// The long landscape job (same test as package_key.js) must keep its strict shape; the Hindi shorts keep every picture Flow made.
const LONG_JOB = !!(process.env.LONG_DRIVE_SUB || process.env.LONG_BUDGET_MIN || process.env.LONG_ROUNDS || process.env.LONG_PROMPTS);
const ANY_SHAPE = (() => {
  const v = String(process.env.FLOW_ACCEPT_ANY_SHAPE || "").trim().toLowerCase();
  if (v === "on" || v === "1" || v === "true") return true;
  if (v === "off" || v === "0" || v === "false") return false;
  return !LONG_JOB && !!(process.env.SHORTS_CHUNK || process.env.SHORTS_DRIVE_SUB);
})();
const SHAPE_MIN_SIDE = 200;   // a picture of another shape must be at least this many px on both sides to count as a Flow picture
let LIB_SCOPED = false;       // true when the package's own Library is open (library guard): then nothing else is on the page
let __failSweep = null;      // set by main(): writes the ledger verdict when the batch crashes

const WANT = Object.assign({ agent: "off", model: "Nano Banana Lite", aspect: "portrait", count: 1 }, cfg.flowSettings || {});
if ((process.env.FLOW_MODEL || "").trim()) WANT.model = process.env.FLOW_MODEL.trim();
if ((process.env.FLOW_ASPECT || "").trim()) WANT.aspect = process.env.FLOW_ASPECT.trim();
WANT.count = 1; // direct mode: one image per prompt
const ASP = resolveAspect(WANT.aspect);
if (!ASP) throw new Error("Unknown aspect '" + WANT.aspect + "'. Use portrait, landscape, square, 3:4 or 4:3 (or 9:16 / 16:9 / 1:1).");
const MODEL_CHECK = validateModel(WANT.model, cfg.allowedModels);
if (!MODEL_CHECK.ok) throw new Error("Invalid model: " + MODEL_CHECK.reason);

const BLOCK_RE = /noticed some unusual activity/i;
const BLOCK_G = /noticed some unusual activity/gi;
const FAIL_RE = /have not been charged|failed to generate/gi;
// Without a reload the failed tile of an earlier block stays on the page, so a block is a NEW notice: the count must go up.
const countBlock = (t) => (String(t || "").match(BLOCK_G) || []).length;

const EVID = { mode: "direct", console: [], pageErrors: [], results: [] };
function redact(s) { return String(s || "").replace(/[A-Za-z0-9_-]{40,}/g, "[redacted]").slice(0, 300); }
function safeUrl(u) { try { const x = new URL(u); return x.host + x.pathname; } catch (e) { return redact(u); } }
function normUrl(u) { try { const x = new URL(u); return x.origin + x.pathname; } catch (e) { return String(u).split("?")[0]; } }
// The address of a picture as the ledger keeps it (so an earlier run's picture can be fetched again): without the fragment and without
// signature / token / key / auth parameters; blob: and data: pictures cannot be fetched again and give "".
function keepSrc(u) {
  const s = String(u || "");
  if (!s || /^(blob|data):/.test(s)) return "";
  try {
    const x = new URL(s);
    x.hash = "";
    for (const k of [...x.searchParams.keys()]) if (/sig|token|key|auth|cookie|credential|expires/i.test(k)) x.searchParams.delete(k);
    return x.toString().slice(0, 700);
  } catch (e) { return ""; }
}
function sha(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }
function sha8(buf) { return sha(buf).slice(0, 8); }
function pad(n, w) { return String(n).padStart(w, "0"); }

function imgType(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return ".png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ".jpg";
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return ".webp";
  return null;
}
function imageSize(buf) {
  try {
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const m = buf[i + 1];
        if (m === 0xff) { i++; continue; }
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
    if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
      const fmt = buf.toString("ascii", 12, 16);
      if (fmt === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (fmt === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (fmt === "VP8L") { const b = buf.readUInt32LE(21); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
    }
  } catch (e) {}
  return null;
}
function clearDir(dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir)) fs.rmSync(path.join(dir, e), { recursive: true, force: true });
}

// .json: array of strings or {prompt}. .txt: prompts separated by a blank line. Each prompt is flattened to one line.
function loadPrompts() {
  const text = fs.readFileSync(PROMPTS_FILE, "utf8").replace(/\r/g, "");
  let list;
  if (PROMPTS_FILE.endsWith(".txt")) list = text.split(/\n[ \t]*\n/);
  else list = JSON.parse(text).map((p) => (typeof p === "string" ? p : p.prompt));
  return list.filter(Boolean).map((p) => p.replace(/\s*\n\s*/g, " ").trim()).filter(Boolean);
}

// DNS check of the Flow host: a network outage is waited out, it is not a Flow block.
async function waitOnline(maxMin) {
  let host = "flow.google.com";
  try { host = new URL(FLOW_URL).hostname || host; } catch (e) {}
  const end = Date.now() + (maxMin || 30) * 60000;
  let down = false, since = 0, lastLog = 0;
  for (;;) {
    try { await dns.promises.lookup(host); if (down) console.log("Network is back after " + Math.round((Date.now() - since) / 1000) + " s"); return true; }
    catch (e) {
      if (!down) { down = true; since = Date.now(); }
      if (Date.now() - lastLog > 60000) { lastLog = Date.now(); console.log("::warning::No internet (DNS lookup failed) - waiting until it is back"); }
      if (Date.now() > end) return false;
      await new Promise((r) => setTimeout(r, 10000));
    }
  }
}

// ---- images already known: the cache of the long video (never saved twice) ----
const HASHES = new Set();
function loadCacheHashes() {
  try {
    for (const f of fs.readdirSync(CACHE)) {
      if (!/\.(png|jpe?g|webp)$/i.test(f)) continue;
      try { HASHES.add(sha(fs.readFileSync(path.join(CACHE, f)))); } catch (e) {}
    }
  } catch (e) {}
}
function haveScene(n) {
  try { const pre = "scene_" + pad(n, 3) + "."; return fs.readdirSync(CACHE).some((f) => f.indexOf(pre) === 0 && fs.statSync(path.join(CACHE, f)).size > 10000); }
  catch (e) { return false; }
}

// ---- image capture (network responses of the Flow page) ----
const SEEN_URLS = new Set();   // image urls the Flow page has loaded; only urls first seen while a prompt waits are candidates
const CAND_LOG = [];           // debug/direct-images.json
const OWNER = new Map();       // picture address (without query) -> index of the prompt it was attributed to
const SHA_OWNER = new Map();   // picture hash (8 hex) -> index of the prompt it was attributed to
let cur = null;                // the prompt that is waiting: { idx, cands: [], first, norms, fulls }
let FLOW = null;               // the Flow page (images of other tabs, e.g. the browsing tab, are ignored)

function onResponse(r) {
  (async () => {
    try {
      if (!FLOW || r.status() !== 200) return;
      let pg = null;
      try { pg = r.frame().page(); } catch (e) { return; }
      if (pg !== FLOW) return;
      const ct = String(r.headers()["content-type"] || "").toLowerCase();
      if (!/^image\/(png|jpe?g|webp)/.test(ct)) return;
      const full = r.url();
      const key = normUrl(full);
      const known = SEEN_URLS.has(key);
      SEEN_URLS.add(key);
      const c = cur;
      if (!c) return;
      c.norms = c.norms || new Set();
      c.fulls = c.fulls || new Set();
      // The same address again while THIS prompt waits (another size of the same picture) is looked at too; before, it was dropped, so a bigger
      // copy of a picture that first came as a thumbnail was never seen. Any other already-known address is still ignored.
      if (known && !(c.norms.has(key) && !c.fulls.has(full))) return;
      c.fulls.add(full);
      const buf = await r.body();
      if (buf.length < 30000) return;
      const ext = imgType(buf);
      if (!ext) return;
      if (known) {
        const prev = c.cands.filter((x) => x.norm === key).reduce((m, x) => Math.max(m, x.buf.length), 0);
        if (buf.length < prev * 1.15) return; // only a clearly bigger copy is worth keeping
      }
      c.norms.add(key);
      c.cands.push({ buf, ext, size: imageSize(buf), url: safeUrl(full), via: "network", src: full, norm: key });
      if (!c.first) c.first = Date.now();
    } catch (e) {}
  })();
}

// ---- results ----
let prompts = [];
let SCENE_IDS = [];
const state = [];   // { state, ui_status, attempts }
const files = [];   // saved scene file name per prompt (downloads/final)
const kept = [];    // manifest rows
let rejectedCount = 0;

// ---- which captured pictures are usable (tiers) ----
//   3 = the wanted shape and wide enough (the only kind the long video takes)
//   2 = the wanted shape but small (a thumbnail)            - Hindi shorts only (ANY_SHAPE)
//   1 = another shape (nothing else is on the page)         - Hindi shorts only, only with the package's own Library open
//   0 = not usable: the same picture was already saved, or it belongs to another prompt, or it is tiny
function shapeOk(x) { return matchesAspect(x.size, ASP); }
function wideOk(x) { return !MIN_WIDTH || !x.size || x.size.w >= MIN_WIDTH; }
function foreign(x, i) {
  const o = x.norm ? OWNER.get(x.norm) : undefined;
  if (o !== undefined && o !== i) return "belongs to prompt " + (o + 1);
  const h = SHA_OWNER.get(sha8(x.buf));
  if (h !== undefined && h !== i) return "same picture as prompt " + (h + 1);
  return "";
}
function tierOf(x, i) {
  if (HASHES.has(sha(x.buf))) return 0;
  if (!ANY_SHAPE) return shapeOk(x) && wideOk(x) ? 3 : 0;
  if (foreign(x, i)) return 0;
  if (shapeOk(x) && wideOk(x)) return 3;
  if (shapeOk(x)) return 2;
  if (!LIB_SCOPED) return 0;
  if (x.size && (x.size.w < SHAPE_MIN_SIDE || x.size.h < SHAPE_MIN_SIDE)) return 0;
  return 1;
}

// Saves the best candidate of prompt i: downloads/final/scene_NN.<ext> and (with FLOW_SCENE_IDS) long_images/scene_NNN.<ext>.
function finalizePrompt(i, c) {
  if (!c || !c.cands.length) return "none";
  const rows = c.cands.map((x) => ({ prompt: i + 1, via: x.via, url: x.url, bytes: x.buf.length, width: x.size ? x.size.w : null, height: x.size ? x.size.h : null, ratio_ok: matchesAspect(x.size, ASP), chosen: false }));
  const good = [];
  c.cands.forEach((x, k) => { const t = tierOf(x, i); if (t > 0) good.push({ x, k, t }); });
  if (!good.length) {
    fs.mkdirSync(REJECTED_DIR, { recursive: true });
    c.cands.forEach((x, k) => { rejectedCount += 1; try { fs.writeFileSync(path.join(REJECTED_DIR, "scene_" + pad(i + 1, 2) + "_" + (k + 1) + x.ext), x.buf); } catch (e) {} });
    CAND_LOG.push(...rows);
    return "rejected";
  }
  good.sort((a, b) => b.t - a.t || b.x.buf.length - a.x.buf.length);
  const best = good[0];
  rows[best.k].chosen = true;
  rows[best.k].tier = best.t;
  const name = "scene_" + pad(i + 1, 2) + best.x.ext;
  fs.writeFileSync(path.join(FINAL_DIR, name), best.x.buf);
  HASHES.add(sha(best.x.buf));
  if (best.x.norm) OWNER.set(best.x.norm, i);
  SHA_OWNER.set(sha8(best.x.buf), i);
  files[i] = name;
  if (best.t < 3) console.log("Prompt " + (i + 1) + ": no picture of the wanted shape and size came, so the picture Flow made for this prompt is used as it is (" + (best.x.size ? best.x.size.w + "x" + best.x.size.h : "size unknown") + ", " + (best.t === 2 ? "small" : "another shape") + ") - the video step centres it");
  const sceneNo = SCENE_IDS.length === prompts.length ? SCENE_IDS[i] : 0;
  if (sceneNo && !haveScene(sceneNo)) {
    try {
      const tmpDir = CACHE + ".tmp";
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.mkdirSync(CACHE, { recursive: true });
      const tmp = path.join(tmpDir, "scene_" + pad(sceneNo, 3) + best.x.ext);
      fs.writeFileSync(tmp, best.x.buf);
      fs.renameSync(tmp, path.join(CACHE, "scene_" + pad(sceneNo, 3) + best.x.ext)); // the uploader never sees a half-written image
      console.log("Scene " + pad(sceneNo, 3) + " saved to " + path.basename(CACHE) + " (" + Math.round(best.x.buf.length / 1024) + " KB" + (best.x.size ? ", " + best.x.size.w + "x" + best.x.size.h : "") + ", via " + best.x.via + ")");
    } catch (e) { console.log("::warning::could not save scene " + sceneNo + " into the cache: " + String(e && e.message).slice(0, 120)); }
  }
  kept.push({ file: "final/" + name, scene: sceneNo || i + 1, via: best.x.via, bytes: best.x.buf.length, width: best.x.size ? best.x.size.w : null, height: best.x.size ? best.x.size.h : null, tier: best.t });
  CAND_LOG.push(...rows);
  return "saved";
}

async function main() {
  prompts = loadPrompts();
  if (!prompts.length) throw new Error("No prompts found in " + PROMPTS_FILE);
  SCENE_IDS = String(process.env.FLOW_SCENE_IDS || "").split(",").map((s) => parseInt(s, 10)).filter((n) => n > 0);
  if (SCENE_IDS.length && SCENE_IDS.length !== prompts.length) { console.log("::warning::FLOW_SCENE_IDS has " + SCENE_IDS.length + " numbers for " + prompts.length + " prompts - images are saved to downloads/final only"); SCENE_IDS = []; }
  prompts.forEach(() => state.push({ state: "PROMPT_QUEUED", ui_status: "", attempts: 0 }));
  loadCacheHashes();
  console.log("Direct mode (no extension). Prompts loaded:", prompts.length, "| budget:", Math.round(BUDGET_MS / 60000), "min | delay between images " + DELAY_MIN + "-" + DELAY_MAX + " s | type mode " + TYPE_MODE + " | any shape " + (ANY_SHAPE ? "ON (every picture Flow makes is kept)" : "off"));
  console.log("Wanted Flow settings:", JSON.stringify(WANT), "-> ratio", ASP.label, "| model check:", JSON.stringify(MODEL_CHECK));
  clearDir(FINAL_DIR);
  clearDir(REJECTED_DIR);

  const context = await chromium.launchPersistentContext(path.join(__dirname, "profile"), {
    headless: false,
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    args: ["--no-sandbox"]
  });
  context.on("response", onResponse);

  const flow = await context.newPage(); // the FIRST newPage is the Flow tab (flow_tab_keep.js relies on that)
  FLOW = flow;
  flow.on("console", (m) => { if (m.type() === "error" && EVID.console.length < 100) EVID.console.push({ t: new Date().toISOString(), text: redact(m.text()) }); });
  flow.on("pageerror", (e) => { if (EVID.pageErrors.length < 50) EVID.pageErrors.push(redact(e && e.message)); });

  async function snapshot(name) {
    try {
      const t = await flow.locator("body").innerText().catch(() => "");
      fs.writeFileSync(path.join(DEBUG_DIR, name + "-text.txt"), t.slice(0, 4000));
      await flow.screenshot({ path: path.join(DEBUG_DIR, name + ".png"), timeout: 10000 }).catch(() => {});
    } catch (e) {}
  }
  async function bodyText() { return flow.locator("body").innerText().catch(() => ""); }
  // New Flow home page (Dec 2026): no automatic redirect into a project any more, and a welcome tour + promo banners sit on top.
  async function dismissFlowOverlays() {
    for (let i = 0; i < 5; i++) {
      let did = false;
      // exact names only: the page also has a "Skip to main content" link that a substring match would hit first
      for (const nameRe of [/^skip$/i, /^got it$/i, /^no thanks$/i, /^dismiss$/i]) {
        const b = flow.getByRole("button", { name: nameRe }).first();
        if (await b.isVisible().catch(() => false)) { await b.click({ timeout: 3000 }).catch(() => {}); did = true; await flow.waitForTimeout(700); }
      }
      if (!did) break;
    }
  }
  const onProjectUrl = () => /\/project\//.test(flow.url()) && flow.url().indexOf("accounts.google.com") === -1;
  async function openProjectFromHome() {
    await dismissFlowOverlays();
    const direct = (process.env.FLOW_PROJECT_URL || cfg.flowProjectUrl || "").trim();
    if (direct) { await flow.goto(direct, { waitUntil: "domcontentloaded" }).catch(() => {}); for (let k = 0; k < 10 && !onProjectUrl(); k++) await flow.waitForTimeout(1500); if (onProjectUrl()) return; }
    const tab = flow.getByText(/^Projects$/).first();
    if (await tab.isVisible().catch(() => false)) { await tab.click({ timeout: 5000 }).catch(() => {}); await flow.waitForTimeout(2500); }
    await dismissFlowOverlays();
    const wantName = (process.env.FLOW_PROJECT_NAME || cfg.flowProjectName || "").trim().toLowerCase();
    let link = null;
    for (let k = 0; k < 10 && !link; k++) {
      const links = flow.locator('a[href*="/project/"]');
      const n = await links.count().catch(() => 0);
      if (n) {
        link = links.first();
        if (wantName) for (let i = 0; i < n; i++) { const t = ((await links.nth(i).innerText().catch(() => "")) || "").toLowerCase(); if (t.includes(wantName)) { link = links.nth(i); break; } }
      } else await flow.waitForTimeout(1500);
    }
    if (!link) { console.log("::warning::Flow home loaded but no project link was found"); return; }
    await link.click({ timeout: 8000 }).catch(() => {});
    for (let k = 0; k < 15 && !onProjectUrl(); k++) await flow.waitForTimeout(1500);
  }
  async function gotoFlow() {
    await waitOnline(30);
    await flow.goto(FLOW_URL, { waitUntil: "domcontentloaded" });
    for (let k = 0; k < 13 && !/\/project\//.test(flow.url()); k++) await flow.waitForTimeout(2000); // the fresh-Library step may still be running
    if (!onProjectUrl() && flow.url().indexOf("accounts.google.com") === -1) { await flow.waitForTimeout(2500); await openProjectFromHome().catch((e) => console.log("::warning::openProjectFromHome:", redact(e && e.message))); }
    await flow.waitForTimeout(Math.round(rand(3000, 5000)));
  }

  // ---- open Flow (a reused tab is already there: flow_tab_keep.js skips the first load) ----
  await gotoFlow();
  const onProject = /\/project\//.test(flow.url()) && flow.url().indexOf("accounts.google.com") === -1;
  console.log("Flow after load:", safeUrl(flow.url()), "| on project:", onProject);
  await snapshot("01b-flow-load");
  if (!onProject) {
    const t = (await bodyText()).slice(0, 300).replace(/\s+/g, " ");
    const signedOut = flow.url().indexOf("accounts.google.com") !== -1 || /\bsign in\b/i.test(t.slice(0, 200)) && !/Projects|Quick Flows/i.test(t);
    throw new Error((signedOut ? "AUTH FAILED: Flow is signed out (ended on " : "PROJECT NOT OPENED: Flow home loaded but the project could not be opened (ended on ") + safeUrl(flow.url()) + "). " + (signedOut ? "Run Flow Cloud Login Refresh / Flow Manual Login again." : "Set FLOW_PROJECT_URL or flowProjectName. Page text: " + redact(t)));
  }

  // Library guard (2026-12-19): this run's own new Library must be in the sidebar before anything is typed. See library_guard.js.
  const guardHow = await require("./library_guard").ensureRunLibrary(flow, human);
  LIB_SCOPED = guardHow === "reused" || guardHow === "created"; // the package's own Library is open: only this package's pictures are on the page

  async function applySceneSettings() {
    await flow.bringToFront().catch(() => {});
    EVID.settings = await applyFlowSettings(flow, WANT, DEBUG_DIR);
    console.log("Flow settings verified:", EVID.settings.verified, "| verdict:", EVID.settings.verdict);
    if (EVID.settings.verdict === "wrong" && cfg.abortOnSettingsMismatch !== false) {
      throw new Error("SETTINGS MISMATCH: Flow shows '" + EVID.settings.chipAfter + "' but wanted " + WANT.model + " / " + ASP.label + " / x" + WANT.count + ". Nothing was submitted. See debug/02b-settings-*.png");
    }
    if (!EVID.settings.verified && EVID.settings.verdict === "unknown") {
      console.log("::warning::Flow settings could NOT be verified (chip unreadable) - going on, the per-image shape check still protects the output.");
      if (cfg.abortOnUnverifiedSettings === true) throw new Error("SETTINGS UNVERIFIED: could not read the Flow settings chip and abortOnUnverifiedSettings is true. Nothing was submitted.");
    }
  }
  await applySceneSettings();

  // ---- Flow's own prompt box ----
  async function findBox() {
    const makers = [
      () => flow.getByRole("textbox", { name: /what do you want to create/i }),
      () => flow.getByPlaceholder(/what do you want to create/i),
      () => flow.locator('[contenteditable="true"]'),
      () => flow.locator("textarea")
    ];
    for (const mk of makers) {
      try {
        const l = mk().last();
        await l.waitFor({ state: "visible", timeout: 2500 });
        return l;
      } catch (e) {}
    }
    return null;
  }
  async function boxText(box) {
    return box.evaluate((el) => String((el.tagName !== "DIV" && el.value !== undefined && el.value !== null) ? el.value : (el.innerText || el.textContent || ""))).catch(() => "");
  }
  // A short, human look at the page before typing: the mouse wanders, sometimes a little scroll.
  async function glance() {
    try {
      await human.wander(flow);
      if (Math.random() < 0.5) await flow.mouse.wheel(0, rand(-250, 250));
    } catch (e) {}
  }
  // Puts the prompt into the box: first characters key by key (human timing), the rest pasted - or all typed / all pasted (FLOW_TYPE_MODE).
  async function enterText(text) {
    if (TYPE_MODE === "paste") { await flow.keyboard.insertText(text); return; }
    if (TYPE_MODE === "type" || text.length < 60) { await human.type(flow, text); return; }
    const head = Math.min(text.length - 1, Math.round(rand(18, 45)));
    await human.type(flow, text.slice(0, head));
    await flow.waitForTimeout(Math.round(rand(500, 1400)));
    await flow.keyboard.insertText(text.slice(head));
    await flow.waitForTimeout(Math.round(rand(400, 1200)));
  }
  async function sendPrompt(text, first) {
    const box = await findBox();
    if (!box) {
      await snapshot("d00-no-box");
      const e = new Error("PROMPT BOX NOT FOUND: could not find Flow's prompt box on the page (see debug/d00-no-box.png). Flow's page layout may have changed.");
      e.fatal = true;
      throw e;
    }
    if (first) {
      try {
        const html = await box.evaluate((el) => { let p = el; for (let k = 0; k < 4 && p.parentElement; k++) p = p.parentElement; return p.outerHTML.slice(0, 8000); });
        fs.writeFileSync(path.join(DEBUG_DIR, "direct-box.html"), html);
      } catch (e) {}
    }
    await glance();
    await box.click({ timeout: 10000 }); // human.js: curved move, then the click
    await flow.keyboard.press("Control+A");
    await flow.keyboard.press("Backspace");
    await enterText(text);
    // The box must now hold the prompt; if the paste did not register, clear it and type everything key by key.
    let have = (await boxText(box)).trim();
    if (have.length < Math.min(text.length, 40) * 0.8) {
      console.log("::warning::the pasted text did not show in the box (" + have.length + " chars) - typing the whole prompt key by key");
      await flow.keyboard.press("Control+A");
      await flow.keyboard.press("Backspace");
      await human.type(flow, text);
      have = (await boxText(box)).trim();
    }
    await flow.waitForTimeout(Math.round(rand(600, 1800)));
    if (first) await snapshot("d01-typed");
    const btn = flow.locator('button:has-text("arrow_forward")').last();
    let clicked = false;
    try {
      await btn.waitFor({ state: "visible", timeout: 3000 });
      if (await btn.isEnabled()) { await btn.click({ timeout: 5000 }); clicked = true; }
    } catch (e) {}
    if (!clicked) await flow.keyboard.press("Enter");
    await flow.waitForTimeout(3000);
    let left = (await boxText(box)).trim();
    if (left.length > 20) {
      await flow.keyboard.press("Enter");
      await flow.waitForTimeout(3000);
      left = (await boxText(box)).trim();
      if (left.length > 20) throw new Error("SUBMIT FAILED: the prompt is still in the box after the send button and Enter");
    }
    if (first) await snapshot("d02-submitted");
  }

  // Second way to get the image: the gallery itself. Fetches <img> / blob images that were not on the page before the prompt was sent.
  async function domImages() {
    return flow.evaluate(() => [...document.querySelectorAll("img")].map((i) => ({ src: i.currentSrc || i.src || "", w: i.naturalWidth || 0, h: i.naturalHeight || 0 })).filter((x) => x.src && x.w >= 300)).catch(() => []);
  }
  async function fetchImg(src) {
    try {
      if (/^(blob|data):/.test(src)) {
        const b64 = await flow.evaluate(async (u) => {
          const r = await fetch(u);
          const b = new Uint8Array(await r.arrayBuffer());
          let s = "";
          for (let k = 0; k < b.length; k += 0x8000) s += String.fromCharCode.apply(null, b.subarray(k, k + 0x8000));
          return btoa(s);
        }, src);
        return Buffer.from(b64, "base64");
      }
      const r = await context.request.get(src, { timeout: 30000 });
      return r.ok() ? await r.body() : null;
    } catch (e) { return null; }
  }
  // Reads the gallery for images that were not on the page before the prompt was sent and adds them as candidates (via "page").
  async function readNewDomImages(c, domBefore) {
    const imgs = (await domImages()).filter((x) => !domBefore.has(normUrl(x.src)));
    c.norms = c.norms || new Set();
    for (const x of imgs.slice(0, 4)) {
      const buf = await fetchImg(x.src);
      if (!buf || buf.length < 30000) continue;
      const ext = imgType(buf);
      if (!ext) continue;
      c.norms.add(normUrl(x.src));
      c.cands.push({ buf, ext, size: imageSize(buf), url: safeUrl(x.src), via: "page", src: x.src, norm: normUrl(x.src) });
    }
    return c.cands.length;
  }

  // A small picture (a thumbnail) is asked again in bigger sizes; a bigger copy is added as one more candidate and wins by size. When no bigger copy
  // can be fetched, the small one stays and is used as it is (tier 2) - a picture Flow made is never thrown away for being small.
  async function upgradeSmall(c) {
    if (!MIN_WIDTH || !c || !c.cands.length) return;
    const small = c.cands.filter((x) => x.size && x.size.w < MIN_WIDTH && x.src && !/^(blob|data):/.test(x.src)).sort((a, b) => b.buf.length - a.buf.length).slice(0, 2);
    for (const x of small) {
      for (const u of upsizeUrls(x.src)) {
        const buf = await fetchImg(u);
        if (!buf || buf.length < x.buf.length * 1.3) continue;
        const ext = imgType(buf);
        const size = imageSize(buf);
        if (!ext || !size || !x.size || size.w <= x.size.w) continue;
        c.cands.push({ buf, ext, size, url: safeUrl(u), via: "upsized", src: u, norm: x.norm });
        console.log("Bigger copy of a small picture fetched: " + x.size.w + "x" + x.size.h + " -> " + size.w + "x" + size.h);
        break;
      }
    }
  }

  let blocked = false;
  let blockRetriesUsed = 0;
  let submitFails = 0;

  // One prompt: type + send, then wait for its image. Returns done | rejected | failed | timeout | blocked.
  async function attemptPrompt(i) {
    const st = state[i];
    st.attempts += 1;
    cur = { idx: i, cands: [], first: 0, norms: new Set(), fulls: new Set() };
    const pre = await bodyText();
    let blockBefore = countBlock(pre); // notices already on the page (an earlier failed tile) do not count as a new block
    const failBefore = (pre.match(FAIL_RE) || []).length;
    const domBefore = new Set((await domImages()).map((x) => normUrl(x.src)));
    const t0 = Date.now();
    console.log("Prompt " + (i + 1) + "/" + prompts.length + (SCENE_IDS.length ? " (scene " + pad(SCENE_IDS[i], 3) + ")" : "") + ": typing" + (st.attempts > 1 ? " (attempt " + st.attempts + ")" : ""));
    try {
      await sendPrompt(prompts[i], i === 0 && st.attempts === 1);
      submitFails = 0;
    } catch (e) {
      if (e && e.fatal) throw e;
      submitFails += 1;
      console.log("::warning::Prompt " + (i + 1) + " could not be sent: " + String(e && e.message).slice(0, 160));
      st.state = "GENERATION_FAILED"; st.ui_status = "send failed";
      cur = null;
      if (submitFails >= 3) throw new Error("SUBMIT FAILED 3 times in a row - stopping. See debug/ for the page state.");
      return "failed";
    }
    st.state = "GENERATION_IN_PROGRESS";
    const until = Math.min(t0 + PROMPT_WAIT_MS, SCRIPT_START + BUDGET_MS);
    let res = "timeout";
    let lastText = 0;
    let lastDom = 0;
    while (Date.now() < until) {
      const c = cur;
      if (c.cands.length && Date.now() - c.first > SETTLE_MS) { res = "done"; break; }
      if (Date.now() - lastText > 3000) {
        lastText = Date.now();
        const t = await bodyText();
        const nb = countBlock(t);
        if (nb < blockBefore) blockBefore = nb; // an old failed tile was removed from the page
        if (nb > blockBefore) { res = "blocked"; break; }
        if (!c.cands.length && (t.match(FAIL_RE) || []).length > failBefore) { res = "failed"; break; }
      }
      // nothing through the network for 25 s: look at the gallery itself every 8 s (the image may be a blob / data image)
      if (!c.cands.length && Date.now() - t0 > 25000 && Date.now() - lastDom > 8000) {
        lastDom = Date.now();
        if (await readNewDomImages(c, domBefore)) { c.first = Date.now() - SETTLE_MS; console.log("Prompt " + (i + 1) + ": the image was found on the page (no network response)"); }
      }
      await flow.waitForTimeout(1500);
    }
    if (res === "blocked") {
      st.ui_status = "blocked";
      console.log("::warning::Flow shows 'We noticed some unusual activity' at prompt " + (i + 1));
      await flow.screenshot({ path: path.join(DEBUG_DIR, "blocked.png") }).catch(() => {});
      return "blocked"; // cur stays set: an image that still arrives late is taken by the backoff
    }
    // nothing through the network: read the gallery
    if (cur && !cur.cands.length && res !== "failed") {
      if (await readNewDomImages(cur, domBefore)) { res = "done"; console.log("Prompt " + (i + 1) + ": the image was read from the page (" + cur.cands.length + " candidate(s))"); }
    }
    const c = cur;
    cur = null;
    if (c && c.cands.length) {
      try { await upgradeSmall(c); } catch (e) { console.log("::warning::bigger copy not fetched: " + String(e && e.message).slice(0, 100)); }
      const r = finalizePrompt(i, c);
      st.state = "GENERATION_COMPLETED";
      st.ui_status = r;
      console.log("Prompt " + (i + 1) + ": " + r + " (" + c.cands.length + " candidate image(s), " + Math.round((Date.now() - t0) / 1000) + " s)");
      return r === "saved" ? "done" : "rejected";
    }
    st.state = res === "failed" ? "GENERATION_FAILED" : "GENERATION_IN_PROGRESS";
    st.ui_status = res;
    console.log("Prompt " + (i + 1) + ": " + res);
    return res;
  }

  // Waits ms like a person: with FLOW_PAUSE_BROWSE=on and at least 40 s, in a temporary browsing tab (the Flow tab comes back afterwards).
  async function humanWait(ms) {
    if (ms <= 0) return;
    if (pauseBrowse && typeof pauseBrowse.waitBrowsing === "function" && ms >= BROWSE_MIN_S * 1000) { await pauseBrowse.waitBrowsing(context, flow, ms); return; }
    await flow.waitForTimeout(ms);
  }

  // Removes the failed tile(s) Flow left behind (the delete_forever icon of a failed generation), so the next try starts from a clean page.
  async function dismissFailedTiles() {
    for (let k = 0; k < 5; k++) {
      try {
        const t = await bodyText();
        if (!BLOCK_RE.test(t) && !(t.match(FAIL_RE) || []).length) return;
        const b = flow.locator('button:has-text("delete_forever")').first();
        if (!(await b.count())) return;
        await b.click({ timeout: 4000 });
        await flow.waitForTimeout(Math.round(rand(900, 1800)));
      } catch (e) { return; }
    }
  }

  // Flow blocked the session: back off on the SAME Flow page (no reload), clear the failed tile, re-check the settings and send the same prompt again.
  async function recoverFromBlock(i) {
    while (blockRetriesUsed < BLOCK_RETRIES) {
      const n = ++blockRetriesUsed;
      const waitMs = blockWaitSec(n) * 1000;
      if (waitMs + 150000 > timeLeft()) { console.log("::warning::Block retry " + n + " skipped: not enough time left"); break; }
      console.log("::warning::Flow block retry " + n + " of " + BLOCK_RETRIES + ": waiting " + Math.round(waitMs / 1000) + " s on the same Flow page, then trying again (no reload)");
      await humanWait(waitMs);
      const late = cur;
      if (late && late.cands.length && finalizePrompt(i, late) === "saved") {
        state[i].state = "GENERATION_COMPLETED"; state[i].ui_status = "saved (late)";
        cur = null;
        console.log("Prompt " + (i + 1) + ": the image arrived while waiting");
        return "done";
      }
      try {
        await flow.bringToFront().catch(() => {});
        await dismissFailedTiles();
        await applySceneSettings();
        const r = await attemptPrompt(i);
        if (r !== "blocked") return r;
      } catch (e) {
        if (e && (e.fatal || /SETTINGS MISMATCH|AUTH FAILED/.test(String(e.message)))) throw e;
        console.log("::warning::Block retry " + n + " failed to run:", String(e && e.message).slice(0, 160));
      }
    }
    return "blocked";
  }

  // Loads every picture of the Library page (the grid loads its pictures lazily while it is scrolled), then goes back to the top. What is on the
  // page BEFORE the first prompt is old (an earlier run of this package): it must never be taken for the picture of a new prompt.
  async function preloadPage() {
    try {
      let last = -1;
      for (let k = 0; k < 14; k++) {
        const n = (await domImages()).length;
        if (n === last && k > 1) break;
        last = n;
        await flow.mouse.move(700 + rand(-40, 40), 520 + rand(-30, 30)).catch(() => {});
        await flow.mouse.wheel(0, 900).catch(() => {});
        await flow.waitForTimeout(700);
      }
      for (let k = 0; k < 14; k++) { await flow.mouse.wheel(0, -1500).catch(() => {}); await flow.waitForTimeout(200); }
      await flow.waitForTimeout(800);
    } catch (e) {}
  }
  await preloadPage();

  // The seed set of known image urls: what the page shows now is never a "new image" later.
  try { (await domImages()).forEach((x) => SEEN_URLS.add(normUrl(x.src))); } catch (e) {}

  // ---- IMAGE LEDGER (2026-12-19): identity + history of every prompt and every image; see image_ledger.js ----
  // Nothing above is changed: the functions are wrapped from here, so every attempt, block, picture and saved file is written to
  // long_debug/image_ledger.jsonl / .md, and a picture that Flow made but that was not saved is looked for again (page + larger copy) and reported.
  const ledger = require("./image_ledger");
  const SCN = (i) => (SCENE_IDS.length === prompts.length && SCENE_IDS[i] ? SCENE_IDS[i] : (ledger.tagOf(prompts[i]) || i + 1)); // scene number of prompt i
  prompts.forEach((p, i) => ledger.prompt(SCN(i), i + 1, p));
  const GRID = [];                 // per prompt index: pictures that appeared on the Flow page while it was the active prompt
  const GRID_KNOWN = new Set();    // every picture address seen on the page so far (the ones there at the start are not new)
  let lastIdx = -1;
  let gridBusy = false;
  let reconciled = false;
  try { (await domImages()).forEach((x) => GRID_KNOWN.add(normUrl(x.src))); } catch (e) {}

  // why a captured picture cannot be used (empty = usable); worked out BEFORE the picture is saved (a saved picture would be its own duplicate)
  const rejectReason = (x, i) => {
    if (tierOf(x, i) > 0) return "";
    const why = [];
    if (HASHES.has(sha(x.buf))) why.push("same picture was already saved");
    const f = ANY_SHAPE ? foreign(x, i) : "";
    if (f) why.push(f);
    if (!ANY_SHAPE || f === "") {
      if (!shapeOk(x)) why.push("shape " + (x.size ? x.size.w + "x" + x.size.h : "unknown") + " is not " + ASP.label + (ANY_SHAPE && !LIB_SCOPED ? " (the package Library is not confirmed open)" : ""));
      if (!wideOk(x) && !ANY_SHAPE) why.push("too small " + x.size.w + " < " + MIN_WIDTH + " px wide");
    }
    if (ANY_SHAPE && x.size && (x.size.w < SHAPE_MIN_SIDE || x.size.h < SHAPE_MIN_SIDE)) why.push("tiny " + x.size.w + "x" + x.size.h);
    return why.join("; ") || "not usable";
  };

  // every picture that shows up on the Flow page is recorded with the prompt that was active, its position in the page and the hash of its bytes
  async function trackGrid() {
    if (reconciled) return;
    const idx = cur ? cur.idx : lastIdx;
    if (idx < 0 || gridBusy) return;
    gridBusy = true;
    try {
      const list = await flow.evaluate(() => [...document.querySelectorAll("img")].map((im, k) => ({ src: im.currentSrc || im.src || "", w: im.naturalWidth || 0, h: im.naturalHeight || 0, k })).filter((x) => x.src && x.w >= 300)).catch(() => []);
      for (const x of list) {
        const key = normUrl(x.src);
        if (GRID_KNOWN.has(key)) continue;
        GRID_KNOWN.add(key);
        (GRID[idx] = GRID[idx] || []).push({ src: x.src, w: x.w, h: x.h });
        if (!OWNER.has(key)) OWNER.set(key, idx);
        let h8 = "", nb = 0;
        try { const b = await fetchImg(x.src); if (b && b.length > 1000) { h8 = sha8(b); nb = b.length; if (!SHA_OWNER.has(h8)) SHA_OWNER.set(h8, idx); } } catch (e) {}
        ledger.grid(SCN(idx), { prompt_no: idx + 1, attempt: state[idx].attempts, grid_index: x.k, w: x.w, h: x.h, url: safeUrl(x.src), src: keepSrc(x.src), sha8: h8, bytes: nb });
      }
    } catch (e) {} finally { gridBusy = false; }
  }
  const gridTimer = setInterval(() => { if (reconciled) { clearInterval(gridTimer); return; } trackGrid(); }, 3000);
  if (gridTimer.unref) gridTimer.unref();

  // bigger copies of a thumbnail address (Google image links end in =w382-h512 or =s512; other links may carry w= / size=)
  function upsizeUrls(src) {
    const out = [];
    const u = String(src || "");
    if (!u || /^(blob|data):/.test(u)) return out;
    const m = /=(?:[whs]\d+[^=\/?#]*)$/.exec(u);
    if (m) { out.push(u.slice(0, m.index) + "=s0"); out.push(u.slice(0, m.index) + "=w2048"); out.push(u.slice(0, m.index) + "=s2048"); }
    if (/[?&](w|width|size|s)=\d+/i.test(u)) out.push(u.replace(/([?&])(w|width|size|s)=\d+/ig, "$1$2=2048"));
    return [...new Set(out)];
  }

  // Flow made a picture for prompt i (it is on the page) but nothing was saved: fetch what is on the page, try larger copies, save the best usable one.
  async function recoverPrompt(i) {
    if (files[i]) return true;
    const grid = (GRID[i] || []).slice().sort((a, b) => b.w - a.w);
    if (!grid.length) return false;
    const c = { idx: i, cands: [], first: Date.now(), norms: new Set(), fulls: new Set() };
    for (const g of grid.slice(0, 4)) {
      for (const u of [g.src].concat(upsizeUrls(g.src))) {
        const buf = await fetchImg(u);
        if (!buf || buf.length < 30000) { if (u !== g.src) ledger.recovery(SCN(i), { prompt_no: i + 1, ok: false, how: "larger copy", url: safeUrl(u), why: "nothing usable came back" }); continue; }
        const ext = imgType(buf);
        if (!ext) continue;
        const size = imageSize(buf);
        c.cands.push({ buf, ext, size, url: safeUrl(u), via: u === g.src ? "page-recover" : "page-larger", src: u, norm: normUrl(g.src) });
        if (u !== g.src) ledger.recovery(SCN(i), { prompt_no: i + 1, ok: !!(size && size.w > g.w), how: "larger copy", url: safeUrl(u), from: g.w + "x" + g.h, to: size ? size.w + "x" + size.h : "unknown" });
      }
    }
    if (!c.cands.length) return false;
    const r = finalizePrompt(i, c);
    ledger.recovery(SCN(i), { prompt_no: i + 1, ok: r === "saved", how: "saved from the page", result: r, tried: c.cands.length });
    if (r === "saved") console.log("Image ledger: scene " + pad(SCN(i), 3) + " - a picture that was on the Flow page was recovered and saved (" + files[i] + ")");
    return r === "saved";
  }

  // finalizePrompt: same behaviour, plus one ledger record per captured picture (id, size, verdict + reason, file) and a checked "saved" record
  const __finalizeOrig = finalizePrompt;
  finalizePrompt = function (i, c) {
    const attemptNo = state[i] ? state[i].attempts : 0;
    const pre = (c && c.cands ? c.cands : []).map((x, k) => ({ x, k, id: ledger.imageId(SCN(i), attemptNo, k + 1, x.buf), reason: rejectReason(x, i), tier: tierOf(x, i), rej: "rejected/scene_" + pad(i + 1, 2) + "_" + (k + 1) + x.ext }));
    const res = __finalizeOrig(i, c);
    try {
      let chosen = null;
      if (res === "saved" && files[i]) {
        const sb = fs.readFileSync(path.join(FINAL_DIR, files[i]));
        const ss = ledger.sha8(sb);
        chosen = pre.find((p) => ledger.sha8(p.x.buf) === ss) || null;
        const sceneNo = SCENE_IDS.length === prompts.length ? SCENE_IDS[i] : 0;
        let cacheFile = "";
        if (sceneNo) { try { cacheFile = fs.readdirSync(CACHE).find((f) => f.indexOf("scene_" + pad(sceneNo, 3) + ".") === 0) || ""; } catch (e) {} }
        const id = chosen ? chosen.id : ledger.imageId(SCN(i), attemptNo, 0, sb);
        ledger.saved(SCN(i), { id, prompt_no: i + 1, attempt: attemptNo, file: "final/" + files[i], cache: cacheFile ? path.basename(CACHE) + "/" + cacheFile : "", bytes: sb.length, w: chosen && chosen.x.size ? chosen.x.size.w : null, h: chosen && chosen.x.size ? chosen.x.size.h : null, sha8: ss, tier: chosen ? chosen.tier : null, verified: sb.length > 0 && (!sceneNo || !!cacheFile) });
        const row = kept[kept.length - 1];
        if (row && row.file === "final/" + files[i]) row.id = id;
        if (sceneNo && !cacheFile) console.log("::warning::Image ledger: scene " + pad(sceneNo, 3) + " is in downloads/final but NOT in " + path.basename(CACHE) + " - the video step may not find it");
      }
      pre.forEach((p) => {
        const isChosen = chosen && p.id === chosen.id;
        ledger.candidate(SCN(i), { id: p.id, prompt_no: i + 1, attempt: attemptNo, via: p.x.via, bytes: p.x.buf.length, w: p.x.size ? p.x.size.w : null, h: p.x.size ? p.x.size.h : null, tier: p.tier,
          verdict: isChosen ? "chosen" : (res === "saved" && !p.reason ? "not chosen (a better picture of the same prompt was taken)" : "rejected"), reason: p.reason,
          note: isChosen && p.tier < 3 ? (p.tier === 2 ? "small picture kept: no bigger copy could be fetched" : "picture of another shape kept as it is") : "",
          file: isChosen ? "final/" + files[i] : (res === "rejected" ? p.rej : "") });
      });
    } catch (e) { console.log("::warning::image ledger (finalize): " + String(e && e.message).slice(0, 120)); }
    return res;
  };

  // attemptPrompt: same behaviour, plus attempt + result records; a prompt that gave no usable picture is checked against what is on the page
  const __attemptOrig = attemptPrompt;
  attemptPrompt = async function (i) {
    lastIdx = i;
    const n = state[i].attempts + 1;
    ledger.attempt(SCN(i), i + 1, n);
    const t0 = Date.now();
    let r = null;
    try { r = await __attemptOrig(i); }
    catch (e) { ledger.result(SCN(i), i + 1, n, "error", { error: String(e && e.message).slice(0, 200) }); throw e; }
    ledger.result(SCN(i), i + 1, n, r, { secs: Math.round((Date.now() - t0) / 1000), ui_status: state[i].ui_status });
    if ((r === "rejected" || r === "timeout" || r === "failed") && !files[i]) {
      try {
        await trackGrid();
        if (await recoverPrompt(i)) { state[i].ui_status = "recovered"; ledger.result(SCN(i), i + 1, n, "recovered", {}); return "done"; }
      } catch (e) { console.log("::warning::image ledger (recover): " + String(e && e.message).slice(0, 120)); }
    }
    return r;
  };

  // recoverFromBlock: same behaviour, plus a record of the block, the retries used and how it ended
  const __blockOrig = recoverFromBlock;
  recoverFromBlock = async function (i) {
    ledger.event(SCN(i), "block_recovery_start", { prompt_no: i + 1, retries_used_before: blockRetriesUsed });
    const r = await __blockOrig(i);
    ledger.event(SCN(i), "block_recovery_end", { prompt_no: i + 1, result: r, retries_used: blockRetriesUsed });
    return r;
  };

  // End of the batch (before the browser closes): one more look for pictures that were made but not saved, then the ledger verdict per scene.
  // Also called when the batch crashes (see main().catch below), because the shared Camoufox host replaces process.exit and the on-exit hook never runs there.
  const planNow = () => prompts.map((p, i) => ({ scene: SCN(i), prompt_no: i + 1, file: files[i] || null, cached: !!(SCENE_IDS.length === prompts.length && haveScene(SCENE_IDS[i])) }));
  async function finalSweep(opt) {
    if (reconciled) return;
    reconciled = true;
    clearInterval(gridTimer); // the shared host keeps this process alive for the next batch: this batch's timer must not run on
    try {
      lastIdx = Math.max(lastIdx, 0);
      reconciled = false; // let the last look at the page run
      await trackGrid();
      reconciled = true;
      for (let i = 0; i < prompts.length; i++) {
        if (files[i] || (SCENE_IDS.length === prompts.length && haveScene(SCENE_IDS[i]))) continue;
        try { await recoverPrompt(i); } catch (e) {}
      }
      ledger.reconcile(planNow(), opt && opt.early ? { early: true } : undefined);
      ledger.pushHistory(true);
    } catch (e) { console.log("::warning::image ledger (final sweep): " + String(e && e.message).slice(0, 120)); }
  }
  __failSweep = () => finalSweep({ early: true });
  const __ctxClose = context.close.bind(context);
  context.close = async (...a) => { await finalSweep(); return __ctxClose(...a); };
  // the batch stopped early in a plain Node process (an error was thrown): the ledger still says what happened to every scene
  process.once("exit", () => { clearInterval(gridTimer); if (!reconciled) { reconciled = true; try { ledger.reconcile(planNow(), { early: true }); ledger.pushHistory(true); } catch (e) {} } });

  // ---- CROSS-RUN LINK (2026-12-19) ----
  // A run that was cancelled and is started again with the SAME package finds its Library again (library_guard.js). The pictures the earlier run
  // made in it but never saved (the prompt was cut off by the cancel, or it timed out / failed / was rejected) are found again and saved BEFORE any
  // prompt is sent, so nothing is generated twice. Only used when the prompt text is unchanged (same prompt id). Two ways to find a picture:
  //   1. by HASH: every page picture of the earlier run was hashed (sha8 in the ledger); the reopened Library page is read now and its pictures are
  //      hashed the same way - no stored address is needed (works even when Flow's addresses are signed or expire);
  //   2. by the stored address (without signature / token), as before.
  // When a picture cannot be found any more, the prompt is simply sent again as usual.
  ledger.restoreHistory();
  const PRIOR = ledger.prior();
  let POOL = null;
  async function pagePool() {
    if (POOL) return POOL;
    POOL = new Map();
    try {
      for (const x of (await domImages()).slice(0, 60)) {
        const buf = await fetchImg(x.src);
        if (!buf || buf.length < 30000) continue;
        const h = sha8(buf);
        if (!POOL.has(h)) POOL.set(h, { buf, src: x.src, w: x.w, h: x.h });
      }
    } catch (e) {}
    return POOL;
  }
  async function recoverFromEarlierRun(i) {
    const p = PRIOR.get(SCN(i));
    if (!p || files[i]) return false;
    const myId = ledger.sha8(Buffer.from(String(prompts[i] || "")));
    if (p.prompt_id !== myId) {
      ledger.recovery(SCN(i), { prompt_no: i + 1, ok: false, how: "earlier run", from_run: p.run, why: "the prompt text changed since (id " + p.prompt_id + " -> " + myId + ")" });
      console.log("Image ledger: scene " + pad(SCN(i), 3) + " - the earlier run's pictures are not used, the prompt text changed");
      return false;
    }
    const c = { idx: i, cands: [], first: Date.now(), norms: new Set(), fulls: new Set() };
    const pool = await pagePool();
    for (const g of p.pics.slice().sort((a, b) => b.w - a.w).slice(0, 4)) {
      const hit = g.sha8 ? pool.get(g.sha8) : null;
      const tryUrls = [];
      if (hit) {
        const ext = imgType(hit.buf);
        if (ext) c.cands.push({ buf: hit.buf, ext, size: imageSize(hit.buf), url: safeUrl(hit.src), via: "earlier-run-page", src: hit.src, norm: normUrl(hit.src) });
        for (const u of upsizeUrls(hit.src)) tryUrls.push(u);
      } else if (g.src) {
        for (const u of [g.src].concat(upsizeUrls(g.src))) tryUrls.push(u);
      }
      for (const u of tryUrls) {
        const buf = await fetchImg(u);
        if (!buf || buf.length < 30000) continue;
        const ext = imgType(buf);
        if (!ext) continue;
        c.cands.push({ buf, ext, size: imageSize(buf), url: safeUrl(u), via: "earlier-run", src: u, norm: normUrl(g.src || (hit && hit.src) || u) });
      }
    }
    if (!c.cands.length) {
      ledger.recovery(SCN(i), { prompt_no: i + 1, ok: false, how: "earlier run", from_run: p.run, from_attempt: p.attempt, earlier_result: p.result, why: "the pictures of the earlier run could not be found again (by hash on the page, or by address)" });
      console.log("Image ledger: scene " + pad(SCN(i), 3) + " - the earlier run's pictures could not be found again, the prompt will be sent");
      return false;
    }
    try { await upgradeSmall(c); } catch (e) {}
    const r = finalizePrompt(i, c);
    ledger.recovery(SCN(i), { prompt_no: i + 1, ok: r === "saved", how: "saved from an earlier run's picture", result: r, tried: c.cands.length, from_run: p.run, from_attempt: p.attempt, earlier_result: p.result });
    if (r === "saved") { state[i].state = "GENERATION_COMPLETED"; state[i].ui_status = "recovered (earlier run)"; }
    return r === "saved";
  }
  if (PRIOR.size) {
    console.log("Image ledger: " + PRIOR.size + " scene(s) of this package have pictures from an earlier run that were never saved - looking for them again before any prompt is sent");
    for (let i = 0; i < prompts.length; i++) {
      if (files[i] || (SCENE_IDS.length === prompts.length && haveScene(SCENE_IDS[i])) || !PRIOR.has(SCN(i))) continue;
      try {
        if (await recoverFromEarlierRun(i)) console.log("Image ledger: scene " + pad(SCN(i), 3) + " - recovered from the earlier run, no new image is paid for (" + files[i] + ")");
      } catch (e) { console.log("::warning::image ledger (earlier run): " + String(e && e.message).slice(0, 120)); }
    }
  }

  // ---- main loop: one prompt at a time ----
  for (let i = 0; i < prompts.length && !blocked; i++) {
    if (timeLeft() < 4 * 60000) { console.log("::warning::Time budget used up - the remaining scenes are left for the next batch / round"); break; }
    if (files[i]) { console.log("Prompt " + (i + 1) + ": already recovered from an earlier run - skipped"); continue; }
    if (SCENE_IDS.length && haveScene(SCENE_IDS[i])) { console.log("Prompt " + (i + 1) + ": scene " + pad(SCENE_IDS[i], 3) + " already exists - skipped"); continue; }
    let r = await attemptPrompt(i);
    if (r === "blocked") r = await recoverFromBlock(i);
    if (r === "blocked") { blocked = true; break; }
    if ((r === "failed" || r === "timeout" || r === "rejected") && state[i].attempts < 2 && timeLeft() > 8 * 60000) {
      console.log("Prompt " + (i + 1) + " gave no usable image (" + r + ") - one more try after a short wait");
      await humanWait(Math.round(rand(DELAY_MIN, DELAY_MAX) * 1000));
      r = await attemptPrompt(i);
      if (r === "blocked") r = await recoverFromBlock(i);
      if (r === "blocked") { blocked = true; break; }
    }
    ledger.pushHistory(); // backup of the history to Google Drive after every prompt (best effort, when RCLONE_CONF is set)
    if (i < prompts.length - 1) {
      const d = Math.round(rand(DELAY_MIN, DELAY_MAX) * 1000);
      console.log("Waiting " + Math.round(d / 1000) + " s before the next prompt" + (d >= BROWSE_MIN_S * 1000 && process.env.FLOW_PAUSE_BROWSE === "on" ? " (browsing 1-2 sites meanwhile)" : ""));
      await humanWait(d);
    }
  }

  if (blocked) {
    try { fs.writeFileSync(path.join(DEBUG_DIR, "blocked-final.flag"), "Flow still blocked after the retries (" + new Date().toISOString() + ")" + NL); } catch (e) {}
  }
  await snapshot("04b-flow-end");
  try { await context.close(); } catch (e) {} // attached browser: closes only the tabs of this run, the Flow tab stays (flow_tab_keep.js)

  // ---- result ----
  try { fs.writeFileSync(path.join(DEBUG_DIR, "direct-images.json"), JSON.stringify(CAND_LOG, null, 2)); } catch (e) {}
  EVID.results = prompts.map((p, i) => ({ index: i + 1, prompt: p.slice(0, 80), state: state[i].state, ui_status: state[i].ui_status, attempts: state[i].attempts }));
  const missing = prompts.map((p, i) => i + 1).filter((n) => !files[n - 1] && !(SCENE_IDS.length && haveScene(SCENE_IDS[n - 1])));
  const scenes = prompts.map((p, i) => ({ scene: SCENE_IDS.length ? SCENE_IDS[i] : i + 1, file: files[i] ? "final/" + files[i] : null }));
  try { fs.writeFileSync(path.join(DEBUG_DIR, "flow-network.json"), JSON.stringify(EVID, null, 2)); } catch (e) {}
  fs.writeFileSync(path.join(FINAL_DIR, "manifest.json"), JSON.stringify({ generated_at: new Date().toISOString(), mode: "direct", blocked, prompts: EVID.results, scenes, missing_scenes: missing, images: kept, note: "Direct mode (no ZAPI extension): scene_NN.* = the image Flow made for prompt NN of this batch." }, null, 2));
  console.log("PROMPT_RESULTS", JSON.stringify(EVID.results.map((r) => r.index + ":" + r.state)));
  console.log("RESULT prompts=" + prompts.length + " saved=" + kept.length + " rejected=" + rejectedCount + " missing=" + missing.length + " mode=direct" + (blocked ? " blocked=true" : ""));
  if (blocked) console.log("::warning::Flow was blocked ('unusual activity'). Kept " + kept.length + " image(s) of this batch.");
  process.exit(0);
}

main().catch(async (e) => {
  console.error(e.message || e);
  try { EVID.error = redact(e && e.message); fs.writeFileSync(path.join(DEBUG_DIR, "flow-network.json"), JSON.stringify(EVID, null, 2)); fs.writeFileSync(path.join(DEBUG_DIR, "direct-images.json"), JSON.stringify(CAND_LOG, null, 2)); } catch (_) {}
  // the ledger verdict of a crashed batch (in the shared Camoufox host the on-exit hook never runs); never longer than 60 s
  try { if (__failSweep) await Promise.race([__failSweep(), new Promise((r) => setTimeout(r, 60000))]); } catch (_) {}
  process.exit(1);
});
