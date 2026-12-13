#!/usr/bin/env node
// Hindi Shorts on the HOME LAPTOP: Flow in SMALL BATCHES (a short has 10 to 30 pictures; the landscape runs have hundreds).
//   node run_shorts_laptop.js            makes the pictures of prompts/shorts_flow.json batch by batch
//   node run_shorts_laptop.js finalize   puts every kept picture back into downloads/final (the workflow runs it after pass 1, always)
// Each batch is one run of run_flow_patched.js on its own prompts file. One signed-in Chrome and one Flow tab stay open for the whole run
// (flow_tab_keep.js), the warm-up is done only in the first batch, and every finished batch is uploaded to Google Drive at once, so the
// pictures survive even when the laptop goes away later.
// BLOCK RETRIES ("unusual activity"): left exactly as before (run_flow.js defaults: 5 retries with 5-10 minute waits per batch), because Flow often
// lets one or two pictures through after each retry. A batch that made at least one picture never stops the run; the next batch goes on.
// Only a batch that is still blocked with ZERO pictures after all its retries stops the batches (pass 2 and the other providers take over).
// RUNNER WATCH: every 10 s the runner process and the internet (GitHub and Flow) are checked. With no internet the run waits
// SHORTS_NET_WAIT_MIN minutes for it to come back; when it does not, or when the runner process is gone, Flow is stopped (never left
// running in silence), flow_aborted.flag is written, the step outputs flow_aborted=true, and the make job makes the rest with the other providers.
// BROWSING DURING PAUSES AND WAITS (2026-12-13, pause_browse.js): the pause between batches and the waits before the block retries are not spent
// with the Flow page sitting idle. A temporary tab in the signed-in Chrome visits a few random image / art / design sites (mouse, scrolls, a click
// or two), then the Flow tab comes back to the front. The Flow tab is never closed or navigated away. Every wait lasts its full time.
// FLOW_PAUSE_BROWSE=off switches it off.
// Settings (all optional): SHORTS_CHUNK 5, SHORTS_PAUSE_MIN 1.5, SHORTS_PAUSE_MAX 3 (minutes between batches), SHORTS_NET_WAIT_MIN 5,
// SHORTS_BUDGET_MIN 110 (whole step), SHORTS_BATCH_LIMIT_MIN 45 (one batch, room for the block retries; the first gets +10 for the warm-up),
// SHORTS_BLOCK_RETRIES and SHORTS_BLOCK_WAITS (only when set; otherwise the run_flow.js defaults stay), SHORTS_DRIVE_SUB (Drive folder name).
"use strict";
const fs = require("fs");
const path = require("path");
const cp = require("child_process");

const ROOT = __dirname;
const num = (v, d) => { const x = parseFloat(v); return Number.isFinite(x) ? x : d; };
const pad = (n) => String(n).padStart(2, "0");
const rmrf = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SCENE = /^scene_(\d+)\.(png|jpe?g|webp)$/i;
const MIN_BYTES = 3000;

const PROMPTS = path.join(ROOT, process.env.PROMPTS_FILE || "prompts/shorts_flow.json");
const CHUNK_FILE = "prompts/shorts_flow_chunk.json";
const DL = path.join(ROOT, "downloads");
const FINAL = path.join(DL, "final");
const KEEP_ROOT = path.join(ROOT, "shorts_keep");
const KEEP = path.join(KEEP_ROOT, "final");
const DEBUG = path.join(ROOT, "debug");
const CHUNK_DEBUG = path.join(ROOT, "chunk_debug");
const FLAG = path.join(ROOT, "flow_aborted.flag");

const CHUNK = Math.max(1, Math.min(10, Math.round(num(process.env.SHORTS_CHUNK, 5))));
const PAUSE_MIN = Math.min(5, Math.max(0, num(process.env.SHORTS_PAUSE_MIN, 1.5)));
const PAUSE_MAX = Math.min(5, Math.max(PAUSE_MIN, num(process.env.SHORTS_PAUSE_MAX, 3)));
const NET_WAIT_MIN = Math.max(1, num(process.env.SHORTS_NET_WAIT_MIN, 5));
const BUDGET_MS = Math.max(10, num(process.env.SHORTS_BUDGET_MIN, 110)) * 60000;
const BATCH_LIMIT_MIN = Math.max(8, num(process.env.SHORTS_BATCH_LIMIT_MIN, 45));
const FIRST_LIMIT_MIN = BATCH_LIMIT_MIN + 10;

// Random-site browsing in the waits: on unless FLOW_PAUSE_BROWSE=off (the batch processes started below inherit this).
if (process.env.FLOW_PAUSE_BROWSE !== "off") process.env.FLOW_PAUSE_BROWSE = "on";

function setOutput(k, v) {
  if (process.env.GITHUB_OUTPUT) { try { fs.appendFileSync(process.env.GITHUB_OUTPUT, k + "=" + v + "\n"); } catch (e) {} }
}

async function online() {
  for (const u of ["https://api.github.com/", "https://flow.google.com/"]) {
    try { await fetch(u, { method: "HEAD", signal: AbortSignal.timeout(8000) }); } catch (e) { return false; }
  }
  return true;
}

function parentAlive() {
  const pp = process.ppid;
  if (!pp) return true;
  try { process.kill(pp, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

async function waitOnline(limitMin) {
  const t0 = Date.now();
  let last = 0;
  while (!(await online())) {
    const mins = (Date.now() - t0) / 60000;
    if (mins >= limitMin) return false;
    if (Date.now() - last > 60000) {
      last = Date.now();
      console.log("::warning::No internet, retrying (" + mins.toFixed(1) + " of " + limitMin + " min)");
    }
    if (!parentAlive()) return false;
    await sleep(10000);
  }
  return true;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === "win32") cp.spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGKILL");
  } catch (e) {}
}

function runBatch(env, limitMin) {
  return new Promise((resolve) => {
    const child = cp.spawn(process.execPath, ["-r", "./use_profile_session.js", "-r", "./flow_tab_keep.js", "run_flow_patched.js"],
      { cwd: ROOT, stdio: "inherit", env });
    let abort = "", timedOut = false, done = false, busy = false, offlineSince = 0;
    const started = Date.now();
    const stop = (why) => {
      if (!abort) { abort = why; console.log("::error::" + why + ", stopping Flow. The other image providers make the rest."); }
      killTree(child);
    };
    const mon = setInterval(async () => {
      if (done || busy) return;
      busy = true;
      try {
        if (!parentAlive()) { stop("The runner process is gone"); return; }
        if (Date.now() - started > (limitMin + 6) * 60000 && !timedOut) {
          timedOut = true;
          console.log("::warning::This batch ran past its time limit, stopping it");
          killTree(child);
          return;
        }
        if (await online()) {
          if (offlineSince) { console.log("Internet is back after " + Math.round((Date.now() - offlineSince) / 1000) + " s"); offlineSince = 0; }
        } else if (!offlineSince) {
          offlineSince = Date.now();
          console.log("::warning::Internet lost, waiting up to " + NET_WAIT_MIN + " min for it to come back, then Flow is stopped");
        } else if (Date.now() - offlineSince > NET_WAIT_MIN * 60000) {
          stop("No internet for " + NET_WAIT_MIN + " min");
        }
      } finally { busy = false; }
    }, 10000);
    child.on("exit", (code) => { done = true; clearInterval(mon); resolve({ code, abort, timedOut }); });
    child.on("error", (e) => { done = true; clearInterval(mon); console.log("::error::could not start the Flow script: " + e.message); resolve({ code: 1, abort, timedOut }); });
  });
}

function wipe() {
  rmrf(DL);
  rmrf(DEBUG);
  const home = process.env.HOME || process.env.USERPROFILE || "";
  if (home) {
    const dd = path.resolve(home, "Downloads");
    if (dd.startsWith(path.join(ROOT, "home"))) rmrf(dd);   // only the folder inside this checkout, never the real Downloads
  }
}

function harvest(start, len) {
  let got = 0, names = [];
  try { names = fs.readdirSync(FINAL); } catch (e) { return 0; }
  fs.mkdirSync(KEEP, { recursive: true });
  for (const f of names) {
    const m = SCENE.exec(f);
    if (!m) continue;
    const local = parseInt(m[1], 10);
    if (local < 1 || local > len) continue;
    const src = path.join(FINAL, f);
    let size = 0;
    try { size = fs.statSync(src).size; } catch (e) {}
    if (size < MIN_BYTES) continue;
    const pos = start + local;
    for (const old of fs.readdirSync(KEEP)) {
      const mo = SCENE.exec(old);
      if (mo && parseInt(mo[1], 10) === pos) fs.unlinkSync(path.join(KEEP, old));
    }
    fs.copyFileSync(src, path.join(KEEP, "scene_" + pad(pos) + "." + m[2].toLowerCase()));
    got++;
  }
  return got;
}

function finalize(report) {
  rmrf(FINAL);
  fs.mkdirSync(FINAL, { recursive: true });
  let n = 0;
  try {
    for (const f of fs.readdirSync(KEEP)) if (SCENE.test(f)) { fs.copyFileSync(path.join(KEEP, f), path.join(FINAL, f)); n++; }
  } catch (e) {}
  try { fs.writeFileSync(path.join(FINAL, "manifest.json"), JSON.stringify({ made: n, batches: report || [] }, null, 1)); } catch (e) {}
  try {
    if (fs.existsSync(CHUNK_DEBUG)) { fs.mkdirSync(DEBUG, { recursive: true }); fs.cpSync(CHUNK_DEBUG, path.join(DEBUG, "batches"), { recursive: true }); }
  } catch (e) {}
  console.log("Kept pictures put into downloads/final: " + n);
  return n;
}

function quickUpload(sub) {
  const env = Object.assign({}, process.env, { UPLOAD_QUICK: "1", UPLOAD_SRC: KEEP });
  const r = cp.spawnSync(process.execPath, ["drive_upload.js", sub], { cwd: ROOT, stdio: "inherit", env });
  if (r.status !== 0) console.log("::warning::the batch upload to Drive did not finish (the final upload tries again)");
}

// The pause between two batches. While it runs, pause_browse.js (own process) opens a temporary tab in the signed-in Chrome, visits a few random
// sites and brings the Flow tab back to the front shortly before the pause ends. The pause itself always lasts the full time and is watched
// the same way as before (runner process gone = stop).
async function pauseWatch(seconds) {
  let child = null;
  if (process.env.FLOW_PAUSE_BROWSE !== "off" && seconds >= 40) {
    try {
      child = cp.spawn(process.execPath, ["pause_browse.js", String(seconds)], { cwd: ROOT, stdio: "inherit", env: process.env });
      child.on("error", (e) => console.log("::warning::pause browsing could not start: " + String(e && e.message).slice(0, 120)));
    } catch (e) { child = null; }
  }
  for (let s = 0; s < seconds; s += 10) {
    if (!parentAlive()) { killTree(child); return "The runner process is gone"; }
    await sleep(Math.min(10, seconds - s) * 1000);
  }
  if (child) {
    for (let i = 0; i < 20 && child.pid && child.exitCode === null; i++) await sleep(500); // let it put the Flow tab back
    killTree(child);
  }
  return "";
}

async function main() {
  if (process.argv[2] === "finalize") { finalize(); return; }
  let prompts;
  try { prompts = JSON.parse(fs.readFileSync(PROMPTS, "utf8")); } catch (e) { console.log("::error::cannot read " + PROMPTS + ": " + e.message); process.exit(1); }
  if (!Array.isArray(prompts) || !prompts.length) { console.log("::error::no prompts in " + PROMPTS); process.exit(1); }
  const sub = (process.env.SHORTS_DRIVE_SUB || "").trim();
  rmrf(KEEP_ROOT); rmrf(CHUNK_DEBUG); rmrf(FLAG);
  fs.mkdirSync(KEEP, { recursive: true });
  const started = Date.now();
  const total = Math.ceil(prompts.length / CHUNK);
  console.log("Flow shorts run: " + prompts.length + " pictures in " + total + " batches of " + CHUNK + ", pause " + PAUSE_MIN + "-" + PAUSE_MAX +
    " min, wait for internet " + NET_WAIT_MIN + " min, budget " + Math.round(BUDGET_MS / 60000) + " min, block retries as before, random-site browsing in the waits " +
    (process.env.FLOW_PAUSE_BROWSE === "off" ? "off" : "on"));
  const report = [];
  let abortReason = "", reuse = false;
  for (let ci = 0; ci < total; ci++) {
    const start = ci * CHUNK;
    const list = prompts.slice(start, start + CHUNK);
    const isLast = ci === total - 1;
    if (BUDGET_MS - (Date.now() - started) < 10 * 60000) { console.log("::warning::Time budget used up, the remaining scenes go to the other providers"); break; }
    if (!parentAlive()) { abortReason = "The runner process is gone"; break; }
    if (!(await waitOnline(NET_WAIT_MIN))) { abortReason = "No internet for " + NET_WAIT_MIN + " min (or the runner is gone) before batch " + (ci + 1); break; }
    wipe();
    fs.mkdirSync(path.join(ROOT, "prompts"), { recursive: true });
    fs.writeFileSync(path.join(ROOT, CHUNK_FILE), JSON.stringify(list, null, 1));
    const limit = ci === 0 ? FIRST_LIMIT_MIN : BATCH_LIMIT_MIN;
    const env = Object.assign({}, process.env, {
      PROMPTS_FILE: CHUNK_FILE,
      FLOW_STEP_LIMIT_MIN: String(limit),
      FLOW_COOLDOWN_IMAGES: ci === 0 ? (process.env.FLOW_COOLDOWN_IMAGES || "") : "0",
      FLOW_KEEP_FLOW_TAB: isLast ? "0" : "1",
      FLOW_REUSE_FLOW_TAB: reuse ? "1" : "0",
      FLOW_HISTORY: reuse ? "off" : (process.env.FLOW_HISTORY || ""),
    });
    // block retries stay at the run_flow.js defaults unless a repository variable sets them
    if (process.env.SHORTS_BLOCK_RETRIES) env.FLOW_BLOCK_RETRIES = process.env.SHORTS_BLOCK_RETRIES;
    if (process.env.SHORTS_BLOCK_WAITS) env.FLOW_BLOCK_WAITS = process.env.SHORTS_BLOCK_WAITS;
    console.log("== Batch " + (ci + 1) + "/" + total + ": scenes " + (start + 1) + "-" + (start + list.length) + (reuse ? " (same Flow tab)" : ""));
    const r = await runBatch(env, limit);
    const got = harvest(start, list.length);
    const blocked = fs.existsSync(path.join(DEBUG, "blocked-final.flag"));
    try { if (fs.existsSync(DEBUG)) fs.cpSync(DEBUG, path.join(CHUNK_DEBUG, "batch-" + pad(ci + 1)), { recursive: true }); } catch (e) {}
    report.push({ batch: ci + 1, first: start + 1, last: start + list.length, made: got, exit: r.code, blocked, timedOut: r.timedOut, aborted: r.abort });
    console.log("== Batch " + (ci + 1) + " done: " + got + " of " + list.length + " pictures kept" + (blocked ? ", Flow flagged unusual activity" : ""));
    if (got > 0 && sub) quickUpload(sub);
    if (r.abort) { abortReason = r.abort; break; }
    if (blocked && got === 0) { console.log("::warning::Flow is still blocked after all retries and made nothing, stopping the batches here"); break; }
    if (blocked) console.log("Flow flagged unusual activity but the retries made " + got + " picture(s): going on with the next batch");
    reuse = got > 0 && !blocked && !r.timedOut;
    if (!isLast && PAUSE_MAX > 0) {
      const secs = Math.round((PAUSE_MIN + Math.random() * (PAUSE_MAX - PAUSE_MIN)) * 60);
      if (BUDGET_MS - (Date.now() - started) < secs * 1000 + 12 * 60000) { console.log("::warning::Not enough time budget for another batch"); break; }
      console.log("Pause " + Math.round(secs / 6) / 10 + " min before the next batch");
      const why = await pauseWatch(secs);
      if (why) { abortReason = why; break; }
    }
  }
  const n = finalize(report);
  if (abortReason) {
    try { fs.writeFileSync(FLAG, abortReason + "\n"); } catch (e) {}
    setOutput("flow_aborted", "true");
    setOutput("flow_abort_reason", abortReason.replace(/[\r\n]+/g, " "));
    console.log("::error::Flow stopped: " + abortReason + ". " + n + " pictures were made; the other image providers make the rest.");
    process.exit(3);
  }
  console.log("Flow shorts run finished: " + n + " of " + prompts.length + " pictures");
}

main().catch((e) => { console.log("::error::" + (e && e.stack || e)); process.exit(1); });
