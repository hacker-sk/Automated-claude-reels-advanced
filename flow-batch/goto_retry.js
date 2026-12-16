// Flow page load with retries. Through the phone exit node the connection can stall, and one 30 s page.goto then ends the whole session.
// For Flow URLs only: up to FLOW_GOTO_TRIES tries (default 4) of 90 s each; before every retry it waits until Flow answers through the proxy.
// Loaded by camoufox_fp.js (Camoufox runs only). FLOW_GOTO_TRIES=1 switches the retries off.
const os = require("os");
const cp = require("child_process");
const { firefox } = require("playwright");

const TRIES = Math.max(1, Number(process.env.FLOW_GOTO_TRIES) || 4);
const TIMEOUT = 90000;
const isFlow = (u) => /^https:\/\/(flow\.google|labs\.google)/.test(String(u));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// true when the site gives any HTTP answer (through FLOW_PROXY when set; socks5h = the name is looked up through the phone too)
function answers(url) {
  const args = ["-s", "-o", os.devNull, "--max-time", "20"];
  if (process.env.FLOW_PROXY) args.push("--proxy", process.env.FLOW_PROXY.replace(/^socks5:/, "socks5h:"));
  return new Promise((r) => cp.execFile("curl", args.concat(url), (e) => r(!e)));
}

// waits up to 5 minutes for the connection, then lets the next try run anyway
async function waitForConnection(url) {
  const end = Date.now() + 300000;
  while (Date.now() < end) {
    if (await answers(url)) return console.log("goto retry: the connection answers again");
    await sleep(15000);
  }
  console.log("::warning::goto retry: still no answer after 5 min - check the phone (network, Tailscale, battery settings)");
}

function patchPage(page) {
  const proto = Object.getPrototypeOf(page);
  if (proto.__gotoRetry) return;
  proto.__gotoRetry = true;
  const real = proto.goto;
  proto.goto = async function (url, options) {
    if (!isFlow(url)) return real.call(this, url, options);
    for (let n = 1; ; n++) {
      try {
        return await real.call(this, url, Object.assign({}, options, { timeout: TIMEOUT }));
      } catch (e) {
        if (n >= TRIES || this.isClosed()) throw e;
        console.log("goto retry: try " + n + " of " + TRIES + " failed (" + String(e.message).split("\n")[0].slice(0, 120) + ")");
        await sleep(n * 15000);
        await waitForConnection(url);
      }
    }
  };
}

const realLaunch = firefox.launchPersistentContext;
firefox.launchPersistentContext = async function (...a) {
  const ctx = await realLaunch.apply(this, a);
  const first = ctx.pages()[0];
  if (first) patchPage(first); else ctx.once("page", patchPage);
  return ctx;
};
