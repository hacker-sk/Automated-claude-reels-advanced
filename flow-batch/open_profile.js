// Test only: opens the saved browser profile (flow-batch/profile) in a PLAIN browser window - no debugging port, no extension, no
// automation - and leaves it open. Look at the window: is Flow signed in (your projects) or is it on the public /about page?
// Used by the "Flow Open Profile Test" workflow to find out whether the signed-in profile survives a normal close and reopen.
// It first closes the manual-login browser (port 9333) if that one still holds the profile.
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

const PW_DIR = path.join(__dirname, "pw-browsers");
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(PW_DIR)) process.env.PLAYWRIGHT_BROWSERS_PATH = PW_DIR;
const { chromium } = require("playwright");

const PROFILE = path.join(__dirname, "profile");
const PORT = parseInt(process.env.MANUAL_LOGIN_PORT || "9333", 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function alive() {
  return new Promise((resolve) => {
    const req = http.get("http://127.0.0.1:" + PORT + "/json/version", { timeout: 2000 }, (res) => { res.resume(); resolve(true); });
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.on("error", () => resolve(false));
  });
}

(async () => {
  const exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) throw new Error("Chromium not found (" + exe + ").");
  if (!fs.existsSync(PROFILE)) throw new Error("There is no browser profile yet. Run 'Flow Manual Login' first.");
  if (await alive()) {
    console.log("The manual-login browser is still open - closing it normally first (this is the 'close and reopen' part of the test).");
    try {
      const b = await chromium.connectOverCDP("http://127.0.0.1:" + PORT);
      const s = await b.newBrowserCDPSession();
      await s.send("Browser.close");
    } catch (e) {}
    for (let i = 0; i < 30 && (await alive()); i++) await sleep(500);
    await sleep(3000);
  }
  const env = Object.assign({}, process.env);
  delete env.RUNNER_TRACKING_ID;
  const child = spawn(exe, ["--user-data-dir=" + PROFILE, "--no-first-run", "--no-default-browser-check", "https://flow.google.com/"], { stdio: "ignore", detached: true, env });
  child.unref();
  console.log("A plain browser window was opened with the saved profile. Look at it on the laptop: are you signed in to Flow (your projects), or is it on the public Flow page (/about)?");
  process.exit(0);
})().catch((e) => { console.error("::error::" + (e && e.message ? e.message : e)); process.exit(1); });
