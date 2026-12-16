// Runs login_flow.js in CAMOUFOX (stealth Firefox) instead of Chromium, so the saved login (session/cookies.json) is made in the same
// browser that the Flow Cloud job uses. login_flow.js itself is not changed: chromium.launch (Chrome channel first, bundled Chromium as the
// fallback) is replaced by a Camoufox launch; every page / context call of login_flow.js works the same on Firefox.
// The browser fingerprint is the SAME one the video jobs use (camoufox_fp.js, saved in session/camoufox-config.json), so Google sees one device.
// Env: CAMOUFOX_HEADLESS = true | false | virtual (default: false when DISPLAY is set - the job runs under xvfb - else "virtual")
//      FLOW_PROXY = proxy for the browser (set by phone_exit.sh: the phone's Tailscale exit node)
//      CAMOUFOX_TZ = IANA timezone of the phone (set by phone_exit.sh), same as camoufox_session.js. If refused, the browser starts without it.
const { chromium, firefox } = require("playwright");
const { applyFingerprint } = require("./camoufox_fp");

chromium.launch = async function () {
  const { launchOptions } = await import("camoufox-js");
  const h = String(process.env.CAMOUFOX_HEADLESS || "").toLowerCase();
  const headless = h === "true" || h === "1" ? true : h === "false" || h === "0" ? false : h === "virtual" ? "virtual" : process.env.DISPLAY ? false : "virtual";
  const copts = { headless, locale: "en-US" };
  const tz = String(process.env.CAMOUFOX_TZ || "").trim();
  let lo;
  let tzUsed = "";
  if (tz) {
    try { lo = await launchOptions(Object.assign({}, copts, { config: { timezone: tz } })); tzUsed = tz; }
    catch (e) { console.log("::warning::Login: the timezone " + tz + " was refused - the browser starts without it"); }
  }
  if (!lo) lo = await launchOptions(copts);
  applyFingerprint(lo);
  if (process.env.FLOW_PROXY) lo.proxy = { server: process.env.FLOW_PROXY };
  console.log("Login: Camoufox browser (headless=" + headless + ")" + (process.env.FLOW_PROXY ? " through the phone" : "") + (tzUsed ? " | browser timezone " + tzUsed : ""));
  return firefox.launch(lo);
};

require("./login_flow.js");
