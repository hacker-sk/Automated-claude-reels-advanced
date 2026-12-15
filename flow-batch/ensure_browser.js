// Makes sure the signed-in Flow browser is open BEFORE the batch starts (browser_mode live).
//
// Why: live mode attaches to the browser that Flow Manual Login left open on port 9333. After a reboot, a closed window or a crash that
// browser is gone. This script then starts it again by itself, from the SAME saved profile folder, so you only run Flow Manual Login again
// when Google really signed you out.
//
// It uses the REAL Google Chrome when it is installed (flow-batch/chrome-profile, ZAPI FLOW installed once from the Chrome Web Store by
// Flow Manual Login), otherwise Playwright's Chromium (flow-batch/profile, extension loaded from the folder). See chrome_path.js for why.
//
// DIRECT ENGINE (2026-12-14): when the image engine is "direct" (flow-batch/image_engine.txt says direct, or FLOW_ENGINE=direct) and the
// browser is Playwright's Chromium (Flow Cloud), the browser is started WITHOUT the ZAPI FLOW extension (--disable-extensions, no
// --load-extension), because the images are then made by typing into Flow's own prompt box (run_flow_direct.js) and an extension that is not
// used must not be in the browser at all. A browser that was already open is checked: if it runs an extension, this script stops.
// FLOW LAPTOP (2026-12-15): the long landscape LAPTOP job (long_landscape.yml, job flow) does the same in the real Chrome: it sets
// FLOW_ENGINE=direct and FLOW_NO_EXT=1, so Chrome is started with --disable-extensions although ZAPI FLOW stays installed in its profile
// (the extension check below is skipped then). Flow Batch Images and the Shorts laptop job do NOT set FLOW_NO_EXT, so they keep the
// extension exactly as before, and the next start of the browser by one of them brings the extension back.
//
// BACKGROUND MODE (FLOW_WINDOW, workflow input "window_mode", default hidden):
//   hidden  : the real Chrome is (re)started with its window placed far outside every monitor, so you never see it and can use the laptop
//             and your own Chrome normally. It is NOT headless (Flow's reCAPTCHA rejects headless and Playwright's Chromium) and NOT
//             minimized (Chrome stops painting minimized windows). Windows reports an off-screen window as "occluded" and Chrome then
//             throttles it, so these switches are also passed: CalculateNativeWinOcclusion off, --disable-backgrounding-occluded-windows,
//             --disable-renderer-backgrounding, --disable-background-timer-throttling. They only work at browser start, so an already open
//             browser is closed (normally, the profile is saved) and started again with them.
//   visible : the old behaviour - an already open browser is reused as it is and a new one opens in a normal window (use it to watch a run).
//
// Steps (the log says which one worked):
//   1. Port 9333 answers  -> (visible) the browser is already open, nothing is started. (hidden) it is closed and started again below.
//   2. Otherwise start it like manual_login.js does (own process, detached, saved profile).
//   3. Check that Flow opens your projects page and not the public /about page.
//   4. If it is signed out: put the cookies saved at the last login (session/cookies.json) back into the browser (session-only cookies get
//      a 30 day expiry so they survive the next close) and check again.
//   5. Still signed out: stop with "Session expired - run Flow Manual Login". That is the only time you sign in by hand again.
//   Chrome mode also checks that the ZAPI FLOW extension is installed, and tells the later steps its id (EXT_ID, through GITHUB_ENV).
//   When it is signed in, the cookies are saved again to session/cookies.json (newest copy) and the browser is LEFT OPEN.
//
// NOT proven on this laptop yet. If step 4 and 5 happen after every reboot, the session cannot survive a restart. If Chrome ignores the
// off-screen position the window simply shows up on screen (the log says so) - the batch still works, it is only visible.
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

const PW_DIR = path.join(__dirname, "pw-browsers");
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(PW_DIR)) process.env.PLAYWRIGHT_BROWSERS_PATH = PW_DIR;
const { chromium } = require("playwright");
const { findChrome, profileDir, extensionInstalled, CHROME_EXT_ID } = require("./chrome_path");

const CHROME = findChrome();
const PORT = parseInt(process.env.FLOW_LIVE_PORT || "9333", 10);
const PROFILE = profileDir(__dirname, CHROME);
const SESS_FILE = path.join(__dirname, "session", "cookies.json");
const EXT_DIR = path.resolve(__dirname, "extension", "zapi-flow");
const START_URL = "https://flow.google.com/";
const HIDDEN = (process.env.FLOW_WINDOW || "hidden").toLowerCase() !== "visible";
// Image engine (same switch as run_long_cloud.js): FLOW_ENGINE, else the word in image_engine.txt. "direct" = no extension in the browser.
const ENGINE = (() => {
  const e = String(process.env.FLOW_ENGINE || "").trim().toLowerCase();
  if (e) return e;
  try { return fs.readFileSync(path.join(__dirname, "image_engine.txt"), "utf8").trim().toLowerCase(); } catch (x) { return ""; }
})();
// Flow Cloud (Playwright Chromium): always without the extension in direct mode. Real Chrome (laptop): only when the job asks for it with
// FLOW_NO_EXT=1 (long landscape laptop job); every other laptop workflow keeps its extension.
const NO_EXT = ENGINE === "direct" && (!CHROME || process.env.FLOW_NO_EXT === "1");
const OFF = -12000; // far outside every monitor (not -32000: Windows uses that position for minimized windows)
const BG_FLAGS = [
  "--disable-features=CalculateNativeWinOcclusion",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-background-timer-throttling",
  "--window-position=" + OFF + "," + OFF
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(new Date().toISOString().slice(11, 19) + " " + m);
const isGoogle = (c) => /google\./.test((c && c.domain) || "");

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
async function portAnswers() {
  try { await getJson("http://127.0.0.1:" + PORT + "/json/version"); return true; } catch (e) { return false; }
}

// Opens Flow in a temporary tab. Signed out = sent to the public /about page or to the Google sign-in page.
async function signedIn(ctx) {
  let t = null;
  try {
    t = await ctx.newPage();
    await t.goto(START_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
    await sleep(8000);
    const u = new URL(t.url());
    return !/^\/about/.test(u.pathname) && u.hostname !== "accounts.google.com";
  } catch (e) {
    return false;
  } finally {
    try { if (t) await t.close(); } catch (e) {}
  }
}

function readSaved() {
  try {
    const list = JSON.parse(fs.readFileSync(SESS_FILE, "utf8"));
    return Array.isArray(list) ? list : [];
  } catch (e) { return []; }
}

// Cookies ready for ctx.addCookies. A cookie without an expiry (session cookie) would be dropped when the browser closes: it gets 30 days.
function forInjection(list) {
  const later = Math.floor(Date.now() / 1000) + 30 * 86400;
  const now = Math.floor(Date.now() / 1000);
  const out = [];
  for (const c of list) {
    if (!c || !c.name || !c.domain) continue;
    if (c.expires && c.expires > 0 && c.expires < now) continue; // really expired
    const o = { name: c.name, value: c.value, domain: c.domain, path: c.path || "/", secure: !!c.secure, httpOnly: !!c.httpOnly, expires: c.expires && c.expires > 0 ? c.expires : later };
    if (c.sameSite === "Strict" || c.sameSite === "Lax" || c.sameSite === "None") o.sameSite = c.sameSite;
    out.push(o);
  }
  return out;
}

async function closeBrowser(browser) {
  try { const s = await browser.newBrowserCDPSession(); await s.send("Browser.close"); } catch (e) {}
}

// Moves the browser window far outside every monitor over CDP (the start switch --window-position can be corrected by Chrome).
async function moveOffscreen(ctx) {
  try {
    const page = ctx.pages()[0];
    if (!page) { log("No tab to take the window from - window position left as it is."); return; }
    const s = await ctx.newCDPSession(page);
    const { windowId } = await s.send("Browser.getWindowForTarget");
    await s.send("Browser.setWindowBounds", { windowId, bounds: { left: OFF, top: OFF, width: 1440, height: 1020, windowState: "normal" } });
    const got = await s.send("Browser.getWindowBounds", { windowId });
    const b = got && got.bounds ? got.bounds : {};
    log("Window position now (" + b.left + ", " + b.top + ") " + (b.left <= -5000 ? "- off-screen, you will not see it." : "- Chrome kept it on screen (it works, it is just visible)."));
  } catch (e) {
    log("Could not move the window off-screen (" + String((e && e.message) || e).slice(0, 100) + ") - it stays where it opened.");
  }
}

(async () => {
  log(CHROME ? "Browser: the real Google Chrome (" + CHROME + "), profile " + PROFILE : "Browser: Playwright's Chromium (Google Chrome not found or FLOW_BROWSER=chromium), profile " + PROFILE);
  log("Window mode: " + (HIDDEN ? "hidden (off-screen, background flags on)" : "visible"));
  if (NO_EXT) log("Image engine: direct - the ZAPI FLOW extension will NOT be loaded in this browser.");
  let started = false;
  let open = await portAnswers();
  if (open && HIDDEN) {
    // The background switches only work when the browser starts, so a browser opened without them (for example by Flow Manual Login) is
    // closed the normal way (the profile is saved) and started again below.
    log("A browser is already open. Closing it once and starting it again with the background switches ...");
    try {
      const b = await chromium.connectOverCDP("http://127.0.0.1:" + PORT);
      await closeBrowser(b);
    } catch (e) {}
    for (let i = 0; i < 40 && (await portAnswers()); i++) await sleep(500);
    if (await portAnswers()) throw new Error("Could not close the browser that is already open on port " + PORT + ". Close its window by hand and run again (or use window_mode = visible).");
    await sleep(2500); // let Chrome release the profile folder
    open = false;
  }
  if (open) {
    log("The signed-in browser is already open (port " + PORT + ").");
  } else {
    if (!fs.existsSync(path.join(PROFILE, "Default"))) throw new Error("No saved browser profile on this laptop (" + PROFILE + "). Run the 'Flow Manual Login' workflow once and sign in.");
    const exe = CHROME || chromium.executablePath();
    if (!exe || !fs.existsSync(exe)) throw new Error("Browser not found (" + exe + "). Install Google Chrome, or run once inside flow-batch:  npx playwright install chromium");
    log("No browser is open (reboot, closed window or restart for hidden mode): starting it again from the saved profile.");
    const args = ["--user-data-dir=" + PROFILE, "--remote-debugging-port=" + PORT, "--no-first-run", "--no-default-browser-check", "--window-size=1440,1020"];
    if (HIDDEN) args.push(...BG_FLAGS);
    if (NO_EXT) {
      args.push("--disable-extensions"); // no extension of any kind in this browser (direct engine)
      log("Direct engine: started with --disable-extensions, the ZAPI FLOW extension is not loaded.");
    } else if (!CHROME) {
      if (fs.existsSync(path.join(EXT_DIR, "manifest.json"))) args.push("--disable-extensions-except=" + EXT_DIR, "--load-extension=" + EXT_DIR);
      else log("::warning::ZAPI Flow extension not found in " + EXT_DIR);
    }
    args.push(START_URL);
    // The browser must survive this job (the runner stops everything that carries RUNNER_TRACKING_ID) and must see the real home folder.
    const env = Object.assign({}, process.env);
    delete env.RUNNER_TRACKING_ID;
    const child = spawn(exe, args, { stdio: "ignore", detached: true, env });
    child.on("error", (e) => console.log("Could not start the browser:", e.message));
    const end = Date.now() + 40000;
    for (;;) {
      if (child.exitCode !== null) throw new Error("The browser closed straight away. Another browser may be using " + PROFILE + " - close it and run again.");
      if (await portAnswers()) break;
      if (Date.now() > end) throw new Error("The browser did not open its debugging port in 40 s.");
      await sleep(500);
    }
    child.unref();
    started = true;
  }

  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + PORT);
  let ctx = browser.contexts()[0];
  for (let i = 0; !ctx && i < 20; i++) { await sleep(500); ctx = browser.contexts()[0]; }
  if (!ctx) throw new Error("The browser has no default context.");
  await sleep(3000);
  if (HIDDEN) await moveOffscreen(ctx);

  let ok = await signedIn(ctx);
  if (ok) {
    log("Signed in: Flow opens your projects (" + (started ? "browser restarted from the saved profile - the session survived" : "browser was already open") + ").");
  } else {
    const saved = readSaved();
    if (!saved.length) {
      if (started) await closeBrowser(browser);
      throw new Error("Session expired - the browser is signed out and no saved cookies exist. Run the 'Flow Manual Login' workflow and sign in.");
    }
    log("Signed out in the profile. Putting the " + saved.length + " cookies saved at the last login back into the browser ...");
    const list = forInjection(saved);
    try { await ctx.addCookies(list); }
    catch (e) {
      let n = 0;
      for (const c of list) { try { await ctx.addCookies([c]); n++; } catch (e2) {} }
      log("Cookies added one by one: " + n + " of " + list.length);
    }
    ok = await signedIn(ctx);
    if (ok) {
      log("Signed in again with the saved cookies.");
    } else {
      if (started) await closeBrowser(browser);
      throw new Error("Session expired - Google no longer accepts the saved login. Run the 'Flow Manual Login' workflow and sign in by hand once.");
    }
  }

  if (CHROME && !NO_EXT) {
    if (!(await extensionInstalled(ctx, CHROME_EXT_ID))) {
      throw new Error("The ZAPI FLOW extension is not installed in this Chrome profile (" + PROFILE + "). Run the 'Flow Manual Login' workflow: it opens the Chrome Web Store page and waits while you click 'Add to Chrome'.");
    }
    log("ZAPI FLOW extension found in Chrome (id " + CHROME_EXT_ID + ").");
    // Later steps of this job: the batch uses this id (the Web Store id, not the id of an unpacked folder).
    try { if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, "EXT_ID=" + CHROME_EXT_ID + "\n"); } catch (e) {}
  }

  // Direct engine: make sure no extension runs in this browser. A browser started above carries --disable-extensions; one that was already
  // open (visible mode) could still have the extension, so it is checked and the run stops instead of going on with it.
  if (NO_EXT) {
    if (started) {
      log("Checked: this browser was started with --disable-extensions (direct engine).");
    } else {
      await sleep(2000);
      const running = ctx.serviceWorkers().map((w) => w.url()).filter((u) => /^chrome-extension:\/\//.test(u));
      if (running.length) throw new Error("Direct engine needs a browser WITHOUT the ZAPI FLOW extension, but the browser that is already open runs an extension (" + running[0].slice(0, 70) + "). Close that browser and run again.");
      log("Checked: no extension is running in the browser that was already open (direct engine).");
    }
  }

  // Keep the newest copy of the cookies for the next restart.
  try {
    const fresh = (await ctx.cookies()).filter(isGoogle);
    if (fresh.length) {
      fs.mkdirSync(path.dirname(SESS_FILE), { recursive: true });
      fs.writeFileSync(SESS_FILE, JSON.stringify(fresh));
      log("Saved " + fresh.length + " Google cookies to session/cookies.json");
    }
  } catch (e) {}
  log("The browser stays open for the batch.");
  process.exit(0); // the browser is its own process and keeps running
})().catch((e) => { console.error("::error::" + (e && e.message ? e.message : e)); process.exit(1); });
