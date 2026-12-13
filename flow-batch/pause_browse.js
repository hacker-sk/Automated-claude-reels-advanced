#!/usr/bin/env node
// Random-site browsing while a laptop Flow job only waits ("pause browsing").
//
// Instead of leaving the Flow page open and idle during a pause or a wait, a TEMPORARY tab is opened in the signed-in Chrome. It visits a few random
// image / art / design sites (warm_sites.js, the same pool as the browser warm-up before Flow), moves the mouse along curved paths (human.js),
// scrolls in small steps and now and then clicks a plain link of the same site. When the time is up the tab is closed and the Flow tab is brought
// back to the front. The Flow tab itself is never closed, reloaded or navigated away, so the next batch / retry continues in the same project.
// Every wait still lasts its full time: whatever browsing does not use is slept.
//
// Two ways to use it:
//   node pause_browse.js <seconds>      attaches to the signed-in Chrome over CDP (port FLOW_LIVE_PORT, default 9333) - used for the pause between
//                                       batches (run_long_laptop.js, run_shorts_laptop.js). Never fails: when Chrome cannot be reached it just waits.
//   require("./pause_browse").waitBrowsing(context, flowPage, ms)
//                                       inside the Flow batch process (run_flow_patched.js, patch 14) for the wait before a block retry.
//                                       Only browses when FLOW_PAUSE_BROWSE=on, otherwise it is a plain wait.
// Safety: only links of the SAME site are clicked, never anything that looks like login / sign-up / cart / share / download / a file / a video page;
// pop-up tabs are closed, dialogs are dismissed, downloads are cancelled, and every video / audio element is muted and paused.
// Switch off: FLOW_PAUSE_BROWSE=off (the laptop scripts set it to "on" unless it is already "off").
"use strict";
const http = require("http");
const { chromium } = require("playwright");

const rand = (a, b) => a + Math.random() * (b - a);
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const FLOW_PROJECT = /^https:\/\/(flow\.google\.com|labs\.google\/fx)\/[^?#]*project\//;
const FLOW_HOST = /flow\.google|labs\.google/;
const TAIL_MS = 5000; // browsing stops this long before the end, to close the tab and bring the Flow tab back

let human = null;
try { human = require("./human"); } catch (e) { human = null; } // curved mouse paths + remembered cursor position (FLOW_CURSOR_FILE)

const FALLBACK_SITES = [
  "https://unsplash.com/", "https://www.pexels.com/", "https://pixabay.com/", "https://www.behance.net/", "https://dribbble.com/",
  "https://www.artstation.com/", "https://www.deviantart.com/", "https://en.wikipedia.org/wiki/Special:Random", "https://en.wikipedia.org/wiki/Main_Page"
];

function sitePool() {
  let list = [];
  try { list = require("./warm_sites").SITES.slice(); } catch (e) { list = []; }
  if (!list.length) list = FALLBACK_SITES.slice();
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = list[i]; list[i] = list[j]; list[j] = t; }
  return list;
}

// Runs inside the page: same-site links that are visible, inside the window, not covered by anything, and harmless to click.
function pickLinks() {
  const bad = /(log-?in|sign-?(in|up|out)|register|logout|cart|checkout|subscribe|account|settings|delete|download|upload|donate|share|print|oauth|premium|pricing|join)/i;
  const file = /\.(zip|pdf|exe|dmg|apk|mp3|mp4|mov|avi|mkv|rar|7z|msi|iso|jpe?g|png|gif|webp|svg|csv|xlsx?|docx?|pptx?)(\?|#|$)/i;
  const media = /\/(watch|shorts|live|embed)\b/i;
  const vw = window.innerWidth, vh = window.innerHeight;
  const out = [];
  const links = document.querySelectorAll("a[href]");
  for (let i = 0; i < links.length && out.length < 40; i++) {
    const a = links[i];
    let u;
    try { u = new URL(a.href); } catch (e) { continue; }
    if (!/^https?:$/.test(u.protocol) || u.hostname !== location.hostname) continue;
    if (u.pathname === location.pathname && u.search === location.search) continue;
    if (a.hasAttribute("download")) continue;
    const t = a.getAttribute("target");
    if (t && t !== "_self") continue;
    if (bad.test(u.pathname + u.search) || file.test(u.pathname) || media.test(u.pathname)) continue;
    const r = a.getBoundingClientRect();
    if (r.width < 24 || r.height < 14 || r.top < 70 || r.bottom > vh - 24 || r.left < 8 || r.right > vw - 8) continue;
    const cs = getComputedStyle(a);
    if (cs.visibility === "hidden" || cs.display === "none" || cs.pointerEvents === "none") continue;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const el = document.elementFromPoint(cx, cy);
    if (!el || !(el === a || a.contains(el))) continue;
    out.push({ x: cx, y: cy, w: r.width, h: r.height });
  }
  return out;
}

// Runs in every document of the browsing tab before its own scripts: nothing may ever make a sound.
function muteMedia() {
  try { document.addEventListener("play", (e) => { try { e.target.muted = true; e.target.pause(); } catch (x) {} }, true); } catch (e) {}
}

async function viewport(page) {
  try {
    const v = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    if (v && v.w > 200 && v.h > 200) return v;
  } catch (e) {}
  return { w: 1280, h: 720 };
}

async function moveMouse(page, x, y) {
  if (human && typeof human.moveTo === "function") {
    try { await human.moveTo(page, x, y); return; } catch (e) { /* fall through to the simple move */ }
  }
  await page.mouse.move(x, y, { steps: 12 });
}

async function scrollSome(page, until) {
  const v = await viewport(page);
  await moveMouse(page, rand(v.w * 0.25, v.w * 0.75), rand(v.h * 0.3, v.h * 0.75));
  const up = Math.random() < 0.15;
  const total = rand(250, 750) * (up ? -0.6 : 1);
  const steps = 3 + Math.floor(Math.random() * 4);
  for (let i = 0; i < steps && Date.now() < until; i++) {
    await page.mouse.wheel(0, total / steps + rand(-20, 20));
    await sleep(rand(70, 220));
  }
}

async function clickSomething(page) {
  let cands = [];
  try { cands = await page.evaluate(pickLinks); } catch (e) { return false; }
  if (!cands || !cands.length) return false;
  const c = cands[Math.floor(Math.random() * cands.length)];
  const x = c.x + rand(-c.w * 0.25, c.w * 0.25);
  const y = c.y + rand(-c.h * 0.2, c.h * 0.2);
  await moveMouse(page, x, y);
  await sleep(rand(120, 450));
  await page.mouse.click(x, y, { delay: Math.round(rand(40, 120)) });
  await page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {});
  return true;
}

// Stays on the current page until `until`: scrolls, moves the mouse, reads (pauses), and clicks a safe link at most twice.
async function dwell(page, until, stats) {
  let clicksHere = 0;
  await sleep(Math.min(rand(1200, 3000), until - Date.now()));
  while (Date.now() < until) {
    const r = Math.random();
    try {
      if (r < 0.5) { await scrollSome(page, until); stats.scrolls++; }
      else if (r < 0.7) {
        const v = await viewport(page);
        await moveMouse(page, rand(v.w * 0.1, v.w * 0.9), rand(v.h * 0.15, v.h * 0.85));
        stats.moves++;
      } else if (r < 0.82 && clicksHere < 2 && until - Date.now() > 9000) {
        if (await clickSomething(page)) { clicksHere++; stats.clicks++; }
      } else await sleep(Math.min(rand(1500, 4500), until - Date.now()));
    } catch (e) { await sleep(500); } // the page navigated or closed under us: carry on
    await sleep(Math.min(rand(500, 1800), until - Date.now()));
  }
}

function findFlowPage(ctx) {
  const ps = ctx.pages().filter((p) => !p.isClosed());
  const proj = ps.filter((p) => FLOW_PROJECT.test(p.url()));
  if (proj.length) return proj[proj.length - 1];
  const any = ps.filter((p) => FLOW_HOST.test(p.url()));
  return any.length ? any[any.length - 1] : null;
}

async function backToFlow(ctx, flowPage) {
  try {
    let fp = flowPage && !flowPage.isClosed() ? flowPage : null;
    if (!fp) fp = findFlowPage(ctx);
    if (fp) await fp.bringToFront();
  } catch (e) {}
}

// Browses in a temporary tab for about `ms` milliseconds, then closes it and brings the Flow tab back. Never throws. Returns what it did.
async function browseFor(ctx, ms, flowPage) {
  const stats = { sites: 0, scrolls: 0, clicks: 0, moves: 0 };
  const end = Date.now() + ms;
  if (ms < 20000) return stats;
  let page = null;
  let fails = 0;
  try {
    page = await ctx.newPage();
    await page.bringToFront().catch(() => {});
    page.on("dialog", (d) => { d.dismiss().catch(() => {}); });
    page.on("popup", (p) => { p.close().catch(() => {}); });
    page.on("download", (d) => { try { d.cancel().catch(() => {}); } catch (e) {} });
    await page.addInitScript(muteMedia).catch(() => {});
    const pool = sitePool();
    let i = 0;
    while (Date.now() < end - TAIL_MS && fails < 4) {
      const room = end - TAIL_MS - Date.now();
      if (room < 8000) break;
      const url = pool[i++ % pool.length];
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: Math.min(20000, room) });
        fails = 0;
        stats.sites++;
      } catch (e) { fails++; await sleep(1000); continue; }
      await dwell(page, Date.now() + Math.min(rand(20000, 50000), end - TAIL_MS - Date.now()), stats);
    }
  } catch (e) {
    console.log("::warning::Pause browsing stopped early: " + String(e && e.message).slice(0, 140));
  } finally {
    try { if (page && !page.isClosed()) await page.close({ runBeforeUnload: false }); } catch (e) {}
    await backToFlow(ctx, flowPage);
  }
  return stats;
}

function say(stats, started) {
  console.log("Pause browsing: " + stats.sites + " site(s), " + stats.scrolls + " scroll(s), " + stats.clicks + " click(s), " + stats.moves + " mouse move(s) in " +
    Math.round((Date.now() - started) / 1000) + " s - back on the Flow tab (FLOW_PAUSE_BROWSE=off to switch off)");
}

// For the Flow batch process: waits `ms` like flow.waitForTimeout would, browsing random sites in a temporary tab meanwhile when FLOW_PAUSE_BROWSE=on.
async function waitBrowsing(ctx, flowPage, ms) {
  const t0 = Date.now();
  if (process.env.FLOW_PAUSE_BROWSE === "on" && ms >= 40000) {
    try { say(await browseFor(ctx, ms - 1500, flowPage), t0); }
    catch (e) { console.log("::warning::Pause browsing failed, plain wait instead: " + String(e && e.message).slice(0, 140)); }
  }
  const left = ms - (Date.now() - t0);
  if (left > 0) await sleep(left);
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

// Command line: node pause_browse.js <seconds>. Always takes the whole time and always exits 0.
async function cli() {
  const total = Math.max(0, parseFloat(process.argv[2]) || 0) * 1000;
  const t0 = Date.now();
  if (process.env.FLOW_PAUSE_BROWSE !== "off" && total >= 40000) {
    let browser = null;
    try {
      const port = parseInt(process.env.FLOW_LIVE_PORT || "9333", 10);
      await getJson("http://127.0.0.1:" + port + "/json/version");
      browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
      let ctx = browser.contexts()[0];
      for (let i = 0; !ctx && i < 10; i++) { await sleep(500); ctx = browser.contexts()[0]; }
      if (!ctx) throw new Error("the browser has no default context");
      say(await browseFor(ctx, total - (Date.now() - t0) - 1500, findFlowPage(ctx)), t0);
    } catch (e) {
      console.log("::warning::Pause browsing not possible (" + String(e && e.message).slice(0, 120) + ") - plain wait instead");
    }
    try { if (browser) await browser.close(); } catch (e) {} // only disconnects from the signed-in Chrome, it stays open
  }
  const left = total - (Date.now() - t0);
  if (left > 0) await sleep(left);
  process.exit(0);
}

if (require.main === module) cli().catch(() => process.exit(0));

module.exports = { browseFor, waitBrowsing };
