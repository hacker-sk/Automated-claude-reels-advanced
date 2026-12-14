#!/usr/bin/env node
// Random-site browsing while a laptop Flow job only waits ("pause browsing").
//
// Instead of leaving the Flow page open and idle during a pause or a wait, a TEMPORARY tab is opened in the signed-in Chrome. It visits a few random
// image / art / design sites (warm_sites.js, the same pool as the browser warm-up before Flow) and behaves like a person who is looking at the page:
//   - it READS THE SCREEN: it looks for the headings and text paragraphs that are visible, moves the mouse onto them, follows a line of text with
//     small wobbles and stays there for about as long as the text would take to read (more words = longer);
//   - it scrolls the way a hand on a wheel does: short and long scrolls (up to several screens) in bursts that start fast and slow down, a glance at
//     what appeared, now and then a bit back up, and sometimes PageDown / Space instead of the wheel;
//   - it clicks only REAL things it has seen: a card title, a link with a readable text, a heading link, a "Show more" / "Next" style button or a tab.
//     The mouse first travels there on a curved path, hovers for a moment, and only then clicks. On the new page it looks around for a few seconds and
//     often goes back (browser Back) like a person who just wanted to peek;
//   - it TYPES: on a page with a visible search box it clicks the box and types a harmless art / design search with the same human typing as the
//     Flow prompts (human_type.js: speed that varies by word, pauses, hesitation inside words, now and then a corrected typo), then usually presses
//     Enter, looks at the results and often goes back; sometimes it changes its mind and erases the text instead.
// When the time is up the tab is closed and the Flow tab is brought back to the front. The Flow tab itself is never closed, reloaded or navigated away,
// so the next batch / retry continues in the same project. Every wait still lasts its full time: whatever browsing does not use is slept.
//
// Two ways to use it:
//   node pause_browse.js <seconds>      attaches to the signed-in Chrome over CDP (port FLOW_LIVE_PORT, default 9333) - used for the pause between
//                                       batches (run_long_laptop.js, run_shorts_laptop.js). Never fails: when Chrome cannot be reached it just waits.
//   require("./pause_browse").waitBrowsing(context, flowPage, ms)
//                                       inside the Flow batch process (run_flow_patched.js, patch 14; run_flow_direct.js) for the waits.
//                                       Only browses when FLOW_PAUSE_BROWSE=on, otherwise it is a plain wait.
// Safety: only links / buttons of the SAME site are clicked, never anything that looks like login / sign-up / cart / share / download / a file / a video page,
// never a form submit (the only Enter is in a search box, with a search word from the list below); pop-up tabs are closed, dialogs are dismissed,
// downloads are cancelled, and every video / audio element is muted and paused.
// Switch off: FLOW_PAUSE_BROWSE=off (the laptop scripts set it to "on" unless it is already "off"). Only the typing: FLOW_PAUSE_TYPE=off.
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
let htype = null;
try { htype = require("./human_type"); } catch (e) { htype = null; } // human typing (search boxes)

const FALLBACK_SITES = [
  "https://unsplash.com/", "https://www.pexels.com/", "https://pixabay.com/", "https://www.behance.net/", "https://dribbble.com/",
  "https://www.artstation.com/", "https://www.deviantart.com/", "https://en.wikipedia.org/wiki/Special:Random", "https://en.wikipedia.org/wiki/Main_Page"
];

// Harmless things a person might look up on an art / photo / design site.
const SEARCH_WORDS = [
  "watercolor landscape", "minimalist poster", "sunset photography", "vintage illustration", "color palette ideas", "pencil sketch",
  "street photography", "nature wallpaper", "typography inspiration", "ancient architecture", "mountain lake", "abstract painting",
  "old map design", "botanical drawing", "city skyline night", "hand lettering", "ocean waves", "forest morning light"
];

function sitePool() {
  let list = [];
  try { list = require("./warm_sites").SITES.slice(); } catch (e) { list = []; }
  if (!list.length) list = FALLBACK_SITES.slice();
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = list[i]; list[i] = list[j]; list[j] = t; }
  return list;
}

// Runs inside the page: the REAL things a person could click on this screen - same-site links with a readable text (card titles, heading links,
// menu entries), image links with an alt text, and harmless "Show more / Next / tab" buttons. Visible, inside the window, not covered by anything.
function pickTargets() {
  const bad = /(log-?in|sign-?(in|up|out)|register|logout|log out|cart|checkout|subscribe|account|settings|delete|download|upload|donate|share|print|oauth|premium|pricing|join|buy|order|pay)/i;
  const file = /\.(zip|pdf|exe|dmg|apk|mp3|mp4|mov|avi|mkv|rar|7z|msi|iso|jpe?g|png|gif|webp|svg|csv|xlsx?|docx?|pptx?)(\?|#|$)/i;
  const media = /\/(watch|shorts|live|embed)\b/i;
  const safeButton = /^(show more|load more|see more|read more|view more|view all|see all|more|next|older|newer|expand|popular|latest|trending|new|top|featured|photos|images|illustrations|articles)$/i;
  const vw = window.innerWidth, vh = window.innerHeight;
  const out = [];
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const placed = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 14 || r.top < 60 || r.bottom > vh - 24 || r.left < 8 || r.right > vw - 8) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || cs.pointerEvents === "none") return null;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const top = document.elementFromPoint(cx, cy);
    if (!top || !(top === el || el.contains(top))) return null;
    return { x: cx, y: cy, w: r.width, h: r.height };
  };
  const links = document.querySelectorAll("a[href]");
  for (let i = 0; i < links.length && out.length < 60; i++) {
    const a = links[i];
    let u;
    try { u = new URL(a.href); } catch (e) { continue; }
    if (!/^https?:$/.test(u.protocol) || u.hostname !== location.hostname) continue;
    if (u.pathname === location.pathname && u.search === location.search) continue;
    if (a.hasAttribute("download")) continue;
    const t = a.getAttribute("target");
    if (t && t !== "_self") continue;
    const img = a.querySelector("img[alt]");
    const label = clean(a.innerText) || clean(a.getAttribute("aria-label")) || clean(a.getAttribute("title")) || (img ? clean(img.getAttribute("alt")) : "");
    if (label.length < 3) continue; // only things with a readable title / text, like a person would pick
    if (bad.test(u.pathname + u.search) || bad.test(label) || file.test(u.pathname) || media.test(u.pathname)) continue;
    const pos = placed(a);
    if (!pos) continue;
    const heading = !!(a.closest("h1,h2,h3,h4") || a.querySelector("h1,h2,h3,h4"));
    const inNav = !!a.closest("nav,header");
    out.push(Object.assign(pos, { label: label.slice(0, 50), kind: heading ? "title" : inNav ? "menu" : "link", prio: heading ? 3 : (clean(a.innerText) ? 2 : 1) }));
  }
  const btns = document.querySelectorAll('button,[role="button"],[role="tab"],summary');
  for (let i = 0; i < btns.length && out.length < 80; i++) {
    const b = btns[i];
    const label = clean(b.innerText || b.getAttribute("aria-label"));
    if (!safeButton.test(label) || bad.test(label)) continue;
    if (b.matches('[type="submit"]') || (b.tagName === "BUTTON" && b.getAttribute("type") !== "button" && b.closest("form"))) continue;
    if (b.disabled || b.getAttribute("aria-disabled") === "true") continue;
    const pos = placed(b);
    if (!pos) continue;
    out.push(Object.assign(pos, { label: label.slice(0, 40), kind: "button", prio: 2 }));
  }
  return out;
}

// Runs inside the page: a visible search box (not a login / sign-up form), or null.
function pickSearchBox() {
  const vw = window.innerWidth, vh = window.innerHeight;
  const sel = 'input[type="search"],input[name="q"],input[name="s"],input[name="search"],input[name="query"],input[name="keyword"],[role="searchbox"],input[placeholder*="search" i],input[aria-label*="search" i],input[placeholder*="find" i]';
  const els = document.querySelectorAll(sel);
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    const t = String(el.getAttribute("type") || "text").toLowerCase();
    if (el.tagName === "INPUT" && t !== "text" && t !== "search") continue;
    if (el.disabled || el.readOnly) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 80 || r.height < 16 || r.top < 0 || r.bottom > vh - 10 || r.left < 0 || r.right > vw) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || cs.pointerEvents === "none") continue;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const top = document.elementFromPoint(cx, cy);
    if (!top || !(top === el || el.contains(top))) continue;
    if (el.form && el.form.querySelector('input[type="password"]')) continue;
    return { x: cx, y: cy, w: r.width, h: r.height };
  }
  return null;
}

// Runs inside the page: the text blocks (headings, paragraphs, list items, captions) that are visible now, with their word counts.
function readBlocks() {
  const vh = window.innerHeight, vw = window.innerWidth;
  const out = [];
  const els = document.querySelectorAll("h1,h2,h3,p,li,figcaption,blockquote");
  for (let i = 0; i < els.length && out.length < 14; i++) {
    const el = els[i];
    const text = (el.innerText || "").replace(/\s+/g, " ").trim();
    if (text.length < 25) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 120 || r.height < 12 || r.top < 60 || r.bottom > vh - 20 || r.left < 0 || r.right > vw) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    out.push({ x: r.left, y: r.top, w: r.width, h: Math.min(r.height, 80), words: text.split(" ").length, tag: el.tagName });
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

// LOOK AT THE SCREEN: pick one to three visible text blocks (top to bottom), put the mouse on the start of the line, drift along it with small
// wobbles like an eye-follow, and stay as long as the text would take to read (about 0.2-0.3 s per word, between 1.5 and 9 s).
async function readScreen(page, until, stats) {
  let blocks = [];
  try { blocks = await page.evaluate(readBlocks); } catch (e) { return false; }
  if (!blocks || !blocks.length) { await sleep(Math.min(rand(800, 2000), until - Date.now())); return false; }
  blocks.sort((a, b) => a.y - b.y);
  const take = Math.min(blocks.length, 1 + Math.floor(Math.random() * 3));
  const start = Math.floor(Math.random() * Math.max(1, blocks.length - take + 1));
  for (let k = start; k < start + take && Date.now() < until; k++) {
    const b = blocks[k];
    const y = b.y + Math.min(b.h, 40) * rand(0.35, 0.65);
    await moveMouse(page, b.x + rand(8, Math.min(60, b.w * 0.2)), y);
    const along = 1 + Math.floor(Math.random() * 2);
    for (let j = 1; j <= along && Date.now() < until; j++) {
      await sleep(rand(250, 700));
      await moveMouse(page, b.x + b.w * Math.min(0.9, (j / (along + 0.6)) * rand(0.7, 1)), y + rand(-4, 4));
    }
    const readMs = Math.max(1500, Math.min(9000, b.words * rand(180, 300)));
    await sleep(Math.min(readMs, until - Date.now()));
    stats.reads++;
  }
  return true;
}

// A hand on the wheel: one or more bursts, each fast at the start and slowing down, a glance at what appeared after each burst; 15-20% of the
// scrolls go back up a little. Sometimes 1.5 to 5 screens in total ("long scroll").
async function longScroll(page, until, stats) {
  const v = await viewport(page);
  await moveMouse(page, rand(v.w * 0.25, v.w * 0.75), rand(v.h * 0.3, v.h * 0.75));
  const dir = Math.random() < 0.18 ? -1 : 1;
  let remaining = v.h * rand(1.5, 5) * (dir < 0 ? 0.5 : 1);
  while (remaining > 40 && Date.now() < until) {
    const burst = Math.min(remaining, rand(v.h * 0.35, v.h * 1.1));
    const steps = 6 + Math.floor(Math.random() * 8);
    for (let i = 0; i < steps && Date.now() < until; i++) {
      const slow = 1.5 - i / steps; // starts at 1.5x, ends at 0.5x of the average step
      await page.mouse.wheel(0, dir * (burst / steps) * slow + rand(-12, 12));
      await sleep(rand(30, 110) + i * 9);
    }
    remaining -= burst;
    await sleep(Math.min(rand(900, 3500), until - Date.now())); // glance at what appeared
  }
  stats.longScrolls++;
}

// A short scroll, or a key press (PageDown / Space / ArrowDown) the way keyboard users move through a page.
async function shortScroll(page, until, stats) {
  if (Math.random() < 0.25) {
    const keys = ["PageDown", "Space", "ArrowDown", "ArrowDown"];
    const n = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n && Date.now() < until; i++) {
      await page.keyboard.press(keys[Math.floor(Math.random() * keys.length)]).catch(() => {});
      await sleep(Math.min(rand(500, 1500), until - Date.now()));
    }
  } else {
    const v = await viewport(page);
    await moveMouse(page, rand(v.w * 0.25, v.w * 0.75), rand(v.h * 0.3, v.h * 0.75));
    const total = rand(200, 600) * (Math.random() < 0.15 ? -0.6 : 1);
    const steps = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < steps && Date.now() < until; i++) {
      await page.mouse.wheel(0, total / steps + rand(-20, 20));
      await sleep(rand(70, 220));
    }
  }
  stats.scrolls++;
}

// A few seconds on a page that just opened: read, scroll a little, read again, and usually leave it again with the browser's Back button.
async function lookAround(page, until, stats, before) {
  if (page.url() === before || Date.now() >= until) return;
  const lookUntil = Math.min(until, Date.now() + rand(9000, 22000));
  await readScreen(page, lookUntil, stats).catch(() => {});
  if (Date.now() < lookUntil) await shortScroll(page, lookUntil, stats).catch(() => {});
  if (Date.now() < lookUntil) await readScreen(page, lookUntil, stats).catch(() => {});
  if (Math.random() < 0.6 && until - Date.now() > 6000) {
    await page.goBack({ timeout: 8000, waitUntil: "domcontentloaded" }).catch(() => {});
    await sleep(Math.min(rand(800, 1800), until - Date.now()));
  }
}

// Clicks something REAL that was found on the screen (a card title, a heading link, a text link, a "Show more" style button): weighted towards
// titles, the mouse travels there on a curved path, adjusts a little, hovers, then clicks. A new page is looked at for a few seconds and
// usually left again with the browser's Back button. Returns true when something was clicked.
async function clickReal(page, until, stats) {
  let cands = [];
  try { cands = await page.evaluate(pickTargets); } catch (e) { return false; }
  if (!cands || !cands.length) return false;
  const pool = [];
  for (const c of cands) for (let i = 0; i < c.prio; i++) pool.push(c); // titles are picked more often than plain links
  const c = pool[Math.floor(Math.random() * pool.length)];
  const x = c.x + rand(-c.w * 0.25, c.w * 0.25);
  const y = c.y + rand(-c.h * 0.2, c.h * 0.2);
  await moveMouse(page, x + rand(-30, 30), y + rand(-12, 12)); // approach, then settle on the target
  await sleep(rand(150, 400));
  await moveMouse(page, x, y);
  await sleep(rand(350, 1100)); // hover, like deciding
  const before = page.url();
  await page.mouse.click(x, y, { delay: Math.round(rand(40, 120)) });
  stats.clicks++;
  stats.labels.push(c.kind + ": " + c.label);
  await page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {});
  await sleep(Math.min(rand(1200, 2500), until - Date.now()));
  await lookAround(page, until, stats, before);
  return true;
}

// TYPES a search: finds a visible search box, moves the mouse there on a curved path, clicks it and types a harmless art / design search with the
// human typing of human_type.js. Then, usually, Enter and a look at the results (often Back afterwards); sometimes it erases the text instead.
// Returns true when something was typed.
async function searchSite(page, until, stats) {
  if (!htype || (process.env.FLOW_PAUSE_TYPE || "").toLowerCase() === "off") return false;
  let box = null;
  try { box = await page.evaluate(pickSearchBox); } catch (e) { return false; }
  if (!box) return false;
  const query = SEARCH_WORDS[Math.floor(Math.random() * SEARCH_WORDS.length)];
  const x = box.x + rand(-box.w * 0.2, box.w * 0.2);
  const y = box.y + rand(-box.h * 0.15, box.h * 0.15);
  await moveMouse(page, x + rand(-25, 25), y + rand(-10, 10));
  await sleep(rand(150, 400));
  await moveMouse(page, x, y);
  await sleep(rand(300, 900));
  await page.mouse.click(x, y, { delay: Math.round(rand(40, 120)) });
  await sleep(rand(400, 1200));
  await htype.typeText(page, query, { typos: Math.random() < 0.4, maxTypos: 1, verify: false, log: false });
  stats.typed++;
  stats.labels.push("search: " + query);
  await sleep(Math.min(rand(500, 1600), Math.max(0, until - Date.now())));
  if (Math.random() < 0.75 && until - Date.now() > 8000) {
    const before = page.url();
    await page.keyboard.press("Enter");
    await page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {});
    await sleep(Math.min(rand(1500, 3000), Math.max(0, until - Date.now())));
    await lookAround(page, until, stats, before);
  } else {
    await page.keyboard.press("Control+A").catch(() => {}); // changed its mind
    await page.keyboard.press("Backspace").catch(() => {});
  }
  return true;
}

// Stays on the current page until `until`: first looks at it (reads the screen), then mixes long scrolls, short scrolls / keys, reading, small mouse
// drifts, pauses and - at most twice per page - a click on something real, and - at most once per page - a typed search.
async function dwell(page, until, stats) {
  let clicksHere = 0;
  let searchesHere = 0;
  await sleep(Math.min(rand(1500, 3500), until - Date.now()));
  try { await readScreen(page, until, stats); } catch (e) {}
  while (Date.now() < until) {
    const r = Math.random();
    try {
      if (r < 0.28) await longScroll(page, until, stats);
      else if (r < 0.50) await readScreen(page, until, stats);
      else if (r < 0.62) await shortScroll(page, until, stats);
      else if (r < 0.70) {
        const v = await viewport(page);
        await moveMouse(page, rand(v.w * 0.1, v.w * 0.9), rand(v.h * 0.15, v.h * 0.85));
        stats.moves++;
      } else if (r < 0.80 && clicksHere < 2 && until - Date.now() > 12000) {
        if (await clickReal(page, until, stats)) clicksHere++;
      } else if (r < 0.90 && searchesHere < 1 && until - Date.now() > 15000) {
        if (await searchSite(page, until, stats)) searchesHere++;
      } else await sleep(Math.min(rand(1500, 5000), until - Date.now()));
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
  const stats = { sites: 0, scrolls: 0, longScrolls: 0, reads: 0, clicks: 0, typed: 0, moves: 0, labels: [] };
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
      await dwell(page, Date.now() + Math.min(rand(30000, 75000), end - TAIL_MS - Date.now()), stats);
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
  console.log("Pause browsing: " + stats.sites + " site(s), " + stats.reads + " text read(s), " + stats.longScrolls + " long scroll(s), " + stats.scrolls +
    " short scroll(s)/key(s), " + stats.clicks + " click(s), " + stats.typed + " typed search(es), " + stats.moves + " mouse move(s) in " + Math.round((Date.now() - started) / 1000) +
    " s - back on the Flow tab (FLOW_PAUSE_BROWSE=off to switch off)");
  if (stats.labels && stats.labels.length) console.log("Pause browsing clicked / typed: " + stats.labels.slice(0, 8).join(" | "));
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
