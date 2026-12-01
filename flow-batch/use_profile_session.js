// Preloaded with:  node -r ./use_profile_session.js run_flow.js
//
// Login order for the batch (all of it comes from Flow Manual Login):
//   1. "saved-session" attempt: the FIRST clearCookies() and the FIRST addCookies() of the persistent browser context are skipped, so Flow
//      opens with the signed-in browser profile exactly as the manual sign-in left it.
//   2. "FLOW_COOKIES_B64" attempt (only when step 1 did not reach the project): the cookies are injected for real (clear + add). They come
//      from the FLOW_COOKIES_B64 secret when it is set (copy it from the "flow-cookies-secret" artifact of Flow Manual Login), otherwise
//      from session/cookies.json on the laptop (put into FLOW_COOKIES_B64 here, gzipped).
// Also, before the first attempt, ONE diagnostic line says how many Google cookies the browser profile holds (names only, never values),
// so a log shows whether the profile has the session at all.
//
// FLOW_STEALTH=off : do not touch the browser launch options. By default the "--enable-automation" switch is removed and
//                    "--disable-blink-features=AutomationControlled" is added, so the browser looks less like a robot to Google.
// FLOW_USE_PROFILE=off : switch this whole file off.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { chromium } = require("playwright");

if ((process.env.FLOW_USE_PROFILE || "").toLowerCase() !== "off") {
  // Step 2 (fallback): the cookies, unless the FLOW_COOKIES_B64 secret already provides them.
  try {
    if ((process.env.FLOW_COOKIES_B64 || "").trim()) {
      console.log("Profile session: using the FLOW_COOKIES_B64 secret as the second attempt");
    } else {
      const file = path.join(__dirname, "session", "cookies.json");
      const list = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(list) && list.length) {
        process.env.FLOW_COOKIES_B64 = zlib.gzipSync(Buffer.from(JSON.stringify(list))).toString("base64");
        console.log("Profile session: " + list.length + " cookies from session/cookies.json (Flow Manual Login) kept as the second attempt");
      }
    }
  } catch (e) {
    console.log("Profile session: no cookies available for the second attempt:", String((e && e.message) || e).slice(0, 120));
  }

  const original = chromium.launchPersistentContext.bind(chromium);
  chromium.launchPersistentContext = async function (userDataDir, options, ...rest) {
    let opts = options || {};
    if ((process.env.FLOW_STEALTH || "").toLowerCase() !== "off") {
      const ign = Array.isArray(opts.ignoreDefaultArgs) ? opts.ignoreDefaultArgs.slice() : [];
      if (ign.indexOf("--enable-automation") === -1) ign.push("--enable-automation");
      const args = (opts.args || []).slice();
      if (!args.some((a) => /disable-blink-features/.test(a))) args.push("--disable-blink-features=AutomationControlled");
      opts = Object.assign({}, opts, { ignoreDefaultArgs: ign, args });
      console.log("Profile session: browser started without the automation switch");
    }
    const ctx = await original(userDataDir, opts, ...rest);
    try {
      const cs = (await ctx.cookies()).filter((c) => /google\./.test(c.domain || ""));
      const names = new Set(cs.map((c) => c.name));
      console.log("Profile session: the browser profile holds " + cs.length + " Google cookies | has SID: " + (names.has("SID") || names.has("__Secure-1PSID")) + " | has __Secure-1PSIDTS: " + names.has("__Secure-1PSIDTS"));
    } catch (e) {
      console.log("Profile session: could not read the profile cookies:", String((e && e.message) || e).slice(0, 100));
    }
    const realClear = ctx.clearCookies.bind(ctx);
    const realAdd = ctx.addCookies.bind(ctx);
    let skipClear = 1;
    let skipAdd = 1;
    ctx.clearCookies = async function (...a) {
      if (skipClear > 0) {
        skipClear -= 1;
        console.log("Profile session: first attempt uses the cookies of the browser profile (clearCookies skipped)");
        return;
      }
      return realClear(...a);
    };
    ctx.addCookies = async function (...a) {
      if (skipAdd > 0) {
        skipAdd -= 1;
        console.log("Profile session: first attempt does not inject cookies (addCookies skipped)");
        return;
      }
      console.log("Profile session: second attempt injects the cookies");
      return realAdd(...a);
    };
    return ctx;
  };
  console.log("Profile session mode on (FLOW_USE_PROFILE=off to disable)");
}
