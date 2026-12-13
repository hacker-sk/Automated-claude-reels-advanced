// One-time manual sign-in to Google Flow on THIS computer, in the REAL Google Chrome (falls back to Playwright's Chromium when Chrome is not
// installed or FLOW_BROWSER=chromium).
//
// Why real Chrome: Flow checks every generation with reCAPTCHA. In Playwright's Chromium the images failed with "Sorry, this image failed to
// generate" (not charged) - the known reCAPTCHA rejection - and the Google session was rejected whenever it was copied or reopened. People who
// run Flow automation successfully attach to a genuine Chrome with a normal profile folder and a debugging port. See chrome_path.js.
//
//   1. It starts Chrome like a normal browser (own process, flow-batch/chrome-profile, local debugging port) and opens Flow.
//   2. Sign-in: when the repository secrets FLOW_GOOGLE_EMAIL and FLOW_GOOGLE_PASSWORD are set, the Gmail address and the password are TYPED
//      AUTOMATICALLY on Google's own sign-in page (accounts.google.com only, each step at most twice so a wrong password can never lock the
//      account). YOU only finish whatever Google asks for on top (phone prompt, code, video selfie, passkey). Without the secrets, or with
//      MANUAL_LOGIN_AUTOFILL=off, you sign in completely by hand as before.
//   3. FIRST TIME ONLY: Chrome 137+ ignores --load-extension, so this script opens the ZAPI FLOW page of the Chrome Web Store in a tab and
//      waits until you have clicked "Add to Chrome". The extension then stays in the profile folder for good.
//   4. When Flow shows your projects (and the extension is there) it saves the Google cookies (session/cookies.json) and LEAVES THE BROWSER
//      OPEN, running on its own. The signed-in session lives in the Chrome profile folder (flow-batch/chrome-profile), so Flow Batch Images and
//      the Long Landscape Video flow step (browser mode "live") attach to that same browser; if it was closed or the laptop was restarted,
//      ensure_browser.js opens Chrome again from the same profile folder and you are still signed in.
//
// The profile folder is KEPT on purpose in Chrome mode (it holds the extension and the login). MANUAL_LOGIN_CLEAN=1 wipes it for a fresh start
// (Playwright Chromium mode wipes by default, MANUAL_LOGIN_CLEAN=0 keeps it).
// Run it from the Flow Manual Login workflow, or by hand:  cd flow-batch  &&  node manual_login.js
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

// Use the browser the workflows installed inside the runner folder, unless PLAYWRIGHT_BROWSERS_PATH is already set.
const PW_DIR = path.join(__dirname, "pw-browsers");
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(PW_DIR)) process.env.PLAYWRIGHT_BROWSERS_PATH = PW_DIR;
const { chromium } = require("playwright");
const { findChrome, profileDir, extensionInstalled, CHROME_EXT_ID, STORE_URL } = require("./chrome_path");

const CHROME = findChrome();
const PROFILE = profileDir(__dirname, CHROME);
const SESS_DIR = path.join(__dirname, "session");
const SESS_FILE = path.join(SESS_DIR, "cookies.json");
const EXT_DIR = path.resolve(__dirname, "extension", "zapi-flow");
const START_URL = process.env.FLOW_START_URL || "https://flow.google.com/";
const PORT = parseInt(process.env.MANUAL_LOGIN_PORT || "9333", 10);
const WAIT_MIN = Math.max(1, parseInt(process.env.MANUAL_LOGIN_WAIT_MIN || "15", 10) || 15);
// Chrome mode keeps the profile unless MANUAL_LOGIN_CLEAN=1; Chromium mode wipes unless MANUAL_LOGIN_CLEAN=0.
const cleanVar = String(process.env.MANUAL_LOGIN_CLEAN === undefined ? "" : process.env.MANUAL_LOGIN_CLEAN).toLowerCase();
const CLEAN = CHROME ? (cleanVar === "1" || cleanVar === "true") : !(cleanVar === "0" || cleanVar === "false");

// Automatic typing of the Gmail address and the password (both come from repository secrets, never from a file).
const EMAIL = String(process.env.FLOW_GOOGLE_EMAIL || "").trim();
const PASSWORD = String(process.env.FLOW_GOOGLE_PASSWORD || "");
const AUTOFILL = !!(EMAIL && PASSWORD) && !/^(0|off|false|no)$/i.test(String(process.env.MANUAL_LOGIN_AUTOFILL || ""));
const fillCount = { email: 0, password: 0 };   // each step is tried at most twice

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (m) => console.log(stamp() + " " + m);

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

async function waitForBrowser(child) {
  const end = Date.now() + 40000;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error("The browser closed straight away. Another browser may already be using the profile folder - close it (or stop any running workflow) and try again.");
    if (await portAnswers()) return;
    await sleep(500);
  }
  throw new Error("The browser did not open its debugging port in 40 s. Close any other browser that uses " + PROFILE + " and try again.");
}

// A browser left open by an earlier manual login holds the profile folder: close it first.
async function closeOldBrowser() {
  if (!(await portAnswers())) return;
  log("An earlier manual-login browser is still open - closing it first.");
  try {
    const old = await chromium.connectOverCDP("http://127.0.0.1:" + PORT);
    const s = await old.newBrowserCDPSession();
    await s.send("Browser.close");
  } catch (e) {}
  for (let i = 0; i < 30 && (await portAnswers()); i++) await sleep(500);
  await sleep(2000);
}

// Clean start: delete the browser profile and the old saved cookies (retries: Windows may still hold files for a moment).
async function wipeOldSession() {
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      fs.rmSync(PROFILE, { recursive: true, force: true });
      try { fs.rmSync(SESS_FILE, { force: true }); } catch (e) {}
      log("Clean start: the old browser profile and the old saved cookies were deleted.");
      return;
    } catch (e) {
      if (attempt === 6) throw new Error("Could not delete the old browser profile (" + PROFILE + "): " + String((e && e.message) || e).slice(0, 120) + ". Close every browser window on the laptop and run again.");
      await sleep(1500);
    }
  }
}

const isGoogleCookie = (c) => /google\./.test((c && c.domain) || "");
const hasLoginCookie = (list) => list.some((c) => (c.name === "SID" || c.name === "__Secure-1PSID") && isGoogleCookie(c));
function onSignedInFlowPage(urls) {
  return urls.some((u) => {
    try {
      const x = new URL(u);
      return /^(flow\.google\.com|labs\.google)$/.test(x.hostname) && !/^\/about/.test(x.pathname);
    } catch (e) { return false; }
  });
}

// Types the Gmail address and the password on Google's own sign-in page. Only the page host accounts.google.com is ever touched, each
// step is tried at most twice (a wrong password is not retried again and again), and nothing secret is written to the log.
async function autoFill(ctx) {
  if (!AUTOFILL) return;
  for (const page of ctx.pages()) {
    let host = "";
    try { host = new URL(page.url()).hostname; } catch (e) { continue; }
    if (host !== "accounts.google.com") continue;
    try {
      const em = page.locator('input[type="email"]#identifierId, input[type="email"][name="identifier"]').first();
      if (fillCount.email < 2 && (await em.isVisible().catch(() => false))) {
        fillCount.email++;
        log("Typing the Gmail address on the Google sign-in page ...");
        await em.click();
        await page.keyboard.type(EMAIL, { delay: 60 + Math.floor(Math.random() * 60) });
        await sleep(700);
        await page.keyboard.press("Enter");
        await sleep(4000);
        continue;
      }
      const pw = page.locator('input[type="password"][name="Passwd"], input[type="password"][name="password"]').first();
      if (fillCount.password < 2 && (await pw.isVisible().catch(() => false))) {
        fillCount.password++;
        log("Typing the password on the Google sign-in page ...");
        await pw.click();
        await page.keyboard.type(PASSWORD, { delay: 60 + Math.floor(Math.random() * 60) });
        await sleep(700);
        await page.keyboard.press("Enter");
        await sleep(4000);
        log("Password sent. If Google now asks for a check (phone prompt, code, selfie), finish it in the window.");
      }
    } catch (e) {}
  }
}

(async () => {
  const exe = CHROME || chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) throw new Error("No browser found (" + exe + "). Install Google Chrome, or run once inside flow-batch:  npx playwright install chromium");
  log(CHROME ? "Using the real Google Chrome: " + CHROME : "Google Chrome not found (or FLOW_BROWSER=chromium): using Playwright's Chromium. Flow may reject its generations (reCAPTCHA).");
  await closeOldBrowser();
  if (CLEAN) await wipeOldSession();
  else log("Profile folder kept (" + PROFILE + ").");
  fs.mkdirSync(PROFILE, { recursive: true });

  if (AUTOFILL) {
    log("Opening a browser window. The Gmail address and password are typed automatically; YOU only finish any check Google asks for (phone prompt, code, video selfie, passkey).");
  } else {
    log("Opening a browser window. Sign in to Google / Flow BY HAND in it (no FLOW_GOOGLE_EMAIL / FLOW_GOOGLE_PASSWORD secrets, or MANUAL_LOGIN_AUTOFILL is off).");
    log("If Google asks for a check (video selfie, phone, passkey), finish it. Wait until your Flow projects page is shown.");
  }
  log("The session is then saved and the browser STAYS OPEN on purpose - do not close it. You have " + WAIT_MIN + " minutes.");

  const args = [
    "--user-data-dir=" + PROFILE,
    "--remote-debugging-port=" + PORT,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1440,1020"
  ];
  if (!CHROME) {
    if (fs.existsSync(path.join(EXT_DIR, "manifest.json"))) {
      args.push("--disable-extensions-except=" + EXT_DIR, "--load-extension=" + EXT_DIR);
      log("ZAPI Flow extension is loaded in this browser.");
    } else {
      log("::warning::ZAPI Flow extension not found in " + EXT_DIR + " - the batch needs it, run the extension download step first.");
    }
  }
  args.push(START_URL);

  // The runner stops every process a job started when the job ends (it recognises them by RUNNER_TRACKING_ID). This browser must survive
  // the job, so that variable is not passed on. The Google credentials are not passed on either: the browser has no use for them.
  const env = Object.assign({}, process.env);
  delete env.RUNNER_TRACKING_ID;
  delete env.FLOW_GOOGLE_EMAIL;
  delete env.FLOW_GOOGLE_PASSWORD;
  const child = spawn(exe, args, { stdio: "ignore", detached: true, env });
  let childGone = false;
  child.on("exit", () => { childGone = true; });
  child.on("error", (e) => { childGone = true; console.error("Could not start the browser:", e.message); });

  await waitForBrowser(child);
  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + PORT);
  let closedByUser = false;
  browser.on("disconnected", () => { closedByUser = true; });

  const end = Date.now() + WAIT_MIN * 60000;
  let ok = false;
  let lastNote = 0;
  let signedVerified = false;
  let storeOpened = false;
  let lastExtCheck = 0;
  while (Date.now() < end && !closedByUser && !childGone) {
    await sleep(3000);
    const ctx = browser.contexts()[0];
    if (!ctx) continue;
    if (!signedVerified) await autoFill(ctx);
    let cookies = [];
    try { cookies = await ctx.cookies(); } catch (e) { continue; }
    const urls = ctx.pages().map((p) => p.url());
    if (!signedVerified && hasLoginCookie(cookies) && onSignedInFlowPage(urls)) {
      // Double check in a fresh tab: a signed-out visitor is sent to the public /about page.
      await sleep(6000);
      let verified = false;
      try {
        const t = await ctx.newPage();
        await t.goto(START_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
        await sleep(8000);
        verified = !/^\/about/.test(new URL(t.url()).pathname) && t.url().indexOf("accounts.google.com") === -1;
        await t.close().catch(() => {});
      } catch (e) { verified = false; }
      if (verified) signedVerified = true;
      else log("Signed-in check not passed yet - keep going in the window.");
    }
    if (signedVerified) {
      if (CHROME && Date.now() - lastExtCheck > 8000) {
        lastExtCheck = Date.now();
        if (!(await extensionInstalled(ctx, CHROME_EXT_ID))) {
          if (!storeOpened) {
            storeOpened = true;
            try {
              const sp = await ctx.newPage();
              await sp.goto(STORE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
            } catch (e) {}
            log("Signed in. Now install the ZAPI FLOW extension in this Chrome window: on the Chrome Web Store tab that opened click 'Add to Chrome', then 'Add extension'. Waiting for it ...");
          } else if (Date.now() - lastNote > 60000) {
            lastNote = Date.now();
            log("Waiting for the ZAPI FLOW extension to be installed (Add to Chrome) ... (" + Math.max(0, Math.round((end - Date.now()) / 60000)) + " min left)");
          }
          continue;
        }
        log("ZAPI FLOW extension is installed in this Chrome.");
        ok = true;
        break;
      }
      if (!CHROME) { ok = true; break; }
    } else if (Date.now() - lastNote > 60000) {
      lastNote = Date.now();
      log("Waiting for you to finish signing in ... (" + Math.max(0, Math.round((end - Date.now()) / 60000)) + " min left)");
    }
  }

  if (!ok) {
    try { const s = await browser.newBrowserCDPSession(); await s.send("Browser.close"); } catch (e) {}
    await sleep(2000);
    try { child.kill(); } catch (e) {}
    throw new Error(closedByUser || childGone ? "The window was closed before sign-in finished. Nothing was saved." : "Time ran out before you were signed in to Flow" + (CHROME ? " and the extension was installed" : "") + ". Nothing was saved.");
  }

  const ctx = browser.contexts()[0];
  const list = (await ctx.cookies()).filter(isGoogleCookie);
  fs.mkdirSync(SESS_DIR, { recursive: true });
  fs.writeFileSync(SESS_FILE, JSON.stringify(list));
  log("Signed in. Saved " + list.length + " Google cookies to session/cookies.json");
  log("The browser stays open (do not close it). Flow Batch Images and the Long Landscape Video flow step now use this same browser.");

  // Leave the browser running on its own and end this script (the connection just drops, nothing is closed).
  child.unref();
  process.exit(0);
})().catch((e) => { console.error("::error::" + (e && e.message ? e.message : e)); process.exit(1); });
