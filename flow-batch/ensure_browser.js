// Makes sure the signed-in Flow browser is open BEFORE the batch starts (browser_mode live).
//
// Why: live mode attaches to the browser that Flow Manual Login left open on port 9333. After a reboot, a closed window or a crash that
// browser is gone. This script then starts it again by itself, from the SAME saved profile folder (flow-batch/profile, ZAPI extension
// loaded), so you only run Flow Manual Login again when Google really signed you out.
//
// Steps (the log says which one worked):
//   1. Port 9333 answers  -> the browser is already open. Nothing is started.
//   2. Otherwise start it like manual_login.js does (own process, detached, saved profile, extension).
//   3. Check that Flow opens your projects page and not the public /about page.
//   4. If it is signed out: put the cookies saved at the last login (session/cookies.json) back into the browser (session-only cookies get
//      a 30 day expiry so they survive the next close) and check again.
//   5. Still signed out: stop with "Session expired - run Flow Manual Login". That is the only time you sign in by hand again.
//   When it is signed in, the cookies are saved again to session/cookies.json (newest copy) and the browser is LEFT OPEN.
//
// NOT proven on this laptop yet: earlier tests showed Google rejecting sessions opened in a new browser. If step 4 and 5 happen after every
// reboot, the session cannot survive a restart and the manual login is needed after each reboot.
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

const PW_DIR = path.join(__dirname, "pw-browsers");
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(PW_DIR)) process.env.PLAYWRIGHT_BROWSERS_PATH = PW_DIR;
const { chromium } = require("playwright");

const PORT = parseInt(process.env.FLOW_LIVE_PORT || "9333", 10);
const PROFILE = path.join(__dirname, "profile");
const SESS_FILE = path.join(__dirname, "session", "cookies.json");
const EXT_DIR = path.resolve(__dirname, "extension", "zapi-flow");
const START_URL = "https://flow.google.com/";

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

(async () => {
  let started = false;
  if (await portAnswers()) {
    log("The signed-in browser is already open (port " + PORT + ").");
  } else {
    if (!fs.existsSync(path.join(PROFILE, "Default"))) throw new Error("No saved browser profile on this laptop. Run the 'Flow Manual Login' workflow once and sign in.");
    const exe = chromium.executablePath();
    if (!exe || !fs.existsSync(exe)) throw new Error("Chromium not found (" + exe + "). Run once inside flow-batch:  npx playwright install chromium");
    log("No browser is open (reboot or closed window): starting it again from the saved profile.");
    const args = ["--user-data-dir=" + PROFILE, "--remote-debugging-port=" + PORT, "--no-first-run", "--no-default-browser-check", "--window-size=1440,1020"];
    if (fs.existsSync(path.join(EXT_DIR, "manifest.json"))) {
      args.push("--disable-extensions-except=" + EXT_DIR, "--load-extension=" + EXT_DIR);
    } else {
      log("::warning::ZAPI Flow extension not found in " + EXT_DIR);
    }
    args.push(START_URL);
    // The browser must survive this job (the runner stops everything that carries RUNNER_TRACKING_ID) and must see the real home folder.
    const env = Object.assign({}, process.env);
    delete env.RUNNER_TRACKING_ID;
    const child = spawn(exe, args, { stdio: "ignore", detached: true, env });
    child.on("error", (e) => console.log("Could not start the browser:", e.message));
    const end = Date.now() + 40000;
    for (;;) {
      if (child.exitCode !== null) throw new Error("The browser closed straight away. Another Chromium may be using flow-batch/profile - close it and run again.");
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
