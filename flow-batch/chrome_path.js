// Finds the REAL Google Chrome on this computer (used by manual_login.js and ensure_browser.js).
//
// Why: Flow checks every generation with reCAPTCHA. With Playwright's own Chromium the images came back as "Sorry, this image failed to
// generate" (not charged) - the known reCAPTCHA rejection. People who run Flow automation successfully use the genuine Chrome with a normal
// persistent profile folder and a remote debugging port, and attach to it. A genuine Chrome also keeps and renews the Google session by
// itself across restarts.
//
// Real Chrome (version 137 and newer) ignores --load-extension, so the ZAPI FLOW extension is installed ONCE by hand from the Chrome Web
// Store into the Chrome profile folder (manual_login.js opens the page and waits for it). It then stays in that profile.
//
// FLOW_BROWSER=chromium : use Playwright's Chromium and the old profile folder instead.   FLOW_CHROME_PATH=<full path of chrome.exe> : pick one.
const fs = require("fs");
const path = require("path");

const CHROME_EXT_ID = "debadkiomlbdambamdpdlgdkgnedcjil"; // ZAPI FLOW in the Chrome Web Store
const STORE_URL = "https://chromewebstore.google.com/detail/" + CHROME_EXT_ID;

function findChrome() {
  if ((process.env.FLOW_BROWSER || "").toLowerCase() === "chromium") return null;
  const fromEnv = (process.env.FLOW_CHROME_PATH || "").trim();
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const list = [];
  for (const k of ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"]) {
    if (process.env[k]) list.push(path.join(process.env[k], "Google", "Chrome", "Application", "chrome.exe"));
  }
  list.push("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome", "/opt/google/chrome/chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  for (const c of list) { try { if (fs.existsSync(c)) return c; } catch (e) {} }
  return null;
}

// The profile folder: its own folder for real Chrome (the extension and the login live in it), the old one for Playwright's Chromium.
function profileDir(base, chromePath) {
  return path.join(base, chromePath ? "chrome-profile" : "profile");
}

// Is the ZAPI FLOW extension installed in this browser? (a Chrome that does not have it blocks the address)
async function extensionInstalled(ctx, id) {
  let t = null;
  try {
    t = await ctx.newPage();
    const r = await t.goto("chrome-extension://" + (id || CHROME_EXT_ID) + "/manifest.json", { waitUntil: "domcontentloaded", timeout: 8000 });
    return !!(r && r.ok());
  } catch (e) {
    return false;
  } finally {
    try { if (t) await t.close(); } catch (e) {}
  }
}

module.exports = { findChrome, profileDir, extensionInstalled, CHROME_EXT_ID, STORE_URL };
