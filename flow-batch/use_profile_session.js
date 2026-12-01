// Preloaded with:  node -r ./use_profile_session.js run_flow.js
//
// WHY THE BATCH WAS SIGNED OUT (found from the logs + Google's own notes on session binding):
//   Flow Manual Login signs in inside a plain browser (started like a normal Chromium, no automation) and that works. Google's account
//   cookies are tied to the browser that signed in (Chrome "Device Bound Session Credentials"; copied cookies stop working after minutes),
//   so a COPY of the cookies (cookies.json or a secret) is rejected, and the batch's own automation-controlled browser was rejected too.
//   The most reliable way is therefore: the batch uses the SAME signed-in browser profile and starts the browser the SAME way.
//
// Login order for the batch:
//   1. "saved-session" attempt: the first clearCookies() / addCookies() of the browser context are skipped, so Flow opens with the browser
//      profile's own session exactly as the manual sign-in left it.
//   2. "FLOW_COOKIES_B64" attempt (only when step 1 did not reach the project): the cookies are injected (secret FLOW_COOKIES_B64 when it
//      is set, else session/cookies.json gzipped here). Expect this to fail for Google sessions; it is only a last resort.
//
// Browser start (FLOW_LAUNCH):
//   playwright (default) : Playwright starts the browser, WITHOUT the "--enable-automation" switch, with AutomationControlled off, and with
//                          the real Windows home folder (the workflow replaces HOME/USERPROFILE for the Downloads scan only, the browser
//                          must not see that).
//   plain                : this file starts the browser exactly like manual_login.js (own process, debugging port, same profile), connects
//                          to it over CDP, and downloads are saved by the browser itself into flow-batch/downloads (the extension names
//                          them, like in a normal Chrome). Use it when "playwright" still ends on /about.
// FLOW_STEALTH=off : leave the Playwright launch options alone.   FLOW_USE_PROFILE=off : switch this whole file off.
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const zlib = require("zlib");
const { spawn } = require("child_process");
const { chromium } = require("playwright");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

// The browser must see the real Windows home folder (HOME/USERPROFILE are replaced by the workflow for the node process only).
function browserEnv() {
  const e = Object.assign({}, process.env);
  try {
    const h = os.userInfo().homedir;
    if (h) { e.HOME = h; e.USERPROFILE = h; }
  } catch (err) {}
  return e;
}

// Makes the browser save downloads into flow-batch/downloads without asking (used by the "plain" start).
function setDownloadPrefs(profileDir, dlDir) {
  try {
    fs.mkdirSync(dlDir, { recursive: true });
    const def = path.join(profileDir, "Default");
    fs.mkdirSync(def, { recursive: true });
    const f = path.join(def, "Preferences");
    let p = {};
    try { p = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) {}
    p.download = Object.assign({}, p.download, { default_directory: dlDir, prompt_for_download: false, directory_upgrade: true });
    p.savefile = Object.assign({}, p.savefile, { default_directory: dlDir });
    fs.writeFileSync(f, JSON.stringify(p));
  } catch (e) {
    console.log("Profile session: could not set the download folder in the profile:", String((e && e.message) || e).slice(0, 100));
  }
}

// Starts the browser like manual_login.js does and returns its default context (connected over CDP).
async function plainLaunch(userDataDir, options) {
  const exe = chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) throw new Error("Chromium not found (" + exe + "). Run once inside flow-batch:  npx playwright install chromium");
  const port = parseInt(process.env.FLOW_CDP_PORT || "9334", 10);
  const dlDir = path.join(__dirname, "downloads");
  setDownloadPrefs(userDataDir, dlDir);
  const extArgs = (options.args || []).filter((a) => /^--(load-extension|disable-extensions-except)=/.test(a));
  const vp = options.viewport || { width: 1440, height: 900 };
  const child = spawn(exe, [
    "--user-data-dir=" + userDataDir,
    "--remote-debugging-port=" + port,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=" + vp.width + "," + (vp.height + 120)
  ].concat(extArgs, ["about:blank"]), { stdio: "ignore", env: browserEnv() });
  child.on("error", (e) => console.log("Profile session: could not start the browser:", e.message));
  process.on("exit", () => { try { if (child.exitCode === null) child.kill(); } catch (e) {} });

  const end = Date.now() + 40000;
  for (;;) {
    if (child.exitCode !== null) throw new Error("The browser closed straight away. Another Chromium may be using flow-batch/profile - close it and run again.");
    try { await getJson("http://127.0.0.1:" + port + "/json/version"); break; } catch (e) {}
    if (Date.now() > end) throw new Error("The browser did not open its debugging port in 40 s.");
    await sleep(500);
  }
  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  let ctx = browser.contexts()[0];
  for (let i = 0; !ctx && i < 20; i++) { await sleep(500); ctx = browser.contexts()[0]; }
  if (!ctx) throw new Error("The browser has no default context.");
  // Downloads are saved by the browser itself (names chosen by the ZAPI Flow extension), straight into flow-batch/downloads.
  try {
    const s = await browser.newBrowserCDPSession();
    await s.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dlDir });
  } catch (e) {
    console.log("Profile session: download folder not set over CDP:", String((e && e.message) || e).slice(0, 100));
  }
  ctx.close = async function () {
    try { const s = await browser.newBrowserCDPSession(); await s.send("Browser.close"); } catch (e) {}
    for (let i = 0; i < 20 && child.exitCode === null; i++) await sleep(500);
    try { if (child.exitCode === null) child.kill(); } catch (e) {}
  };
  console.log("Profile session: browser started like manual login (own process, port " + port + "); downloads go to " + dlDir);
  return ctx;
}

if ((process.env.FLOW_USE_PROFILE || "").toLowerCase() !== "off") {
  // Step 2 (last resort): the cookies, unless the FLOW_COOKIES_B64 secret already provides them.
  try {
    if ((process.env.FLOW_COOKIES_B64 || "").trim()) {
      console.log("Profile session: using the FLOW_COOKIES_B64 secret as the second attempt");
    } else {
      const list = JSON.parse(fs.readFileSync(path.join(__dirname, "session", "cookies.json"), "utf8"));
      if (Array.isArray(list) && list.length) {
        process.env.FLOW_COOKIES_B64 = zlib.gzipSync(Buffer.from(JSON.stringify(list))).toString("base64");
        console.log("Profile session: " + list.length + " cookies from session/cookies.json kept as the second attempt");
      }
    }
  } catch (e) {
    console.log("Profile session: no cookies available for the second attempt:", String((e && e.message) || e).slice(0, 120));
  }

  const MODE = (process.env.FLOW_LAUNCH || "playwright").toLowerCase();
  const original = chromium.launchPersistentContext.bind(chromium);
  chromium.launchPersistentContext = async function (userDataDir, options, ...rest) {
    let opts = options || {};
    let ctx;
    if (MODE === "plain") {
      ctx = await plainLaunch(userDataDir, opts);
    } else {
      if ((process.env.FLOW_STEALTH || "").toLowerCase() !== "off") {
        const ign = Array.isArray(opts.ignoreDefaultArgs) ? opts.ignoreDefaultArgs.slice() : [];
        if (ign.indexOf("--enable-automation") === -1) ign.push("--enable-automation");
        const args = (opts.args || []).slice();
        if (!args.some((a) => /disable-blink-features/.test(a))) args.push("--disable-blink-features=AutomationControlled");
        opts = Object.assign({}, opts, { ignoreDefaultArgs: ign, args, env: browserEnv() });
        console.log("Profile session: Playwright browser started without the automation switch, with the real Windows home folder");
      }
      ctx = await original(userDataDir, opts, ...rest);
    }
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
  console.log("Profile session mode on | browser start: " + MODE + " (FLOW_LAUNCH=plain|playwright, FLOW_USE_PROFILE=off to disable)");
}
