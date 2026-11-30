// Preloaded with:  node -r ./use_profile_session.js run_flow.js
//
// Why: the batch used to call context.clearCookies() and then context.addCookies(<cookies.json>) before opening Flow. That threw away the
// real signed-in session that Flow Manual Login left in flow-batch/profile and replaced it with an exported copy, which Google rejects
// (the run ended on flow.google.com/about). With this file the FIRST clearCookies() and the FIRST addCookies() of the persistent browser
// context are skipped, so Flow opens with the profile's own session exactly as the manual sign-in left it.
//
// Nothing else changes: later calls behave normally. Set FLOW_USE_PROFILE=off to switch this file off (old behaviour).
const { chromium } = require("playwright");

if ((process.env.FLOW_USE_PROFILE || "").toLowerCase() !== "off") {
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
        console.log("Profile session: keeping the cookies of the browser profile (clearCookies skipped)");
        return;
      }
      return realClear(...a);
    };
    ctx.addCookies = async function (...a) {
      if (skipAdd > 0) {
        skipAdd -= 1;
        console.log("Profile session: not injecting the exported cookie copy (addCookies skipped)");
        return;
      }
      return realAdd(...a);
    };
    return ctx;
  };
  console.log("Profile session mode on (FLOW_USE_PROFILE=off to disable)");
}
