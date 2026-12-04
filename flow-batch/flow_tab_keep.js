// Keeps the Flow project tab OPEN between the batches of one long-video run and lets the next batch continue in that same tab.
// Preloaded after use_profile_session.js:  node -r ./use_profile_session.js -r ./flow_tab_keep.js run_flow_patched_long.js
// Only active in live mode (the signed-in Chrome) and only when FLOW_KEEP_FLOW_TAB=1 (set by run_long_laptop.js).
//
//   FLOW_KEEP_FLOW_TAB=1   the Flow project tab of this batch is never closed by this process (its close() does nothing and nothing may
//                          navigate it to about:blank). run_flow_patched.js closes every tab except the first one at the end of a batch and
//                          only disconnects, so the Flow tab stays open in the signed-in Chrome during the pause.
//   FLOW_REUSE_FLOW_TAB=1  the batch does NOT open Flow again: its Flow page IS the tab the previous batch left open. The first goto of Flow
//                          is skipped (no reload), and with it the fresh-Library step and the project rotation (FLOW_FRESH_LIBRARY is set to
//                          off for this process), so the batch continues in the same project and the same collection. A later goto of the
//                          Flow start page (a block retry inside the batch) goes to the project of that tab instead of the start page.
//                          The tab is NOT reused when it shows the "unusual activity" notice, or when it cannot be found: then Flow is
//                          loaded the normal way. run_long_laptop.js only asks for reuse after a batch that was not blocked and made images.
// The ZAPI extension page is still opened fresh by every batch (it is a separate tab, Flow is not touched by that).
const { chromium } = require("playwright");

if (process.env.FLOW_KEEP_FLOW_TAB === "1" && String(process.env.FLOW_LAUNCH || "").toLowerCase() === "live") {
  const FLOW_TAB = /^https:\/\/(flow\.google\.com|labs\.google\/fx)\/[^?#]*project\//;
  const FLOW_HOST = /flow\.google|labs\.google/;
  const BLOCK_RE = /noticed some unusual activity/i;
  const projectBase = (u) => { const m = /^(https?:\/\/[^?#]*?\/project\/[0-9a-zA-Z-]+)/.exec(String(u || "")); return m ? m[1] : ""; };

  // The Flow tab is never closed or blanked by this process.
  function protect(p) {
    if (p.__keepFlowTab) return;
    p.__keepFlowTab = true;
    const realGoto = p.goto.bind(p);
    p.close = async () => {};
    p.goto = async (url, o) => (/^about:blank/.test(String(url || "")) ? null : realGoto(url, o));
  }

  const prev = chromium.launchPersistentContext.bind(chromium);
  chromium.launchPersistentContext = async (...args) => {
    const ctx = await prev(...args);
    let first = true;
    const inner = ctx.newPage.bind(ctx);
    // run_flow.js opens the Flow tab with the FIRST context.newPage() call (the extension tab is the second one).
    ctx.newPage = async (...a) => {
      if (!first) return inner(...a);
      first = false;
      const want = process.env.FLOW_REUSE_FLOW_TAB === "1";
      let kept = null;
      if (want) {
        const c = ctx.pages().filter((x) => !x.isClosed() && FLOW_TAB.test(x.url()));
        kept = c.length ? c[c.length - 1] : null;
        if (kept) {
          const txt = await kept.locator("body").innerText({ timeout: 4000 }).catch(() => "");
          if (BLOCK_RE.test(txt)) { console.log("Flow tab of the previous batch shows the 'unusual activity' notice - not reusing it, Flow is loaded again"); kept = null; }
        }
      }
      if (kept) {
        protect(kept);
        const base = projectBase(kept.url());
        const realGoto = kept.goto.bind(kept);
        let skipped = false;
        kept.goto = async (url, o) => {
          const u = String(url || "");
          if (FLOW_HOST.test(u)) {
            if (!skipped) { skipped = true; return null; } // first load of Flow: the tab is already there
            if (base && !/\/project\//.test(u)) return realGoto(base, o); // block retry: back to this project, not the start page
          }
          return realGoto(url, o);
        };
        process.env.FLOW_FRESH_LIBRARY = "off"; // no second Library, no project rotation: this is the same session
        console.log("Flow tab of the previous batch reused - no reload, same project and collection: " + String(kept.url()).replace(/^https?:\/\//, "").slice(0, 90));
        await kept.bringToFront().catch(() => {});
        return kept;
      }
      if (want) console.log("No usable Flow tab from the previous batch - Flow is loaded the normal way");
      const p = await inner(...a);
      protect(p);
      return p;
    };
    return ctx;
  };
  console.log("Flow tab keeper on: the Flow tab stays open after the batch" + (process.env.FLOW_REUSE_FLOW_TAB === "1" ? " | this batch reuses the Flow tab of the previous batch" : ""));
}
