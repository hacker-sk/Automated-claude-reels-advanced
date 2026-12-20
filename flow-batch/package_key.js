// Package key + Library name, shared by fresh_library.js (creates the Library), library_guard.js (finds / opens / checks it) and image_ledger.js
// (links a re-run to the history of the earlier run of the same package).
//
// Every package (one set of prompts) gets ONE Library in Flow, named  run-<12 digits time>-<package key>.  The key is what finds it again.
// Nobody has to give it: it is worked out in this order, the first that exists wins:
//   1. FLOW_PACKAGE_KEY, when a workflow or runner sets it (optional override)
//   LONG LANDSCAPE JOB (recognised by LONG_DRIVE_SUB / LONG_BUDGET_MIN / LONG_ROUNDS / LONG_PROMPTS, which only its steps set):
//   2. the package id of jobs/long_package.json = LONG_DRIVE_SUB "long-<id>", first 8 characters like the shorts key so the Library name keeps its
//      shape (the workflow already makes the id: the hash of the package
//      without its image_mode key, so cloud <-> laptop and "Re-run" keep the same key)
//   3. else the marker flow-batch/long_images.vid (drive_restore.js writes the same package id there at the start of every Flow job)
//   4. else 8 hex characters = SHA-256 of the prepared prompts file long/long_flow.json (LONG_PROMPTS)
//   SHORTS (everything else):
//   5. 8 hex characters = SHA-256 of the package's prompts file (FLOW_PACKAGE_FILE, else prompts/shorts_flow.json), worked out ONCE per
//      GitHub run and kept in long_debug/package_key.json, so every batch and pass 2 of the run use the same key even when the file changes.
//      (2026-12-19: the kept key is only used inside a real GitHub run. Without GITHUB_RUN_ID - a run on the laptop - the file is hashed every
//      time, so a NEW package can never get the key of an older one from a stale cache file.)
//   6. last resort: the last 5 digits of GITHUB_RUN_ID (then the Library is shared by the batches / passes / re-runs of one GitHub run only;
//      a NEW run of the same package finds nothing). The Library guard prints a warning when this happens.
// So a run that was cancelled and is started again with the SAME package finds its Library in the sidebar by the key and opens it, instead of
// creating a second one; a NEW package has different content, so a different key, and always gets a new Library.
// info() = { key, source: "package" | "github-run", from: where the key came from }
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const clean = (s) => String(s || "").toLowerCase().replace(/[^0-9a-z]/g, "");
const CACHE_FILE = path.join(__dirname, "long_debug", "package_key.json");
let memo = null;

const isLongJob = () => !!(process.env.LONG_DRIVE_SUB || process.env.LONG_BUDGET_MIN || process.env.LONG_ROUNDS || process.env.LONG_PROMPTS);

function fromLongJob() {
  const sub = /^long-([0-9a-z]{6,})$/i.exec(String(process.env.LONG_DRIVE_SUB || "").trim());
  if (sub) return { key: clean(sub[1]).slice(0, 8), source: "package", from: "package id (LONG_DRIVE_SUB " + sub[0] + ")" };
  try {
    const dir = path.resolve(__dirname, process.env.LONG_CACHE || "long_images");
    const v = clean(fs.readFileSync(dir + ".vid", "utf8"));
    if (v.length >= 6) return { key: v.slice(0, 8), source: "package", from: "package id (marker " + path.basename(dir) + ".vid)" };
  } catch (e) {}
  try {
    const f = process.env.LONG_PROMPTS || "long/long_flow.json";
    const key = crypto.createHash("sha256").update(fs.readFileSync(path.resolve(__dirname, f))).digest("hex").slice(0, 8);
    return { key, source: "package", from: "prompts file " + f };
  } catch (e) {}
  return null;
}

function fromFile() {
  const run = String(process.env.GITHUB_RUN_ID || "");
  if (run) {
    try {
      const c = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
      if (c && c.run === run && clean(c.key)) return { key: clean(c.key), source: "package", from: "prompts file " + c.file };
    } catch (e) {}
  }
  const files = [process.env.FLOW_PACKAGE_FILE, "prompts/shorts_flow.json"].filter(Boolean);
  for (const f of files) {
    try {
      const buf = fs.readFileSync(path.resolve(__dirname, f));
      const key = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);
      if (run) { try { fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true }); fs.writeFileSync(CACHE_FILE, JSON.stringify({ run, key, file: f, saved: new Date().toISOString() })); } catch (e) {} }
      return { key, source: "package", from: "prompts file " + f };
    } catch (e) {}
  }
  return null;
}

function info() {
  if (memo) return memo;
  const k = clean(process.env.FLOW_PACKAGE_KEY).slice(0, 12);
  if (k) return (memo = { key: k, source: "package", from: "FLOW_PACKAGE_KEY" });
  if (isLongJob()) {
    const l = fromLongJob();
    if (l) return (memo = l);
  } else {
    const f = fromFile();
    if (f) return (memo = f);
  }
  return (memo = { key: clean(String(process.env.GITHUB_RUN_ID || "local").slice(-5)) || "local", source: "github-run", from: "GITHUB_RUN_ID" });
}
const key = () => info().key;
function libraryName() {
  return "run-" + new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12) + "-" + key();
}
// matches the Library of this package in the sidebar text, whatever the time part of its name is
function nameRegex() {
  return new RegExp("run-\\d{12}-" + key() + "(?![0-9a-z])", "i");
}

module.exports = { info, key, libraryName, nameRegex };
