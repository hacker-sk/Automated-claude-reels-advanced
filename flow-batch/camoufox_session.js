// Preload for the CAMOUFOX browser (FLOW_BROWSER=camoufox). With any other FLOW_BROWSER value it does nothing.
//
// Camoufox is Firefox, so there is no CDP (no connectOverCDP, no newCDPSession, no port 9333). This file replaces chromium.launchPersistentContext
// with a Camoufox launch (playwright's firefox.launchPersistentContext + camoufox-js launchOptions) and removes every Chromium-only option
// (args, channel, ignoreDefaultArgs, clipboard permissions, ...), because Firefox refuses them.
//
// SESSION CARRIED FROM RUN TO RUN (everything lives inside flow-batch/session, the folder the workflows already cache):
//   - session/camoufox-profile  the whole browser profile (cookies, localStorage, IndexedDB, ...), cache folders trimmed away
//   - session/camoufox-config.json  the browser fingerprint (camoufox_fp.js), so every run and the login job are the SAME device
//   - session/cookies.json  ALL cookies of the browser (Google, YouTube, ...), a backup that is put in when the profile holds no Google login
// The cookies are written again every 90 s while the browser runs and when it closes, so a cancelled or timed-out job still keeps the newest ones.
// A signed-out state never overwrites a saved login.
//
// TWO WAYS IT IS USED:
//   1. camoufox_host.js (default of run_long_cloud.js, CAMOUFOX_SHARED=1): the host requires this file ONCE and launches the one browser of the
//      whole run. All batches then run inside the host and share that browser (see camoufox_host.js). The host uses the exports below.
//   2. CAMOUFOX_SHARED=0: run_long_cloud.js swaps use_profile_session.js for this file and every batch process starts its own Camoufox.
//
// Env: CAMOUFOX_HEADLESS = true | false | virtual (default: false when DISPLAY is set - the job runs under xvfb - else "virtual")
//      CAMOUFOX_HUMANIZE = 1 -> Camoufox's own human-like mouse movement (default off: human.js already moves the mouse)
//      CAMOUFOX_OS = windows | macos | linux (default: Camoufox picks)   CAMOUFOX_PROFILE = profile folder override
//      CAMOUFOX_KEEP_FINGERPRINT = 0 -> a new random fingerprint at every launch (default 1: keep it)
//      FLOW_PROXY = proxy for the browser (set by phone_exit.sh: the phone's Tailscale exit node)
//      CAMOUFOX_TZ = IANA timezone for the browser, e.g. Asia/Kolkata (set by phone_exit.sh from the phone's location, so the browser clock matches
//                    the phone's IP; without it the browser keeps the VM's UTC). If Camoufox refuses it, the browser starts without it.
const fs = require("fs");
const path = require("path");

if ((process.env.FLOW_BROWSER || "").toLowerCase() === "camoufox") {
  const { chromium, firefox } = require("playwright");
  const { applyFingerprint } = require("./camoufox_fp");
  const SESS_FILE = path.join(__dirname, "session", "cookies.json");
  const PROFILE = process.env.CAMOUFOX_PROFILE || path.join(__dirname, "session", "camoufox-profile");
  const DL_DIR = path.join(__dirname, "downloads");
  const isGoogle = (c) => /google\./.test((c && c.domain) || "");
  const hasLogin = (list) => list.some((c) => isGoogle(c) && (c.name === "SID" || c.name === "__Secure-1PSID"));
  const short = (e) => String((e && e.message) || e).slice(0, 140);

  function savedCookies() {
    try {
      const list = JSON.parse(fs.readFileSync(SESS_FILE, "utf8"));
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  }

  // Cookies ready for ctx.addCookies (same rules as ensure_browser.js: session cookies get 30 days, really expired ones are dropped).
  function forInjection(list) {
    const now = Math.floor(Date.now() / 1000);
    const later = now + 30 * 86400;
    const out = [];
    for (const c of list) {
      if (!c || !c.name || !c.domain) continue;
      if (c.expires && c.expires > 0 && c.expires < now) continue;
      const o = { name: c.name, value: c.value, domain: c.domain, path: c.path || "/", secure: !!c.secure, httpOnly: !!c.httpOnly, expires: c.expires && c.expires > 0 ? c.expires : later };
      if (c.sameSite === "Strict" || c.sameSite === "Lax" || c.sameSite === "None") o.sameSite = c.sameSite;
      out.push(o);
    }
    return out;
  }

  let warnedSignedOut = false;
  // Writes the newest cookies of the browser to session/cookies.json (the saved login). Only while the browser holds a Google login. Never throws.
  async function saveGoogleCookies(ctx) {
    try {
      const all = await ctx.cookies();
      if (!hasLogin(all)) {
        if (!warnedSignedOut) { warnedSignedOut = true; console.log("::warning::Camoufox: the browser holds no Google login right now - the saved cookies are left as they are"); }
        return;
      }
      fs.mkdirSync(path.dirname(SESS_FILE), { recursive: true });
      fs.writeFileSync(SESS_FILE + ".tmp", JSON.stringify(all));
      fs.renameSync(SESS_FILE + ".tmp", SESS_FILE);
      console.log("Camoufox: saved " + all.length + " cookies (" + all.filter(isGoogle).length + " Google) to session/cookies.json");
    } catch (e) { console.log("Camoufox: could not save the cookies:", short(e)); }
  }

  // Removes the lock files of an earlier run and the big cache folders, so the profile that goes into the session cache stays small and opens cleanly.
  function trimProfile() {
    const drop = ["cache2", "startupCache", "shader-cache", "thumbnails", "crashes", "minidumps", "datareporting", "saved-telemetry-pings", "sessionstore-backups", "lock", ".parentlock", "parent.lock", "sessionstore.jsonlz4"];
    for (const n of drop) { try { fs.rmSync(path.join(PROFILE, n), { recursive: true, force: true }); } catch (e) {} }
  }
  module.exports = { saveGoogleCookies, PROFILE, trimProfile };

  // Only options Firefox accepts. Camoufox sets the user agent, locale details and screen itself, so those are not passed on.
  function firefoxContextOptions(o) {
    const out = { acceptDownloads: true, downloadsPath: DL_DIR, viewport: null };
    if (o.locale) out.locale = o.locale;
    if (o.timezoneId) out.timezoneId = o.timezoneId;
    if (o.geolocation) out.geolocation = o.geolocation;
    if (Array.isArray(o.permissions)) {
      const ok = o.permissions.filter((p) => p === "geolocation" || p === "notifications");
      if (ok.length) out.permissions = ok;
    }
    return out;
  }

  chromium.launchPersistentContext = async function (userDataDir, options) {
    const o = options || {};
    const { launchOptions } = await import("camoufox-js");
    const headless = (() => {
      const h = String(process.env.CAMOUFOX_HEADLESS || "").toLowerCase();
      if (h === "true" || h === "1") return true;
      if (h === "false" || h === "0") return false;
      if (h === "virtual") return "virtual";
      return process.env.DISPLAY ? false : "virtual";
    })();
    const copts = { headless };
    if (process.env.CAMOUFOX_HUMANIZE === "1") copts.humanize = true;
    if (process.env.CAMOUFOX_OS) copts.os = process.env.CAMOUFOX_OS;
    if (o.locale) copts.locale = o.locale;
    const vp = o.viewport;
    if (vp && vp.width && vp.height) copts.window = [vp.width, vp.height];
    // Browser clock = the phone's location (phone_exit.sh sets CAMOUFOX_TZ). A UTC clock behind an Indian mobile IP is a mismatch Google can see.
    const tz = String(process.env.CAMOUFOX_TZ || "").trim();
    let lo;
    let tzUsed = "";
    if (tz) {
      try { lo = await launchOptions(Object.assign({}, copts, { config: { timezone: tz } })); tzUsed = tz; }
      catch (e) { console.log("::warning::Camoufox: the timezone " + tz + " was refused (" + short(e) + ") - the browser starts without it"); }
    }
    if (!lo) lo = await launchOptions(copts);
    applyFingerprint(lo);
    if (process.env.FLOW_PROXY) lo.proxy = { server: process.env.FLOW_PROXY };
    fs.mkdirSync(PROFILE, { recursive: true });
    fs.mkdirSync(DL_DIR, { recursive: true });
    trimProfile();
    const full = Object.assign({}, lo, firefoxContextOptions(o));
    let ctx;
    try {
      ctx = await firefox.launchPersistentContext(PROFILE, full);
    } catch (e) {
      // the carried profile may not open (another browser version, damaged files): start from an empty one, the cookies of session/cookies.json go in below
      console.log("::warning::Camoufox: the saved profile did not open (" + short(e) + ") - starting with an empty profile");
      try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e2) {}
      fs.mkdirSync(PROFILE, { recursive: true });
      ctx = await firefox.launchPersistentContext(PROFILE, full);
    }
    console.log("Camoufox: started (headless=" + headless + "), profile " + PROFILE + " | Firefox has no CDP, so no extension and no port 9333" + (process.env.FLOW_PROXY ? " | traffic goes through the phone" : "") + (tzUsed ? " | browser timezone " + tzUsed : ""));

    try {
      const have = (await ctx.cookies()).filter(isGoogle);
      const names = new Set(have.map((c) => c.name));
      if (names.has("SID") || names.has("__Secure-1PSID")) {
        console.log("Camoufox: the profile already holds a Google login (" + have.length + " Google cookies)");
      } else {
        const saved = savedCookies();
        if (!saved.length) {
          console.log("::warning::Camoufox: no Google login in the profile and no session/cookies.json - Flow will show the signed-out page");
        } else {
          const list = forInjection(saved);
          try { await ctx.addCookies(list); console.log("Camoufox: " + list.length + " cookies from session/cookies.json put into the browser"); }
          catch (e) {
            let n = 0;
            for (const c of list) { try { await ctx.addCookies([c]); n++; } catch (e2) {} }
            console.log("Camoufox: cookies added one by one: " + n + " of " + list.length);
          }
        }
      }
    } catch (e) { console.log("Camoufox: cookie check failed:", short(e)); }

    const realClose = ctx.close.bind(ctx);
    let closed = false;
    // newest cookies every 90 s: a cancelled / timed-out job keeps them too
    const timer = setInterval(() => { if (!closed) saveGoogleCookies(ctx); }, 90000);
    if (timer.unref) timer.unref();
    ctx.close = async function (...a) {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      await saveGoogleCookies(ctx);
      let r;
      try { r = await realClose(...a); } catch (e) {}
      trimProfile();
      return r;
    };
    return ctx;
  };
  console.log("Camoufox session mode on (FLOW_BROWSER=camoufox): chromium.launchPersistentContext now starts Camoufox");
}
