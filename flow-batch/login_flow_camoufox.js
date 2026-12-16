// Runs login_flow.js in CAMOUFOX (stealth Firefox) instead of Chromium, so the saved login (session/cookies.json) is made in the same
// browser that the Flow Cloud job uses. login_flow.js itself is not changed: chromium.launch (Chrome channel first, bundled Chromium as the
// fallback) is replaced by a Camoufox launch; every page / context call of login_flow.js works the same on Firefox.
// The browser fingerprint is the SAME one the video jobs use (camoufox_fp.js, saved in session/camoufox-config.json), so Google sees one device.
// After a successful login the old browser profile (session/camoufox-profile) is removed: the job only puts session/cookies.json into the browser
// when the profile holds NO Google login, so an old (maybe expired) login inside the profile would hide the fresh cookies.
// Env: CAMOUFOX_HEADLESS = true | false | virtual (default: false when DISPLAY is set - the job runs under xvfb - else "virtual")
const fs = require("fs");
const path = require("path");
const { chromium, firefox } = require("playwright");
const { applyFingerprint } = require("./camoufox_fp");

const COOKIES = path.join(__dirname, "session", "cookies.json");
const PROFILE = process.env.CAMOUFOX_PROFILE || path.join(__dirname, "session", "camoufox-profile");
const STARTED = Date.now();

chromium.launch = async function () {
  const { launchOptions } = await import("camoufox-js");
  const h = String(process.env.CAMOUFOX_HEADLESS || "").toLowerCase();
  const headless = h === "true" || h === "1" ? true : h === "false" || h === "0" ? false : h === "virtual" ? "virtual" : process.env.DISPLAY ? false : "virtual";
  const lo = await launchOptions({ headless, locale: "en-US" });
  applyFingerprint(lo);
  console.log("Login: Camoufox browser (headless=" + headless + ")");
  return firefox.launch(lo);
};

process.on("exit", () => {
  try {
    if (fs.existsSync(COOKIES) && fs.statSync(COOKIES).mtimeMs >= STARTED) {
      fs.rmSync(PROFILE, { recursive: true, force: true });
      console.log("Login: fresh cookies saved - the old Camoufox profile was removed so the job starts from them");
    }
  } catch (e) {}
});

require("./login_flow.js");
