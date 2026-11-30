// One-time manual sign-in to Google Flow on THIS computer.
//
// Why: the automated login (login_flow.js) makes Google ask for extra checks (video selfie, phone) that a script cannot pass, and
// the session it saves is then rejected. Here YOU sign in by hand in a normal-looking browser window (no automation flags), finish any
// check Google asks for, and this script only reads the cookies afterwards and saves them to session/cookies.json, the file the batch uses.
//
// How it works: it starts the Playwright Chromium like a normal browser (same profile folder the batch uses: flow-batch/profile) with a
// local debugging port, waits until you are signed in and Flow is open, saves the Google cookies, then closes the window itself.
//
// Run it from the Flow Manual Login workflow, or by hand:  cd flow-batch  &&  node manual_login.js
// Do not run it while a batch or login workflow is running (they use the same profile folder).
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

// Use the browser the workflows installed inside the runner folder, unless PLAYWRIGHT_BROWSERS_PATH is already set.
const PW_DIR = path.join(__dirname, "pw-browsers");
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(PW_DIR)) process.env.PLAYWRIGHT_BROWSERS_PATH = PW_DIR;
const { chromium } = require("playwright");

const PROFILE = path.join(__dirname, "profile");
const SESS_DIR = path.join(__dirname, "session");
const SESS_FILE = path.join(SESS_DIR, "cookies.json");
const START_URL = process.env.FLOW_START_URL || "https://flow.google.com/";
const PORT = parseInt(process.env.MANUAL_LOGIN_PORT || "9333", 10);
const WAIT_MIN = Math.max(1, parseInt(process.env.MANUAL_LOGIN_WAIT_MIN || "15", 10) || 15);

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

async function waitForBrowser(child) {
  const end = Date.now() + 40000;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error("The browser closed straight away. Another Chromium may already be using the profile folder - close it (or stop any running workflow) and try again.");
    try { await getJson("http://127.0.0.1:" + PORT + "/json/version"); return; } catch (e) { await sleep(500); }
  }
  throw new Error("The browser did not open its debugging port in 40 s. Close any other Chromium that uses " + PROFILE + " and try again.");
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

(async () => {
  const exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) throw new Error("Chromium not found (" + exe + "). Run once inside flow-batch:  npx playwright install chromium");
  fs.mkdirSync(PROFILE, { recursive: true });

  log("Opening a browser window. Sign in to Google / Flow BY HAND in it.");
  log("If Google asks for a check (video selfie, phone, passkey), finish it. Wait until your Flow projects page is shown;");
  log("the window then closes by itself and the session is saved. You have " + WAIT_MIN + " minutes.");

  const child = spawn(exe, [
    "--user-data-dir=" + PROFILE,
    "--remote-debugging-port=" + PORT,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1280,900",
    START_URL
  ], { stdio: "ignore" });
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
  while (Date.now() < end && !closedByUser && !childGone) {
    await sleep(3000);
    const ctx = browser.contexts()[0];
    if (!ctx) continue;
    let cookies = [];
    try { cookies = await ctx.cookies(); } catch (e) { continue; }
    const urls = ctx.pages().map((p) => p.url());
    if (hasLoginCookie(cookies) && onSignedInFlowPage(urls)) {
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
      if (verified) { ok = true; break; }
      log("Signed-in check not passed yet - keep going in the window.");
    } else if (Date.now() - lastNote > 60000) {
      lastNote = Date.now();
      log("Waiting for you to finish signing in ... (" + Math.max(0, Math.round((end - Date.now()) / 60000)) + " min left)");
    }
  }

  if (!ok) {
    try { const s = await browser.newBrowserCDPSession(); await s.send("Browser.close"); } catch (e) {}
    await sleep(2000);
    try { child.kill(); } catch (e) {}
    throw new Error(closedByUser || childGone ? "The window was closed before sign-in finished. Nothing was saved." : "Time ran out before you were signed in to Flow. Nothing was saved.");
  }

  const ctx = browser.contexts()[0];
  const list = (await ctx.cookies()).filter(isGoogleCookie);
  fs.mkdirSync(SESS_DIR, { recursive: true });
  fs.writeFileSync(SESS_FILE, JSON.stringify(list));
  log("Signed in. Saved " + list.length + " Google cookies to session/cookies.json");

  // Close the window the polite way so the profile folder is written to disk, then make sure the process is gone.
  try { const s = await browser.newBrowserCDPSession(); await s.send("Browser.close"); } catch (e) {}
  for (let i = 0; i < 10 && !childGone; i++) await sleep(500);
  try { if (!childGone) child.kill(); } catch (e) {}
  log("Done. Now run Flow Batch Images (start with 3 prompts).");
  process.exit(0);
})().catch((e) => { console.error("::error::" + (e && e.message ? e.message : e)); process.exit(1); });
