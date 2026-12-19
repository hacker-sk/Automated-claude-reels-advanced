// Library guard: every package run must work in its OWN new Library (the run-<time>-<runid> row in Flow's sidebar), never in an old one.
//
// Why it exists (run of 2026-12-19): the fresh-Library step only ran from a page.goto hook in human.js. In that run the hook did not fire
// (no "Fresh library" and no "Project rotation" line in the log), so the batch typed into the old saved project, among old landscape
// images, and the pictures got mixed up and were rejected. Nothing noticed, because the code only checked "am I on a project".
//
// What it does, called from run_flow_direct.js right after Flow has loaded and before the settings / first prompt:
//   1. Reads the sidebar. When this run's Library (run-<12 digits>-<last 5 digits of GITHUB_RUN_ID>) is already there, nothing is done.
//      That is the case for every later batch of the same run (the Flow tab is reused) and when the human.js hook did its job.
//   2. Otherwise it runs the normal fresh-Library step itself (fresh_library.js, which also does the project rotation every 4-5 runs).
//   3. It then checks the sidebar again. When this run's Library still is not there it STOPS the batch with a loud error, instead of
//      typing into an old project.
// FLOW_LIBRARY_GUARD=off switches it off.
"use strict";
const fs = require("fs");
const path = require("path");

const DEBUG_DIR = path.join(__dirname, "debug");

const suffix = () => String(process.env.GITHUB_RUN_ID || "local").slice(-5);
const nameRe = () => new RegExp("run-\\d{12}-" + suffix().replace(/[^0-9a-z]/gi, "") + "(?![0-9a-z])", "i");

async function pageText(page) {
  return page.locator("body").innerText({ timeout: 6000 }).catch(() => "");
}
async function hasRunLibrary(page) {
  return nameRe().test(await pageText(page));
}

async function ensureRunLibrary(page, h) {
  if (String(process.env.FLOW_LIBRARY_GUARD || "").toLowerCase() === "off") return "off";
  // the sidebar needs a moment after a fresh load
  for (let i = 0; i < 3; i++) {
    if (await hasRunLibrary(page)) {
      console.log("Library guard: this run's Library (run-...-" + suffix() + ") is already in the sidebar - nothing to create");
      return "present";
    }
    await page.waitForTimeout(1500).catch(() => {});
  }

  console.log("::warning::Library guard: no Library of this run (run-...-" + suffix() + ") on the page - the fresh-Library step did not run or did not finish. Creating it now, before any prompt is typed.");
  const fresh = require("./fresh_library");
  let result = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try { result = await fresh.ensureFreshLibrary(page, h); }
    catch (e) { console.log("::warning::Library guard: the fresh-Library step failed: " + String(e && e.message).slice(0, 160)); result = null; }
    await page.waitForTimeout(2500).catch(() => {});
    if (await hasRunLibrary(page)) {
      console.log("Library guard: this run's Library was created and is in the sidebar (attempt " + attempt + ")");
      return "created";
    }
    // Only try again when the sidebar was not ready (the step returns false then). Never after a real attempt: that could make two Libraries.
    if (result !== false) break;
    console.log("Library guard: sidebar was not ready - trying once more");
    await page.waitForTimeout(4000).catch(() => {});
  }

  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    await page.screenshot({ path: path.join(DEBUG_DIR, "library-guard-failed.png") }).catch(() => {});
    fs.writeFileSync(path.join(DEBUG_DIR, "library-guard-failed.txt"), (await pageText(page)).slice(0, 4000));
  } catch (e) {}
  const msg = "LIBRARY NOT CREATED: this run's new Library (run-...-" + suffix() + ") is not in Flow's sidebar, so the batch was stopped before typing any prompt. " +
    "Otherwise the pictures would be made in an old project among old images. See debug/library-guard-failed.png and debug/fresh-library.png.";
  console.log("::error::" + msg);
  const err = new Error(msg);
  err.fatal = true;
  throw err;
}

module.exports = { ensureRunLibrary, hasRunLibrary };
