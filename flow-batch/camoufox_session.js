// Preload for the CAMOUFOX browser (FLOW_BROWSER=camoufox). Replaces use_profile_session.js in the long-landscape cloud batches
// (run_long_cloud.js swaps "./use_profile_session.js" for this file). With any other FLOW_BROWSER value it does nothing.
//
// Why: Camoufox is Firefox, so there is no CDP (no connectOverCDP, no newCDPSession, no port 9333). Instead every batch process starts its
// OWN Camoufox with a persistent profile folder (flow-batch/camoufox-profile) and the Google cookies saved in session/cookies.json are put
// in when the profile holds no Google login. When the batch ends, the newest Google cookies are written back to session/cookies.json.
//
// How it hooks in: run_flow*.js call chromium.launchPersistentContext(...). This file replaces that one function with a Camoufox launch
// (playwright's firefox.launchPersistentContext + camoufox-js launchOptions) and removes every Chromium-only option (args, channel,
// ignoreDefaultArgs, clipboard permissions, ...), because Firefox refuses them.
//
// Env: CAMOUFOX_HEADLESS = true | false | virtual (default: false when DISPLAY is set - the job runs under xvfb - else "virtual")
//      CAMOUFOX_HUMANIZE = 1 -> Camoufox's own human-like mouse movement (default off: human.js already moves the mouse)
//      CAMOUFOX_OS = windows | macos | linux (default: Camoufox picks)   CAMOUFOX_PROFILE = profile folder override
const fs = require("fs");
const path = require("path");

if ((process.env.FLOW_BROWSER || "").toLowerCase() === "camoufox") {
  const { chromium, firefox } = require("playwright");
  const SESS_FILE = path.join(__dirname, "session", "cookies.json");
  const PROFILE = process.env.CAMOUFOX_PROFILE || path.join(__dirname, "camoufox-profile");
  const DL_DIR = path.join(__dirname, "downloads");
  const isGoogle = (c) => /google\./.test((c && c.domain) || "");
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
    const lo = await launchOptions(copts);
    fs.mkdirSync(PROFILE, { recursive: true });
    fs.mkdirSync(DL_DIR, { recursive: true });
    const ctx = await firefox.launchPersistentContext(PROFILE, Object.assign({}, lo, firefoxContextOptions(o)));
    console.log("Camoufox: started (headless=" + headless + "), profile " + PROFILE + " | Firefox has no CDP, so no extension and no port 9333");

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

    // run_flow*.js may inject cookies / clear them itself (second attempt): leave the first call alone like use_profile_session.js does.
    const realClose = ctx.close.bind(ctx);
    let closed = false;
    ctx.close = async function (...a) {
      if (closed) return;
      closed = true;
      try {
        const fresh = (await ctx.cookies()).filter(isGoogle);
        if (fresh.length) {
          fs.mkdirSync(path.dirname(SESS_FILE), { recursive: true });
          fs.writeFileSync(SESS_FILE, JSON.stringify(fresh));
          console.log("Camoufox: saved " + fresh.length + " Google cookies to session/cookies.json");
        }
      } catch (e) { console.log("Camoufox: could not save the cookies:", short(e)); }
      try { return await realClose(...a); } catch (e) {}
    };
    return ctx;
  };
  console.log("Camoufox session mode on (FLOW_BROWSER=camoufox): chromium.launchPersistentContext now starts Camoufox");
}
