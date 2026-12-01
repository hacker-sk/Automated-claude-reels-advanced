// One-time manual sign-in to Google Flow on THIS computer.
//
// Why: the automated login (login_flow.js) makes Google ask for extra checks (video selfie, phone) that a script cannot pass, and the
// session it saves is then rejected. Copies of a Google session (cookies.json, a secret, or the profile folder opened by a NEW browser) were
// rejected too - in every test the session only worked inside the browser that signed in. So this script now keeps THAT browser alive:
//
//   0. CLEAN START (default, MANUAL_LOGIN_CLEAN=0 to skip): the old browser profile (flow-batch/profile) and the old session/cookies.json
//      are deleted first, so no leftover of earlier failed logins (automated login, selfie check, rejected sessions) is carried along,
//      like the empty browser of a GitHub run.
//   1. It starts the Playwright Chromium like a normal browser (own process, flow-batch/profile, ZAPI Flow extension loaded) with a
//      local debugging port, and opens Flow.
//   2. YOU sign in by hand and finish any check Google asks for.
//   3. When Flow shows your projects, it saves the Google cookies (session/cookies.json) and LEAVES THE BROWSER OPEN, running on its own.
//      Flow Batch Images (browser mode "live") attaches to that same open browser, so it uses the real, living session.
//
// Do not close that browser window. A reboot or closing it ends the session: run this workflow again.
// Run it from the Flow Manual Login workflow, or by hand:  cd flow-batch  &&  node manual_login.js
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
const EXT_DIR = path.resolve(__dirname, "extension", "zapi-flow");
const START_URL = process.env.FLOW_START_URL || "https://flow.google.com/";
const PORT = parseInt(process.env.MANUAL_LOGIN_PORT || "9333", 10);
const WAIT_MIN = Math.max(1, parseInt(process.env.MANUAL_LOGIN_WAIT_MIN || "15", 10) || 15);
const CLEAN = String(process.env.MANUAL_LOGIN_CLEAN === undefined ? "1" : process.env.MANUAL_LOGIN_CLEAN).toLowerCase() !== "0"
  && String(process.env.MANUAL_LOGIN_CLEAN).toLowerCase() !== "false";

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
    if (child.exitCode !== null) throw new Error("The browser closed straight away. Another Chromium may already be using the profile folder - close it (or stop any running workflow) and try again.");
    if (await portAnswers()) return;
    await sleep(500);
  }
  throw new Error("The browser did not open its debugging port in 40 s. Close any other Chromium that uses " + PROFILE + " and try again.");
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

// Clean start: delete the old browser profile and the old saved cookies (retries: Windows may still hold files for a moment).
async function wipeOldSession() {
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      fs.rmSync(PROFILE, { recursive: true, force: true });
      try { fs.rmSync(SESS_FILE, { force: true }); } catch (e) {}
      log("Clean start: the old browser profile and the old saved cookies were deleted.");
      return;
    } catch (e) {
      if (attempt === 6) throw new Error("Could not delete the old browser profile (" + PROFILE + "): " + String((e && e.message) || e).slice(0, 120) + ". Close every Chromium window on the laptop and run again.");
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

(async () => {
  const exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) throw new Error("Chromium not found (" + exe + "). Run once inside flow-batch:  npx playwright install chromium");
  await closeOldBrowser();
  if (CLEAN) await wipeOldSession();
  else log("Clean start skipped (MANUAL_LOGIN_CLEAN=0): the old browser profile is kept.");
  fs.mkdirSync(PROFILE, { recursive: true });

  log("Opening a browser window. Sign in to Google / Flow BY HAND in it.");
  log("If Google asks for a check (video selfie, phone, passkey), finish it. Wait until your Flow projects page is shown.");
  log("The session is then saved and the browser STAYS OPEN on purpose - do not close it. You have " + WAIT_MIN + " minutes.");

  const args = [
    "--user-data-dir=" + PROFILE,
    "--remote-debugging-port=" + PORT,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1440,1020"
  ];
  if (fs.existsSync(path.join(EXT_DIR, "manifest.json"))) {
    args.push("--disable-extensions-except=" + EXT_DIR, "--load-extension=" + EXT_DIR);
    log("ZAPI Flow extension is loaded in this browser.");
  } else {
    log("::warning::ZAPI Flow extension not found in " + EXT_DIR + " - the batch needs it, run the extension download step first.");
  }
  args.push(START_URL);

  // The runner stops every process a job started when the job ends (it recognises them by RUNNER_TRACKING_ID). This browser must survive
  // the job, so that variable is not passed on.
  const env = Object.assign({}, process.env);
  delete env.RUNNER_TRACKING_ID;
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
  log("The browser stays open (do not close it). Flow Batch Images in mode 'live' now uses this same browser.");

  // Leave the browser running on its own and end this script (the connection just drops, nothing is closed).
  child.unref();
  process.exit(0);
})().catch((e) => { console.error("::error::" + (e && e.message ? e.message : e)); process.exit(1); });
