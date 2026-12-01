// Preloaded with:  node -r ./use_profile_session.js run_flow.js
//
// Why: the batch used to call context.clearCookies() and then context.addCookies(<cookies.json>) before opening Flow. That threw away the
// real signed-in session that Flow Manual Login left in flow-batch/profile and replaced it with an exported copy, which Google rejected
// (the run ended on flow.google.com/about).
//
// Now the login is tried in two steps, both from Flow Manual Login:
//   1. "saved-session" attempt: the FIRST clearCookies() and the FIRST addCookies() of the persistent browser context are skipped, so Flow
//      opens with the profile's own session exactly as the manual sign-in left it.
//   2. "FLOW_COOKIES_B64" attempt (only runs when step 1 did not reach the project): the session/cookies.json that Flow Manual Login saved is
//      injected for real (clear + add), as the batch always did. run_flow.js already has this second attempt, it just needs the cookies
//      in FLOW_COOKIES_B64, so they are put there here (gzipped, so Windows' 32 KB limit for one variable is not a problem).
//      A FLOW_COOKIES_B64 value that is already set is never overwritten.
//
// Later calls behave normally. Set FLOW_USE_PROFILE=off to switch this file off (old behaviour: cookies.json only, injected at once).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { chromium } = require("playwright");

if ((process.env.FLOW_USE_PROFILE || "").toLowerCase() !== "off") {
  // Step 2 (fallback): the cookies saved by Flow Manual Login.
  try {
    if (!(process.env.FLOW_COOKIES_B64 || "").trim()) {
      const file = path.join(__dirname, "session", "cookies.json");
      const list = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(list) && list.length) {
        process.env.FLOW_COOKIES_B64 = zlib.gzipSync(Buffer.from(JSON.stringify(list))).toString("base64");
        console.log("Profile session: " + list.length + " cookies from session/cookies.json (Flow Manual Login) kept as the second attempt");
      }
    }
  } catch (e) {
    console.log("Profile session: session/cookies.json not usable as second attempt:", String((e && e.message) || e).slice(0, 120));
  }

  // Step 1: the browser profile itself.
  const original = chromium.launchPersistentContext.bind(chromium);
  chromium.launchPersistentContext = async function (...args) {
    const ctx = await original(...args);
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
      console.log("Profile session: second attempt injects the cookies saved by Flow Manual Login");
      return realAdd(...a);
    };
    return ctx;
  };
  console.log("Profile session mode on (FLOW_USE_PROFILE=off to disable)");
}
