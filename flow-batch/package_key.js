// Package key + Library name, shared by fresh_library.js (creates the Library) and library_guard.js (finds / opens / checks it).
//
// Every package (one set of prompts) gets ONE Library in Flow, named  run-<12 digits time>-<package key>.  The key is what finds it again:
//   - FLOW_PACKAGE_KEY (8 hex characters = SHA-256 of the package's full prompts file, set once per run by run_shorts_cloud.js)
//   - fallback when it is not set: the last 5 digits of GITHUB_RUN_ID (then a Library is shared by the batches / passes / re-runs of one GitHub run only)
// So a run that was cancelled and is started again with the SAME package finds its Library in the sidebar by the key and opens it, instead of
// creating a second one; a NEW package has a different key and always gets a new Library.
"use strict";

const clean = (s) => String(s || "").toLowerCase().replace(/[^0-9a-z]/g, "");

function info() {
  const k = clean(process.env.FLOW_PACKAGE_KEY).slice(0, 12);
  if (k) return { key: k, source: "package" };
  return { key: clean(String(process.env.GITHUB_RUN_ID || "local").slice(-5)) || "local", source: "github-run" };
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
