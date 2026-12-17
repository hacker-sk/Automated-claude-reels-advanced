// Keeps the Flow project tab OPEN between the batches of one long-video run and lets the next batch continue in that same tab.
// Preloaded after use_profile_session.js:  node -r ./use_profile_session.js -r ./flow_tab_keep.js run_flow_patched_long.js
// Only active in live mode (the signed-in Chrome) and only when FLOW_KEEP_FLOW_TAB=1 (set by run_long_laptop.js).
//
//   FLOW_KEEP_FLOW_TAB=1   the Flow project tab of this batch is never closed by this process (its close() does nothing and nothing may
//                          navigate it to about:blank). The tab stays open in the signed-in browser during the pause between batches.
//   FLOW_REUSE_FLOW_TAB=1  the batch does NOT open Flow again: its Flow page IS the tab the previous batch left open. The first goto of Flow
//                          is skipped (no reload), and with it the fresh-Library step and the project rotation (FLOW_FRESH_LIBRARY is set to
//                          off for this process), so the batch continues in the same project and the same collection. A later goto of the
//                          Flow start page (a block retry inside the batch) goes to the project of that tab instead of the start page.
//                          The tab is NOT reused when it shows the "unusual activity" notice. run_long_laptop.js only asks for reuse after a
//                          batch that was not blocked and made images.
//
// 2026-12-14 (batch 2 loaded Flow again although the tab should have been reused):
//   1. The keeper no longer looks at the tab list once. After attaching to the browser the tab list can be incomplete for a moment, so it
//      looks every 0.5 s for up to 15 s. The log shows every open tab address ("Flow tab keeper: open tabs: ...") so a miss can be diagnosed.
//   2. The address of the Flow project is saved on every navigation (long_debug/flow_tab.json). If the tab really is gone (closed, crashed,
//      discarded by the browser), the batch opens ONE new tab straight on that saved project: no start page, no project rotation, no new
//      Library - instead of the full first-load routine. Only when nothing usable was saved is Flow loaded the normal way.
//   3. (log of 2026-12-14: the tab was lost after every batch that loaded Flow the full way, never after a reused one) Only the FIRST page of
//      the process was protected and tracked. When the first load (project rotation / fresh Library) ends up in another page, that page was
//      closed at the end of the batch and its address was never saved. Now EVERY page that reaches a Flow project address is protected
//      (its close() does nothing) and tracked, whichever page it is.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

if (process.env.FLOW_KEEP_FLOW_TAB === "1" && String(process.env.FLOW_LAUNCH || "").toLowerCase() === "live") {
  const FLOW_TAB = /^https:\/\/(flow\.google\.com|labs\.google\/fx)\/[^?#]*project\//;
  const FLOW_HOST = /flow\.google|labs\.google/;
  const BLOCK_RE = /noticed some unusual activity/i;
  const STATE_FILE = path.join(__dirname, "long_debug", "flow_tab.json");
  const STATE_MAX_AGE_MS = 3 * 3600 * 1000; // a saved address older than this belongs to another run
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const projectBase = (u) => { const m = /^(https?:\/\/[^?#]*?\/project\/[0-9a-zA-Z-]+)/.exec(String(u || "")); return m ? m[1] : ""; };
  const short = (u) => String(u || "").replace(/^https?:\/\//, "").replace(/([0-9a-f]{8})[0-9a-f-]{20,}/gi, "$1...").slice(0, 90);

  function saveState(url) {
    try {
      const base = projectBase(url);
      if (!base) return;
      fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
      fs.writeFileSync(STATE_FILE, JSON.stringify({ url: base, saved: new Date().toISOString() }));
    } catch (e) {}
  }
  function loadState() {
    try {
      const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      if (Date.now() - Date.parse(s.saved) > STATE_MAX_AGE_MS) return "";
      return projectBase(s.url) ? projectBase(s.url) : "";
    } catch (e) { return ""; }
  }
  // Remembers the project address of this page on every navigation.
  function track(p) {
    if (p.__keepTrack) return;
    p.__keepTrack = true;
    try { saveState(p.url()); } catch (e) {}
    p.on("framenavigated", (f) => { try { if (f === p.mainFrame()) saveState(f.url()); } catch (e) {} });
  }

  // The Flow tab is never closed or blanked by this process.
  function protect(p) {
    if (p.__keepFlowTab) return;
    p.__keepFlowTab = true;
    const realGoto = p.goto.bind(p);
    p.close = async () => {};
    p.goto = async (url, o) => (/^about:blank/.test(String(url || "")) ? null : realGoto(url, o));
  }

  // Direct mode: when the first load of Flow stays on the start page, project_rotation.js opens or creates a project.
  function openProjectAfterLoad(p) {
    if (process.env.FLOW_ENGINE !== "direct") return;
    const realGoto = p.goto.bind(p);
    let done = false;
    p.goto = async (url, o) => {
      const r = await realGoto(url, o);
      if (done || !FLOW_HOST.test(String(url || ""))) return r;
      done = true;
      try {
        await sleep(8000);
        if (FLOW_TAB.test(p.url()) || /accounts\.google\.com/.test(p.url())) return r;
        const skip = p.getByRole("button", { name: /^skip$/i }).first();
        if (await skip.isVisible().catch(() => false)) await skip.click({ timeout: 3000 }).catch(() => {});
        console.log("Flow tab keeper: still on the Flow start page - opening a project with project_rotation.js");
        await require("./project_rotation").maybeRotate(p, require("./human"));
        // a project opened by sending a prompt makes one extra image: let it arrive before the first real prompt
        if (FLOW_TAB.test(p.url())) await sleep(60000);
      } catch (e) {
        console.log("::warning::Flow tab keeper: opening a project failed: " + String(e && e.message).slice(0, 140));
      }
      return r;
    };
  }

  // Goto rules of a Flow page that continues in a known project: skipFirst = the first load of Flow is skipped (tab already there);
  // every other goto of the Flow start page (a block retry) goes to the project instead.
  function wireGoto(page, base, skipFirst) {
    const realGoto = page.goto.bind(page);
    let skipped = !skipFirst;
    page.goto = async (url, o) => {
      const u = String(url || "");
      if (FLOW_HOST.test(u)) {
        if (!skipped) { skipped = true; return null; }
        if (base && !/\/project\//.test(u)) return realGoto(base, o);
      }
      return realGoto(url, o);
    };
  }

  // Looks for the Flow project tab every 0.5 s for up to 15 s (the tab list of a freshly attached browser can be incomplete for a moment).
  async function findKept(ctx) {
    const end = Date.now() + 15000;
    let pages = [];
    let logged = false;
    for (;;) {
      pages = ctx.pages().filter((x) => !x.isClosed());
      const c = pages.filter((x) => FLOW_TAB.test(x.url()));
      if (c.length > 1) { const sv = loadState(); const m = sv ? c.filter((x) => projectBase(x.url()) === sv) : []; if (m.length) return m[m.length - 1]; }
      if (c.length) return c[c.length - 1];
      if (!logged) { logged = true; console.log("Flow tab keeper: no Flow project tab in the list yet, open tabs: " + (pages.map((x) => short(x.url())).join(" | ") || "(none)") + " - looking for up to 15 s"); }
      if (Date.now() > end) break;
      await sleep(500);
    }
    console.log("Flow tab keeper: open tabs after the wait: " + (pages.map((x) => short(x.url())).join(" | ") || "(none)"));
    return null;
  }

  const prev = chromium.launchPersistentContext.bind(chromium);
  chromium.launchPersistentContext = async (...args) => {
    const ctx = await prev(...args);
    // every page that reaches a Flow project address is kept open and its address saved, whichever page it is
    const watch = (p) => {
      if (p.__keepWatch) return;
      p.__keepWatch = true;
      const check = () => { try { if (FLOW_TAB.test(p.url())) { protect(p); track(p); } } catch (e) {} };
      p.on("framenavigated", (f) => { try { if (f === p.mainFrame()) check(); } catch (e) {} });
      check();
    };
    ctx.pages().forEach(watch);
    ctx.on("page", watch);
    let first = true;
    const inner = ctx.newPage.bind(ctx);
    // run_flow.js / run_flow_direct.js open the Flow tab with the FIRST context.newPage() call.
    ctx.newPage = async (...a) => {
      if (!first) return inner(...a);
      first = false;
      const want = process.env.FLOW_REUSE_FLOW_TAB === "1";
      let kept = null;
      if (want) {
        kept = await findKept(ctx);
        if (kept) {
          const txt = await kept.locator("body").innerText({ timeout: 4000 }).catch(() => "");
          if (BLOCK_RE.test(txt)) { console.log("Flow tab of the previous batch shows the 'unusual activity' notice - not reusing it, Flow is loaded again"); kept = null; }
        }
      }
      if (kept) {
        protect(kept);
        track(kept);
        wireGoto(kept, projectBase(kept.url()), true);
        process.env.FLOW_FRESH_LIBRARY = "off"; // no second Library, no project rotation: this is the same session
        console.log("Flow tab of the previous batch reused - no reload, same project and collection: " + short(kept.url()));
        await kept.bringToFront().catch(() => {});
        return kept;
      }
      if (want) {
        const saved = loadState();
        if (saved) {
          // The tab is gone: ONE new tab straight on the saved project (no start page, no rotation, no new Library).
          const p = await inner(...a);
          protect(p);
          track(p);
          wireGoto(p, saved, false);
          process.env.FLOW_FRESH_LIBRARY = "off";
          console.log("Flow tab of the previous batch is gone - one new tab opens the saved project directly (same project, no new Library): " + short(saved));
          return p;
        }
        console.log("No usable Flow tab from the previous batch and no saved project address - Flow is loaded the normal way");
      }
      const p = await inner(...a);
      protect(p);
      track(p);
      openProjectAfterLoad(p);
      return p;
    };
    return ctx;
  };
  console.log("Flow tab keeper on: the Flow tab stays open after the batch" + (process.env.FLOW_REUSE_FLOW_TAB === "1" ? " | this batch reuses the Flow tab of the previous batch" : ""));
}
