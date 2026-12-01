// Preloaded with:  node -r ./use_profile_session.js run_flow.js
//
// WHAT THE LOGS SHOWED: the Google session only works inside the browser that signed in. Every copy was rejected right after a good manual
// login: the saved cookies.json, a cookie secret, and the profile folder opened by a NEW browser. So the most reliable way is to NOT
// start a new browser:
//
// FLOW_LAUNCH (set by the workflow input "browser_mode"):
//   live       : (default of the workflow) attach over CDP to the browser that Flow Manual Login left open (port 9333, extension loaded,
//                signed in, same profile). No cookies are copied or cleared; the batch opens its own tabs in that browser and closes them
//                again when it ends, the browser itself stays open.
//   playwright : Playwright starts a new browser (no automation switch, real Windows home folder). Then the profile session is tried
//                first and the cookies (secret FLOW_COOKIES_B64, else session/cookies.json) second.
//   plain      : like playwright, but the browser is started like manual_login.js (own process, CDP) and saves downloads itself.
// FLOW_STEALTH=off : leave the Playwright launch options alone.   FLOW_USE_PROFILE=off : switch this whole file off.
//
// CHANGES (Dec 1, live/plain mode):
//  1. The extension id: run_flow.js took it from the FIRST service worker, which in an attached browser was YouTube's. liveAttach() now
//     finds the real ZAPI extension id and sets EXT_ID (which run_flow.js already honours).
//  2. The extension page's own security policy forbids unsafe-eval, so page.waitForFunction() on the extension tab failed. Every page that
//     opens a chrome-extension:// address now gets Page.setBypassCSP first (only those pages - the Flow tab is left alone).
//  3. "Open a project to continue": the extension page gets a tab.query patch that picks the Flow tab INSIDE a project.
//  4. DIAGNOSTIC (EXT_DIAG=off to skip): 3 s after the extension page opens, it logs "EXT-DIAG" lines and writes debug/ext-diag.json:
//     what chrome.tabs.query returns in that page, every open tab, the extension's manifest (permissions, content scripts), and the
//     lines of the extension's own scripts that mention tabs.query / sendMessage / "Open a project". This shows how the extension
//     decides that no project is open.
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const zlib = require("zlib");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { chromium } = require("playwright");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODE = (process.env.FLOW_LAUNCH || "playwright").toLowerCase();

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

// The browser must see the real Windows home folder (HOME/USERPROFILE are replaced by the workflow for the node process only).
function browserEnv() {
  const e = Object.assign({}, process.env);
  try {
    const h = os.userInfo().homedir;
    if (h) { e.HOME = h; e.USERPROFILE = h; }
  } catch (err) {}
  return e;
}

// Makes the browser save downloads into flow-batch/downloads without asking (used by the "plain" start).
function setDownloadPrefs(profileDir, dlDir) {
  try {
    fs.mkdirSync(dlDir, { recursive: true });
    const def = path.join(profileDir, "Default");
    fs.mkdirSync(def, { recursive: true });
    const f = path.join(def, "Preferences");
    let p = {};
    try { p = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) {}
    p.download = Object.assign({}, p.download, { default_directory: dlDir, prompt_for_download: false, directory_upgrade: true });
    p.savefile = Object.assign({}, p.savefile, { default_directory: dlDir });
    fs.writeFileSync(f, JSON.stringify(p));
  } catch (e) {
    console.log("Profile session: could not set the download folder in the profile:", String((e && e.message) || e).slice(0, 100));
  }
}

async function sendDownloadFolder(browser, dlDir) {
  try {
    fs.mkdirSync(dlDir, { recursive: true });
    const s = await browser.newBrowserCDPSession();
    await s.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dlDir });
  } catch (e) {
    console.log("Profile session: download folder not set over CDP:", String((e && e.message) || e).slice(0, 100));
  }
}

// Runs in the extension page before its own scripts. "The active tab of this window" (what the side panel asks for) becomes the Flow tab
// that is inside a project; with several, the newest. Without one, the first Flow tab (as run_flow.js already does).
const TAB_PICK_SOURCE = "(function(){try{" +
  "if(!(window.chrome&&chrome.tabs&&chrome.tabs.query)||chrome.tabs.__zpick)return;" +
  "var orig=chrome.tabs.query.bind(chrome.tabs);" +
  "var pick=function(r){var p=r.filter(function(t){return /\\/project\\//.test(t.url||'');});" +
  "if(!p.length)return r.slice(0,1);p.sort(function(a,b){return b.id-a.id;});return p.slice(0,1);};" +
  "chrome.tabs.query=function(q,cb){var w=q&&q.active&&q.currentWindow;" +
  "var qq=w?{url:['https://labs.google/fx/*','https://flow.google.com/*']}:q;" +
  "var pr=orig(qq).then(function(r){return w?pick(r):r;});" +
  "if(typeof cb==='function'){pr.then(cb);return;}return pr;};" +
  "chrome.tabs.__zpick=true;}catch(e){}})();";

// DIAGNOSTIC: what the extension page sees and how the extension's own code decides "Open a project". Never throws.
async function extensionDiagnostic(page) {
  if ((process.env.EXT_DIAG || "").toLowerCase() === "off") return;
  try {
    await sleep(3000);
    const d = await page.evaluate(async () => {
      const out = { url: location.href, patched: !!(window.chrome && chrome.tabs && chrome.tabs.__zpick) };
      try { out.activeQuery = (await chrome.tabs.query({ active: true, currentWindow: true })).map((t) => ({ id: t.id, url: String(t.url || "").slice(0, 110), active: t.active, windowId: t.windowId })); } catch (e) { out.activeQueryError = String(e && e.message); }
      try { out.allTabs = (await chrome.tabs.query({})).map((t) => ({ id: t.id, url: String(t.url || "").slice(0, 110), active: t.active, windowId: t.windowId })); } catch (e) { out.allTabsError = String(e && e.message); }
      try { const w = await chrome.windows.getAll(); out.windows = w.map((x) => ({ id: x.id, focused: x.focused, type: x.type, state: x.state })); } catch (e) {}
      try {
        const m = chrome.runtime.getManifest();
        out.manifest = { name: m.name, version: m.version, permissions: m.permissions, host_permissions: m.host_permissions, background: m.background, side_panel: m.side_panel, content_scripts: (m.content_scripts || []).map((c) => ({ matches: c.matches, js: c.js, run_at: c.run_at })) };
      } catch (e) {}
      // lines of the extension's own scripts that decide whether a project is open
      const lines = [];
      try {
        const files = new Set();
        const html = await (await fetch(location.href)).text();
        for (const m of html.matchAll(/src=["']([^"']+\.js)["']/g)) files.add(new URL(m[1], location.href).href);
        try { const bg = chrome.runtime.getManifest().background; if (bg && bg.service_worker) files.add(chrome.runtime.getURL(bg.service_worker)); } catch (e) {}
        const RE = /tabs\.query|tabs\.sendMessage|tabs\.get\b|Open a project|open a project|project\/|getCurrent|lastFocusedWindow|onActivated|onUpdated/;
        for (const f of files) {
          let t = "";
          try { t = await (await fetch(f)).text(); } catch (e) { continue; }
          const base = f.split("/").slice(-2).join("/");
          let found = 0;
          for (const ln of t.split(/\n|;/)) {
            if (RE.test(ln) && found < 14 && lines.length < 60) { lines.push(base + ": " + ln.trim().slice(0, 220)); found++; }
          }
        }
        out.files = [...files].map((f) => f.split("/").slice(-2).join("/"));
      } catch (e) { out.scanError = String(e && e.message); }
      out.codeLines = lines;
      return out;
    });
    try { fs.mkdirSync(path.join(__dirname, "debug"), { recursive: true }); fs.writeFileSync(path.join(__dirname, "debug", "ext-diag.json"), JSON.stringify(d, null, 2)); } catch (e) {}
    console.log("EXT-DIAG patched=" + d.patched + " | active-tab query -> " + JSON.stringify(d.activeQuery || d.activeQueryError));
    console.log("EXT-DIAG tabs -> " + JSON.stringify((d.allTabs || []).map((t) => t.id + ":" + (t.active ? "*" : "") + t.url.replace(/^https?:\/\//, "").slice(0, 60))));
    if (d.manifest) console.log("EXT-DIAG manifest -> " + JSON.stringify(d.manifest).slice(0, 900));
    (d.codeLines || []).slice(0, 40).forEach((l) => console.log("EXT-DIAG code | " + l));
  } catch (e) {
    console.log("EXT-DIAG failed:", String((e && e.message) || e).slice(0, 140));
  }
}

// Extension pages forbid unsafe-eval, and Playwright's waitForFunction needs it. Page.setBypassCSP is switched on for a page right before
// it goes to a chrome-extension:// address (it applies to the next navigation). The same moment the tab-pick script is registered.
// Never throws.
function prepareExtensionPages(ctx) {
  const wrap = (page) => {
    if (page.__cspWrapped) return;
    page.__cspWrapped = true;
    const realGoto = page.goto.bind(page);
    let done = false;
    page.goto = async function (url, opts) {
      let first = false;
      if (!done && /^chrome-extension:\/\//.test(String(url || ""))) {
        done = true;
        first = true;
        try {
          const s = await ctx.newCDPSession(page);
          await s.send("Page.setBypassCSP", { enabled: true });
          console.log("Profile session: extension page opened with the CSP bypass (needed for waitForFunction)");
          await s.send("Page.addScriptToEvaluateOnNewDocument", { source: TAB_PICK_SOURCE });
          console.log("Profile session: extension page will use the Flow tab that is inside a project");
        } catch (e) {
          console.log("Profile session: extension page setup incomplete:", String((e && e.message) || e).slice(0, 100));
        }
      }
      const res = await realGoto(url, opts);
      if (first && !/manifest\.json/.test(String(url))) await extensionDiagnostic(page);
      return res;
    };
  };
  ctx.pages().forEach(wrap);
  const realNewPage = ctx.newPage.bind(ctx);
  ctx.newPage = async function (...a) {
    const p = await realNewPage(...a);
    wrap(p);
    return p;
  };
  ctx.on("page", wrap);
}

// Extension id from a folder path, the way Chrome makes it for an unpacked extension (sha256 of the path, first 16 bytes, a-p letters).
function idFromPath(p) {
  const h = crypto.createHash("sha256").update(Buffer.from(p, "utf16le")).digest().slice(0, 16);
  return [...h].map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join("");
}

// Finds the id of the ZAPI Flow extension in the attached browser. 1) EXT_ID already set, 2) an extension target the browser lists
// (service worker or page, over /json/list and Target.getTargets), 3) the id Chrome would give the extension folder, checked by opening
// chrome-extension://<id>/manifest.json in a temporary tab. Returns { id, how } or null.
async function findExtensionId(port, browser, ctx) {
  const pre = (process.env.EXT_ID || "").trim();
  if (pre) return { id: pre, how: "EXT_ID variable" };
  const re = /^chrome-extension:\/\/([a-p]{32})\//;
  const mine = [];
  for (let i = 0; i < 6; i++) {
    try {
      const list = await getJson("http://127.0.0.1:" + port + "/json/list");
      for (const t of list) { const m = re.exec(t.url || ""); if (m) mine.push(m[1]); }
    } catch (e) {}
    try {
      const s = await browser.newBrowserCDPSession();
      const r = await s.send("Target.getTargets");
      for (const t of (r.targetInfos || [])) { const m = re.exec(t.url || ""); if (m) mine.push(m[1]); }
    } catch (e) {}
    if (mine.length) break;
    await sleep(500);
  }
  if (mine.length) {
    const uniq = [...new Set(mine)];
    if (uniq.length > 1) console.log("Profile session: several extensions are loaded (" + uniq.join(", ") + ") - taking the first");
    return { id: uniq[0], how: "browser target list" };
  }
  // The extension's service worker is asleep, so it is not listed: work the id out from the folder and check it.
  const extDir = path.resolve(__dirname, "extension", "zapi-flow");
  const variants = new Set([extDir, extDir.replace(/\//g, "\\")]);
  for (const v of [...variants]) { variants.add(v.charAt(0).toLowerCase() + v.slice(1)); variants.add(v.charAt(0).toUpperCase() + v.slice(1)); }
  let tmp = null;
  try {
    tmp = await ctx.newPage();
    for (const v of variants) {
      const id = idFromPath(v);
      try {
        const resp = await tmp.goto("chrome-extension://" + id + "/manifest.json", { waitUntil: "domcontentloaded", timeout: 5000 });
        if (resp && resp.ok()) return { id, how: "folder path (" + v + ")" };
      } catch (e) {}
    }
  } catch (e) {
  } finally { try { if (tmp) await tmp.close(); } catch (e) {} }
  return null;
}

// LIVE: attach to the browser Flow Manual Login left open.
async function liveAttach() {
  const port = parseInt(process.env.FLOW_LIVE_PORT || "9333", 10);
  try { await getJson("http://127.0.0.1:" + port + "/json/version"); }
  catch (e) { throw new Error("No signed-in browser is open on this laptop (port " + port + "). Run the 'Flow Manual Login' workflow, sign in, and leave that browser window open - then run this again."); }
  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  let ctx = browser.contexts()[0];
  for (let i = 0; !ctx && i < 20; i++) { await sleep(500); ctx = browser.contexts()[0]; }
  if (!ctx) throw new Error("The open browser has no default context.");
  const original = new Set(ctx.pages());
  const dlDir = path.join(__dirname, "downloads");
  await sendDownloadFolder(browser, dlDir);
  ctx.close = async function () {
    // Close only the tabs this run opened; the signed-in browser and its first tab stay.
    for (const p of ctx.pages()) { if (!original.has(p)) { try { await p.close(); } catch (e) {} } }
    try { await browser.close(); } catch (e) {}
  };
  console.log("Profile session: attached to the signed-in browser that Flow Manual Login left open (port " + port + "); downloads go to " + dlDir);
  try {
    const found = await findExtensionId(port, browser, ctx);
    if (found) {
      process.env.EXT_ID = found.id;
      console.log("Profile session: ZAPI Flow extension id " + found.id + " (from " + found.how + ")");
    } else {
      console.log("::warning::Profile session: could not find the ZAPI Flow extension in the open browser - was it started by Flow Manual Login with the extension loaded?");
    }
  } catch (e) {
    console.log("Profile session: extension id search failed:", String((e && e.message) || e).slice(0, 120));
  }
  prepareExtensionPages(ctx);
  return ctx;
}

// PLAIN: start the browser like manual_login.js does and connect to it.
async function plainLaunch(userDataDir, options) {
  const exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) throw new Error("Chromium not found (" + exe + "). Run once inside flow-batch:  npx playwright install chromium");
  const port = parseInt(process.env.FLOW_CDP_PORT || "9334", 10);
  const dlDir = path.join(__dirname, "downloads");
  setDownloadPrefs(userDataDir, dlDir);
  const extArgs = (options.args || []).filter((a) => /^--(load-extension|disable-extensions-except)=/.test(a));
  const vp = options.viewport || { width: 1440, height: 900 };
  const child = spawn(exe, [
    "--user-data-dir=" + userDataDir,
    "--remote-debugging-port=" + port,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=" + vp.width + "," + (vp.height + 120)
  ].concat(extArgs, ["about:blank"]), { stdio: "ignore", env: browserEnv() });
  child.on("error", (e) => console.log("Profile session: could not start the browser:", e.message));
  process.on("exit", () => { try { if (child.exitCode === null) child.kill(); } catch (e) {} });

  const end = Date.now() + 40000;
  for (;;) {
    if (child.exitCode !== null) throw new Error("The browser closed straight away. Another Chromium may be using flow-batch/profile - close it and run again.");
    try { await getJson("http://127.0.0.1:" + port + "/json/version"); break; } catch (e) {}
    if (Date.now() > end) throw new Error("The browser did not open its debugging port in 40 s.");
    await sleep(500);
  }
  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  let ctx = browser.contexts()[0];
  for (let i = 0; !ctx && i < 20; i++) { await sleep(500); ctx = browser.contexts()[0]; }
  if (!ctx) throw new Error("The browser has no default context.");
  await sendDownloadFolder(browser, dlDir);
  ctx.close = async function () {
    try { const s = await browser.newBrowserCDPSession(); await s.send("Browser.close"); } catch (e) {}
    for (let i = 0; i < 20 && child.exitCode === null; i++) await sleep(500);
    try { if (child.exitCode === null) child.kill(); } catch (e) {}
  };
  console.log("Profile session: browser started like manual login (own process, port " + port + "); downloads go to " + dlDir);
  try {
    const found = await findExtensionId(port, browser, ctx);
    if (found) { process.env.EXT_ID = found.id; console.log("Profile session: ZAPI Flow extension id " + found.id + " (from " + found.how + ")"); }
  } catch (e) {}
  prepareExtensionPages(ctx);
  return ctx;
}

if ((process.env.FLOW_USE_PROFILE || "").toLowerCase() !== "off") {
  // Cookies for a second attempt: only when a NEW browser is started (never in live mode, where no cookie is touched).
  try {
    if (MODE === "live") {
      delete process.env.FLOW_COOKIES_B64;
    } else if ((process.env.FLOW_COOKIES_B64 || "").trim()) {
      console.log("Profile session: using the FLOW_COOKIES_B64 secret as the second attempt");
    } else {
      const list = JSON.parse(fs.readFileSync(path.join(__dirname, "session", "cookies.json"), "utf8"));
      if (Array.isArray(list) && list.length) {
        process.env.FLOW_COOKIES_B64 = zlib.gzipSync(Buffer.from(JSON.stringify(list))).toString("base64");
        console.log("Profile session: " + list.length + " cookies from session/cookies.json kept as the second attempt");
      }
    }
  } catch (e) {
    console.log("Profile session: no cookies available for the second attempt:", String((e && e.message) || e).slice(0, 120));
  }

  const original = chromium.launchPersistentContext.bind(chromium);
  chromium.launchPersistentContext = async function (userDataDir, options, ...rest) {
    let opts = options || {};
    let ctx;
    if (MODE === "live") {
      ctx = await liveAttach();
    } else if (MODE === "plain") {
      ctx = await plainLaunch(userDataDir, opts);
    } else {
      if ((process.env.FLOW_STEALTH || "").toLowerCase() !== "off") {
        const ign = Array.isArray(opts.ignoreDefaultArgs) ? opts.ignoreDefaultArgs.slice() : [];
        if (ign.indexOf("--enable-automation") === -1) ign.push("--enable-automation");
        const args = (opts.args || []).slice();
        if (!args.some((a) => /disable-blink-features/.test(a))) args.push("--disable-blink-features=AutomationControlled");
        opts = Object.assign({}, opts, { ignoreDefaultArgs: ign, args, env: browserEnv() });
        console.log("Profile session: Playwright browser started without the automation switch, with the real Windows home folder");
      }
      ctx = await original(userDataDir, opts, ...rest);
    }
    try {
      const cs = (await ctx.cookies()).filter((c) => /google\./.test(c.domain || ""));
      const names = new Set(cs.map((c) => c.name));
      console.log("Profile session: the browser holds " + cs.length + " Google cookies | has SID: " + (names.has("SID") || names.has("__Secure-1PSID")) + " | has __Secure-1PSIDTS: " + names.has("__Secure-1PSIDTS"));
    } catch (e) {
      console.log("Profile session: could not read the browser cookies:", String((e && e.message) || e).slice(0, 100));
    }
    const realClear = ctx.clearCookies.bind(ctx);
    const realAdd = ctx.addCookies.bind(ctx);
    // live: never touch the cookies of the signed-in browser. Otherwise only the first attempt is left alone.
    let skipClear = MODE === "live" ? Infinity : 1;
    let skipAdd = MODE === "live" ? Infinity : 1;
    ctx.clearCookies = async function (...a) {
      if (skipClear > 0) {
        skipClear -= 1;
        console.log("Profile session: cookies of the signed-in browser kept (clearCookies skipped)");
        return;
      }
      return realClear(...a);
    };
    ctx.addCookies = async function (...a) {
      if (skipAdd > 0) {
        skipAdd -= 1;
        console.log("Profile session: no cookies injected (addCookies skipped)");
        return;
      }
      console.log("Profile session: second attempt injects the cookies");
      return realAdd(...a);
    };
    return ctx;
  };
  console.log("Profile session mode on | browser start: " + MODE + " (FLOW_LAUNCH=live|plain|playwright, FLOW_USE_PROFILE=off to disable)");
}
