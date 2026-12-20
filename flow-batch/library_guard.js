// Library guard: every PACKAGE works in its OWN Library in Flow (run-<time>-<package key>), and always inside it - never among old images.
//
// Called from run_flow_direct.js right after Flow has loaded, before the settings and the first prompt (every batch, every pass, every re-run).
//   1. Looks in the sidebar for this package's Library, found by the package key (package_key.js).
//        found    -> it is REUSED, no new one is made. This is the case for the next batches of the run, for pass 2, and for a run that was
//                    cancelled (by you or by GitHub) and started again with the same package.
//        missing  -> the normal fresh-Library step (fresh_library.js, with project rotation every 4-5 runs) creates it, named with the key.
//   2. Makes sure that Library is OPEN (the prompt bar belongs to it, so every picture is saved inside it and not under "All media"). When it is
//      not open it is clicked open and checked again.
//   3. When the Library cannot be found or cannot be opened, the batch STOPS with a loud error before any prompt is typed (nothing is wasted).
// Return value: "reused" or "created" ONLY when the Library is confirmed open; "reused-unconfirmed" / "created-unconfirmed" when the sidebar could
// not tell (run_flow_direct.js then does not accept pictures of another shape, because other pictures may be on the page); "off" when switched off.
// Why (run of 2026-12-19): the fresh-Library step only ran from a page.goto hook; it did not fire, the batch typed into an old project among old
// landscape images and every picture was rejected. FLOW_LIBRARY_GUARD=off switches this guard off.
"use strict";
const fs = require("fs");
const path = require("path");
const pk = require("./package_key");

const DEBUG_DIR = path.join(__dirname, "debug");

async function pageText(page) {
  return page.locator("body").innerText({ timeout: 6000 }).catch(() => "");
}
// the full name of this package's Library when it is on the page, else null
async function findName(page) {
  const m = (await pageText(page)).match(pk.nameRegex());
  return m ? m[0] : null;
}
async function hasRunLibrary(page) {
  return !!(await findName(page));
}

// What the sidebar shows for the Library row of `name`: where it is, whether it is highlighted (= open), whether "All media" is highlighted.
function rowState(page, name) {
  return page.evaluate((nm) => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const leaves = [...document.querySelectorAll("*")].filter((e) => !e.children.length && vis(e) && e.getBoundingClientRect().x < 320);
    const same = (txt) => leaves.find((e) => (e.textContent || "").trim() === txt);
    const bgOf = (el) => {
      if (!el) return null;
      for (let n = el, i = 0; n && i < 6; n = n.parentElement, i++) {
        const c = getComputedStyle(n).backgroundColor;
        const b = n.getBoundingClientRect();
        if (c && c !== "transparent" && !/rgba\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(c) && b.width > 120) return c;
      }
      return "none";
    };
    const lib = same("Library");
    const minY = lib ? lib.getBoundingClientRect().y : 0;
    const rows = leaves.filter((e) => (e.textContent || "").trim().startsWith(nm) && e.getBoundingClientRect().y > minY)
      .sort((a, b) => a.getBoundingClientRect().y - b.getBoundingClientRect().y);
    const row = rows[0] || null;
    const ib = bgOf(same("Images"));
    const hi = (el) => { const b = bgOf(el); return b === null ? null : (b !== "none" && b !== ib); };
    const r = row && row.getBoundingClientRect();
    return {
      row: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
      rowHi: row ? hi(row) : null,
      allHi: same("All media") ? hi(same("All media")) : null
    };
  }, name).catch(() => null);
}
// true = open, false = not open, null = the sidebar could not be read
function isOpen(st) {
  if (!st || !st.row) return null;
  if (st.rowHi === true) return true;
  if (st.allHi === true) return false;
  if (st.rowHi === false) return false;
  return null;
}

async function openRow(page, h, name) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const st = await rowState(page, name);
    if (!st || !st.row) { console.log("Library guard: the sidebar row of " + name + " was not found (attempt " + attempt + ")"); await h.pause(700, 1400); continue; }
    await h.moveTo(page, st.row.x + Math.min(st.row.w / 2, 90) + h.rand(-3, 3), st.row.y + st.row.h / 2 + h.rand(-2, 2));
    await h.pause(80, 250);
    await page.mouse.down();
    await h.pause(40, 110);
    await page.mouse.up();
    for (let i = 0; i < 10; i++) {
      await h.pause(400, 700);
      const o = isOpen(await rowState(page, name));
      if (o === true) return true;
    }
  }
  return false;
}

async function fail(page, why) {
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    await page.screenshot({ path: path.join(DEBUG_DIR, "library-guard-failed.png") }).catch(() => {});
    fs.writeFileSync(path.join(DEBUG_DIR, "library-guard-failed.txt"), (await pageText(page)).slice(0, 4000));
  } catch (e) {}
  const msg = "LIBRARY PROBLEM: " + why + " The batch was stopped before any prompt was typed, so nothing is made in the wrong place. See debug/library-guard-failed.png and debug/fresh-library.png.";
  console.log("::error::" + msg);
  const err = new Error(msg);
  err.fatal = true;
  throw err;
}

async function ensureRunLibrary(page, h) {
  if (String(process.env.FLOW_LIBRARY_GUARD || "").toLowerCase() === "off") return "off";
  const inf = pk.info();
  if (inf.source !== "package") console.log("::warning::Library guard: no package key (FLOW_PACKAGE_KEY) - the Library is found by the GitHub run number only, so a NEW run of the same package makes a new Library");

  // 1. find this package's Library (the sidebar needs a moment after a fresh load)
  let name = null;
  for (let i = 0; i < 3 && !name; i++) {
    name = await findName(page);
    if (!name) await page.waitForTimeout(1500).catch(() => {});
  }
  let how = "reused";
  if (name) {
    console.log("Library guard: this package's Library " + name + " already exists (package key " + inf.key + ") - reusing it, no new Library is made");
  } else {
    how = "created";
    console.log("::warning::Library guard: no Library for package key " + inf.key + " on the page - creating it now, before any prompt is typed");
    const fresh = require("./fresh_library");
    for (let attempt = 1; attempt <= 2 && !name; attempt++) {
      let result = null;
      try { result = await fresh.ensureFreshLibrary(page, h); }
      catch (e) { console.log("::warning::Library guard: the fresh-Library step failed: " + String(e && e.message).slice(0, 160)); }
      await page.waitForTimeout(2500).catch(() => {});
      name = await findName(page);
      // try again only when the sidebar was not ready (the step answers false then); never after a real attempt (could make two Libraries)
      if (!name && result !== false) break;
      if (!name) { console.log("Library guard: sidebar was not ready - trying once more"); await page.waitForTimeout(4000).catch(() => {}); }
    }
    if (!name) await fail(page, "this package's new Library (package key " + inf.key + ") is not in Flow's sidebar.");
  }

  // 2. make sure it is OPEN
  let open = isOpen(await rowState(page, name));
  if (open !== true) {
    console.log("Library guard: " + name + " is " + (open === false ? "not open" : "not confirmed open") + " - opening it");
    const ok = await openRow(page, h, name);
    open = ok ? true : isOpen(await rowState(page, name));
  }
  if (open === false) await fail(page, "the Library " + name + " exists but could not be opened, so the pictures would land under All media among old images.");
  if (open === null) console.log("::warning::Library guard: could not read from the sidebar whether " + name + " is open (the sidebar look may have changed) - going on; pictures of another shape will not be accepted in this batch");

  console.log("Library guard: package key " + inf.key + " (" + inf.source + ") | library " + name + " | " + how + " | open: " + (open === true ? "yes" : "unknown"));
  return open === true ? how : how + "-unconfirmed";
}

module.exports = { ensureRunLibrary, hasRunLibrary };
