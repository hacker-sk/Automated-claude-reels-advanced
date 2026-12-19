// Package key + Library name, shared by fresh_library.js (creates the Library) and library_guard.js (finds / opens / checks it).
//
// Every package (one set of prompts) gets ONE Library in Flow, named  run-<12 digits time>-<package key>.  The key is what finds it again:
//   1. FLOW_PACKAGE_KEY, when a workflow or runner sets it
//   2. else 8 hex characters = SHA-256 of the package's prompts file (FLOW_PACKAGE_FILE, else prompts/shorts_flow.json), worked out ONCE per
//      GitHub run and kept in long_debug/package_key.json, so every batch and pass 2 of the run use the same key even when the file changes
//   3. else the last 5 digits of GITHUB_RUN_ID (then the Library is shared by the batches / passes / re-runs of one GitHub run only)
// So a run that was cancelled and is started again with the SAME package finds its Library in the sidebar by the key and opens it, instead of
// creating a second one; a NEW package has different prompts, so a different key, and always gets a new Library.
// info() = { key, source: "package" | "github-run", from: where the key came from }
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const clean = (s) => String(s || "").toLowerCase().replace(/[^0-9a-z]/g, "");
const CACHE_FILE = path.join(__dirname, "long_debug", "package_key.json");
let memo = null;

function fromFile() {
  const run = String(process.env.GITHUB_RUN_ID || "local");
  try {
    const c = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
    if (c && c.run === run && clean(c.key)) return { key: clean(c.key), source: "package", from: "prompts file " + c.file };
  } catch (e) {}
  const files = [process.env.FLOW_PACKAGE_FILE, "prompts/shorts_flow.json"].filter(Boolean);
  for (const f of files) {
    try {
      const buf = fs.readFileSync(path.resolve(__dirname, f));
      const key = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);
      try { fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true }); fs.writeFileSync(CACHE_FILE, JSON.stringify({ run, key, file: f, saved: new Date().toISOString() })); } catch (e) {}
      return { key, source: "package", from: "prompts file " + f };
    } catch (e) {}
  }
  return null;
}

function info() {
  if (memo) return memo;
  const k = clean(process.env.FLOW_PACKAGE_KEY).slice(0, 12);
  if (k) return (memo = { key: k, source: "package", from: "FLOW_PACKAGE_KEY" });
  const f = fromFile();
  if (f) return (memo = f);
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
