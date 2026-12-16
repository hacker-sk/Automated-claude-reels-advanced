// Keeps the Camoufox "device" the same from run to run, so the saved Google login is used by the same browser that made it.
//
// Camoufox invents a new random fingerprint (user agent, screen, fonts, WebGL, ...) at every launch. Google ties a login to the device that made
// it, so cookies carried into a "new" device are what gets flagged. The fingerprint is handed to the browser through CAMOU_CONFIG_* environment
// variables; the FIRST launch saves them to session/camoufox-config.json (inside the session folder, so the existing session cache carries the file
// from the login job to the video jobs and from run to run) and every later launch puts the saved ones back.
//
// applyFingerprint(lo) changes lo.env in place (lo = the object returned by camoufox-js launchOptions). It never throws.
const fs = require("fs");
const path = require("path");
require("./goto_retry"); // Flow page loads are retried when the connection stalls

const FILE = path.join(__dirname, "session", "camoufox-config.json");
const isCfg = (k) => /^CAMOU_CONFIG_\d+$/.test(k);

function applyFingerprint(lo) {
  try {
    if (String(process.env.CAMOUFOX_KEEP_FINGERPRINT || "1") === "0") return "off";
    lo.env = lo.env || {};
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) {}
    if (saved && saved.env && Object.keys(saved.env).some(isCfg)) {
      for (const k of Object.keys(lo.env)) if (isCfg(k)) delete lo.env[k];
      Object.assign(lo.env, saved.env);
      console.log("Camoufox: the saved browser fingerprint is used again (made " + (saved.at || "earlier") + ")");
      return "restored";
    }
    const env = {};
    for (const k of Object.keys(lo.env)) if (isCfg(k)) env[k] = lo.env[k];
    if (Object.keys(env).length) {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify({ at: new Date().toISOString(), env }));
      console.log("Camoufox: new browser fingerprint saved to session/camoufox-config.json (kept for the next runs)");
      return "saved";
    }
    console.log("::warning::Camoufox: no CAMOU_CONFIG_* in the launch options - the fingerprint cannot be kept between runs");
  } catch (e) { console.log("Camoufox: fingerprint keeping failed:", String((e && e.message) || e).slice(0, 120)); }
  return "none";
}

function forgetFingerprint() { try { fs.rmSync(FILE, { force: true }); } catch (e) {} }

module.exports = { applyFingerprint, forgetFingerprint };
