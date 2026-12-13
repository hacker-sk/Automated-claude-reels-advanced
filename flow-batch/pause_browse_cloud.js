#!/usr/bin/env node
// Random-site browsing for a wait on FLOW CLOUD when NO browser is open (the wait between two Flow sessions).
//
// On the laptop the signed-in Chrome stays open and pause_browse.js attaches to it. On the GitHub VM every session starts its own browser and
// ends it, so between two sessions there is no browser to attach to. This script opens a short-lived Chromium (needs a display: the workflow runs
// the whole step under xvfb-run), uses the SAME browsing code as the laptop (pause_browse.js browseFor: random image / art / design sites from
// warm_sites.js, curved mouse paths, small scrolls, a click on a plain same-site link now and then, media muted, pop-ups and downloads blocked),
// closes it when the time is up and exits. The next Flow session starts after that, exactly as before.
// Every wait still lasts its full time: whatever browsing does not use is slept. It never fails and always exits 0.
//
// Usage: node pause_browse_cloud.js <seconds>      (started by run_long_cloud.js, not by hand)
"use strict";
const { chromium } = require("playwright");
const { browseFor } = require("./pause_browse");

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

async function main() {
  const total = Math.max(0, parseFloat(process.argv[2]) || 0) * 1000;
  const t0 = Date.now();
  if (total >= 40000) {
    let browser = null;
    try {
      browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const s = await browseFor(ctx, total - (Date.now() - t0) - 1500, null);
      console.log("Pause browsing (cloud, between sessions): " + s.sites + " site(s), " + s.scrolls + " scroll(s), " + s.clicks + " click(s), " + s.moves + " mouse move(s) in " + Math.round((Date.now() - t0) / 1000) + " s");
    } catch (e) {
      console.log("::warning::Pause browsing not possible (" + String(e && e.message).slice(0, 120) + ") - plain wait instead");
    }
    try { if (browser) await browser.close(); } catch (e) {}
  }
  const left = total - (Date.now() - t0);
  if (left > 0) await sleep(left);
  process.exit(0);
}

main().catch(() => process.exit(0));
