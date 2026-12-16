#!/usr/bin/env node
// ONE Camoufox browser for the WHOLE run (all batches of a pass share the same browser, the same login and the same Flow tab).
//
// Why: Chromium keeps one browser open on port 9333 and every batch process attaches to it with CDP, so the Flow tab survives between batches.
// Camoufox is Firefox: no CDP, and a Playwright server closes the contexts of a client when it disconnects. So the browser cannot be shared
// between processes. Instead this HOST process owns the browser and RUNS the batches itself, inside this process:
//
//   node camoufox_host.js          the host (started by run_long_cloud.js, stays up until the run ends)
//   node camoufox_host.js batch    what run_long_laptop.js starts for every batch instead of  node -r ... run_flow_direct.js : it sends its
//                                  environment to the host, waits until the batch is done and ends with the batch's exit code
//   node camoufox_host.js pause <seconds>
//                                  what run_long_laptop.js starts for the pause between batches (and the wait before an extra attempt) instead
//                                  of  node pause_browse.js <seconds> : that one attaches over CDP (port 9333), which Firefox does not have, so
//                                  it could only wait. Here the HOST browses random sites in a temporary tab of its own browser for that time
//                                  (pause_browse.js waitBrowsing, same human reading / scrolling / clicking / typing), then brings the Flow tab back.
//                                  Never fails: when the host cannot be reached it ends at once and the caller waits the rest of the time.
//   node camoufox_host.js stop     saves the Google cookies, closes the browser, ends the host
//
// PHONE GUARD (only when FLOW_PROXY is set, i.e. the browser goes through the phone's Tailscale exit node): before every batch the host checks
// that the phone still answers (curl through the SOCKS5 proxy). If it does not, NO batch is started: the host waits (PHONE_WAIT_MIN, default 30
// minutes, checking every 20 s) instead of letting the batch fail and be counted as a Flow block. The net_gate.js watcher checks the VM network,
// not the phone, so this is the phone's own watch.
//
// A batch = run_flow_direct.js, required fresh in this process with the batch's environment. Its chromium.launchPersistentContext(...) call is
// answered with a per-batch FACADE of the one shared context: pages stay open, listeners / extra tabs of the batch are removed when the batch
// closes the context, and the context itself is only really closed by  stop.  flow_tab_keep.js (loaded once, in the host) sees the Flow tab of
// the previous batch in ctx.pages() and reuses it (FLOW_REUSE_FLOW_TAB=1: no reload, same project) exactly like with Chromium. When run_long
// asks for a fresh load (previous batch blocked / without images: FLOW_REUSE_FLOW_TAB=0) the old Flow tab is closed and Flow loads again, and the
// one-time steps (human.js: fresh Library + history warm-up; project_rotation.js: open the project in use / rotate) run again, as they do in a
// new Chromium batch process.
// A new pass = a new run_long_cloud.js process = a new host = a new browser (profile session/camoufox-profile and session/cookies.json kept).
//
// human.js and project_rotation.js are loaded here from copies patched IN MEMORY (the files themselves are not touched): the page hook of
// human.js runs once per page (a batch process used to see each page once; here the Flow tab is seen by every batch), idle mouse drifts stop
// between batches and pauses, and the "once per process" flags of both files can be reset for a fresh load of Flow. An anchor that is not found
// exactly once = the original file is used and a warning is printed.
//
// Env: CAMOUFOX_HOST_PORT (default 9444). Everything camoufox_session.js reads (CAMOUFOX_HEADLESS, CAMOUFOX_OS, ...) applies to the one browser.
"use strict";
const fs = require("fs");
const path = require("path");
const http = require("http");
const cp = require("child_process");
const Module = require("module");

const ROOT = __dirname;
const DIR = path.join(ROOT, "long_debug");
const STATE_FILE = path.join(DIR, "camoufox_host.json");
const FAIL_FILE = path.join(DIR, "camoufox_host.failed");
const PORT = parseInt(process.env.CAMOUFOX_HOST_PORT || "9444", 10);
const MODE = process.argv[2] || "host";
const short = (e) => String((e && e.message) || e).slice(0, 200);
const FLOW_PAGE = /^https:\/\/(flow\.google\.com|labs\.google\/fx)\//;

function request(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = data ? { "content-type": "application/json", "content-length": data.length } : {};
    const req = http.request({ host: "127.0.0.1", port: PORT, path: urlPath, method, headers }, (res) => {
      let s = "";
      res.on("data", (c) => { s += c; });
      res.on("end", () => { try { resolve(JSON.parse(s || "{}")); } catch (e) { resolve({}); } });
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

if (MODE === "batch") {
  request("POST", "/batch", { env: process.env }).then(
    (r) => process.exit(typeof r.code === "number" ? r.code : 1),
    (e) => { console.error("::error::Camoufox host is not reachable on port " + PORT + ": " + short(e)); process.exit(1); }
  );
} else if (MODE === "pause") {
  const secs = parseFloat(process.argv[3]) || 0;
  request("POST", "/pause", { seconds: secs, env: { FLOW_PAUSE_BROWSE: process.env.FLOW_PAUSE_BROWSE, FLOW_CURSOR_FILE: process.env.FLOW_CURSOR_FILE } }).then(
    () => process.exit(0),
    (e) => { console.log("::warning::Camoufox host not reachable for the pause browsing (" + short(e) + ") - the caller waits instead"); process.exit(0); }
  );
} else if (MODE === "stop") {
  request("POST", "/stop").then(() => process.exit(0), () => process.exit(0));
} else {
  host().catch((e) => { console.error("Camoufox host crashed:", short(e)); try { fs.writeFileSync(FAIL_FILE, short(e)); } catch (x) {} process.exit(1); });
}

// A file of this folder loaded from a copy patched in memory. Every anchor must be found exactly once, otherwise the original file is used unchanged.
function loadPatched(name, patches, whatIfNot, log) {
  try {
    const file = require.resolve("./" + name);
    let src = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    for (const [from] of patches) {
      const n = src.split(from).length - 1;
      if (n !== 1) { log("::warning::" + name + " patch anchor found " + n + " time(s) (expected 1) - the original " + name + " is used (" + whatIfNot + ")"); return; }
    }
    for (const [from, to] of patches) src = src.replace(from, () => to);
    const m = new Module(file, module);
    m.filename = file;
    m.paths = Module._nodeModulePaths(ROOT);
    require.cache[file] = m;
    m._compile(src, file);
    m.loaded = true;
  } catch (e) { log("::warning::" + name + " patch not applied: " + short(e)); }
}

async function host() {
  fs.mkdirSync(DIR, { recursive: true });
  for (const f of [STATE_FILE, FAIL_FILE]) { try { fs.rmSync(f, { force: true }); } catch (e) {} }
  const log = (m) => console.log("Camoufox host: " + m);
  const realExit = process.exit.bind(process);
  process.on("unhandledRejection", (e) => log("ignored unhandled rejection: " + short(e)));
  process.on("uncaughtException", (e) => log("ignored uncaught exception: " + short(e)));

  // keeper settings, read once when flow_tab_keep.js is loaded below (it is only active in "live" mode with FLOW_KEEP_FLOW_TAB=1)
  process.env.FLOW_BROWSER = "camoufox";
  process.env.FLOW_LAUNCH = "live";
  process.env.FLOW_KEEP_FLOW_TAB = "1";

  // before anything else loads these two files
  loadPatched("human.js", [
    ["function hookPage(page) {\n", "function hookPage(page) {\n  if (page.__humanHooked) return;\n  page.__humanHooked = true;\n"],
    ["if (page.__noIdle > 0 || Date.now()", "if (page.__hold || page.__noIdle > 0 || Date.now()"],
    ["module.exports = { install, moveTo, type, pause, wander, idle, rand };", "module.exports = { install, moveTo, type, pause, wander, idle, rand, __resetRun: () => { lib.done = false; warm.done = false; } };"]
  ], "idle loops may repeat, the fresh Library / history warm-up run only once", log);
  loadPatched("project_rotation.js", [
    ["module.exports = { maybeRotate, dismissDialogs, dismissWelcome };", "module.exports = { maybeRotate, dismissDialogs, dismissWelcome, __resetRun: () => { handled = false; } };"]
  ], "a Flow reload after a block would not open the saved project", log);

  const { chromium } = require("playwright");
  const session = require("./camoufox_session.js"); // replaces chromium.launchPersistentContext with the Camoufox launch

  let real;
  try {
    real = await chromium.launchPersistentContext(session.PROFILE, { headless: false, viewport: { width: 1440, height: 900 }, acceptDownloads: true, args: ["--no-sandbox"] });
  } catch (e) {
    console.error("::error::Camoufox host: the browser did not start: " + short(e));
    try { fs.writeFileSync(FAIL_FILE, short(e)); } catch (x) {}
    realExit(1);
    return;
  }
  let stopping = false;
  real.on("close", () => { if (!stopping) { log("::warning::the browser closed or crashed - the host stops (the next batch will fail)"); realExit(1); } });

  // Per-batch view of the shared context.
  let current = null;
  function makeFacade() {
    const over = {};
    const listeners = [];
    const opened = new Set();
    let closed = false;
    const t = {
      on(ev, fn) { listeners.push([ev, fn]); real.on(ev, fn); return proxy; },
      addListener(ev, fn) { return t.on(ev, fn); },
      once(ev, fn) { listeners.push([ev, fn]); real.once(ev, fn); return proxy; },
      off(ev, fn) { real.off(ev, fn); return proxy; },
      removeListener(ev, fn) { real.off(ev, fn); return proxy; },
      async newPage(...a) { const p = await real.newPage(...a); opened.add(p); return p; },
      // end of a batch: its listeners and its own extra tabs go (the Flow tab is protected by flow_tab_keep.js), cookies are saved, the browser stays
      async close() {
        if (closed) return;
        closed = true;
        for (const [ev, fn] of listeners) { try { real.off(ev, fn); } catch (e) {} }
        for (const p of opened) { try { if (!p.isClosed()) await p.close(); } catch (e) {} }
        await session.saveGoogleCookies(real);
      }
    };
    const proxy = new Proxy(t, {
      get(target, k) {
        if (k in over) return over[k];
        if (k in target) return target[k];
        const v = real[k];
        return typeof v === "function" ? v.bind(real) : v;
      },
      set(target, k, v) { over[k] = v; return true; }
    });
    return { proxy, close: () => t.close() };
  }
  // From here on every launchPersistentContext(...) of a batch returns the shared browser. flow_tab_keep.js wraps THIS function.
  chromium.launchPersistentContext = async () => { current = makeFacade(); return current.proxy; };
  require("./flow_tab_keep.js");
  try { require("./human_type_preload.js"); } catch (e) { log("::warning::human_type_preload.js not loaded: " + short(e)); }

  // Between batches and pauses nobody moves the mouse of the Flow tab by itself (a Chromium batch process was gone then); a batch lifts the hold again.
  const hold = (on) => { for (const p of real.pages()) { try { p.__hold = on; } catch (e) {} } };

  // A fresh load of Flow (previous batch blocked / made no image): the old Flow tab goes, the batch opens Flow again.
  async function closeOldFlowTabs() {
    const pages = real.pages().filter((p) => !p.isClosed());
    const old = pages.filter((p) => { try { return FLOW_PAGE.test(p.url()); } catch (e) { return false; } });
    if (!old.length) return;
    if (old.length === pages.length) { try { await real.newPage(); } catch (e) {} } // never leave the browser without a tab
    for (const p of old) { try { await Object.getPrototypeOf(p).close.call(p, { runBeforeUnload: false }); } catch (e) {} } // the real close (the keeper replaced p.close)
    log("closed " + old.length + " old Flow tab(s) - this batch loads Flow again");
  }

  // PHONE GUARD: with FLOW_PROXY set, a batch only starts when the phone answers through the SOCKS5 proxy of the Tailscale exit node.
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitPhone(env) {
    const m = /^socks5h?:\/\/([^:/]+:\d+)$/i.exec(String(env.FLOW_PROXY || ""));
    if (!m) return;
    const ok = () => {
      try { return cp.spawnSync("curl", ["-fsS", "--max-time", "25", "--socks5-hostname", m[1], "-o", "/dev/null", "https://www.google.com/generate_204"], { timeout: 40000, stdio: "ignore" }).status === 0; }
      catch (e) { return false; }
    };
    if (ok()) return;
    const limitMin = Math.max(1, parseInt(env.PHONE_WAIT_MIN || "30", 10) || 30);
    const end = Date.now() + limitMin * 60000;
    log("::warning::the phone connection (Tailscale exit node) does not answer - no batch is started until it is back (waiting up to " + limitMin + " min). Check the phone: Tailscale on, exit node on, mobile data / Wi-Fi working, screen lock and battery saver not stopping the app.");
    while (Date.now() < end) {
      await sleepMs(20000);
      if (ok()) { log("the phone connection is back - starting the batch"); return; }
    }
    log("::warning::the phone still does not answer after " + limitMin + " min - the batch is started anyway (it will probably fail and be retried)");
  }

  async function runBatch(env) {
    current = null;
    try { await waitPhone(env); } catch (e) { log("phone guard error (ignored): " + short(e)); }
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, env);
    process.env.FLOW_BROWSER = "camoufox";
    hold(false);
    if (process.env.FLOW_REUSE_FLOW_TAB !== "1") {
      await closeOldFlowTabs();
      // like a new Chromium batch process: the one-time steps (fresh Library + history warm-up, open the project in use / rotate) run again
      for (const n of ["./human", "./project_rotation"]) {
        try { const h = require(n); if (typeof h.__resetRun === "function") h.__resetRun(); } catch (e) {}
      }
    }
    const file = require.resolve("./run_flow_direct.js");
    delete require.cache[file]; // fresh module state for every batch (the script ends with process.exit, which is caught below)
    let finish;
    const done = new Promise((r) => { finish = r; });
    process.exit = (c) => finish(Number.isInteger(c) ? c : 0);
    try { require(file); } catch (e) { console.error(short(e)); finish(1); }
    const code = await done;
    if (current) { try { await current.close(); } catch (e) {} current = null; }
    hold(true);
    return code;
  }

  // The pause between batches / the wait before an extra attempt: browse random sites in a temporary tab of THIS browser (pause_browse.js),
  // then the Flow tab comes back to the front. The Flow tab itself is never touched. Always lasts the full time (waitBrowsing sleeps the rest).
  async function runPause(seconds, reqEnv) {
    const ms = Math.max(0, Number(seconds) || 0) * 1000;
    const t0 = Date.now();
    hold(true);
    try {
      if (reqEnv && reqEnv.FLOW_PAUSE_BROWSE) process.env.FLOW_PAUSE_BROWSE = reqEnv.FLOW_PAUSE_BROWSE;
      if (reqEnv && reqEnv.FLOW_CURSOR_FILE) process.env.FLOW_CURSOR_FILE = reqEnv.FLOW_CURSOR_FILE;
      const pb = require("./pause_browse");
      await pb.waitBrowsing(real, null, ms);
    } catch (e) {
      log("::warning::pause browsing failed, plain wait instead: " + short(e));
      const left = ms - (Date.now() - t0);
      if (left > 0) await sleepMs(left);
    }
  }

  async function stop() {
    stopping = true;
    try { await real.close(); } catch (e) {} // camoufox_session.js: saves the Google cookies first
  }

  let queue = Promise.resolve();
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const reply = (o) => { try { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); } catch (e) {} };
      if (req.url === "/ping") return reply({ ok: true });
      if (req.url === "/stop") { stop().then(() => { reply({ ok: true }); setTimeout(() => realExit(0), 300); }); return; }
      if (req.url === "/pause") {
        let data = {};
        try { data = JSON.parse(body || "{}"); } catch (e) {}
        queue = queue.then(async () => {
          await runPause(data.seconds, data.env);
          reply({ ok: true });
        }).catch((e) => { log("pause error: " + short(e)); reply({ ok: false }); });
        return;
      }
      if (req.url === "/batch") {
        let data = {};
        try { data = JSON.parse(body || "{}"); } catch (e) {}
        let gone = false;
        res.on("close", () => { if (!res.writableEnded) gone = true; });
        queue = queue.then(async () => {
          if (gone) { log("the caller of a batch has gone - batch not started"); return; }
          reply({ code: await runBatch(data.env || {}) });
        }).catch((e) => { log("batch error: " + short(e)); reply({ code: 1 }); });
        return;
      }
      reply({ error: "unknown request" });
    });
  });
  server.requestTimeout = 0;
  server.timeout = 0;
  process.on("SIGTERM", () => { stop().then(() => realExit(0)); });
  process.on("SIGINT", () => { stop().then(() => realExit(0)); });
  server.listen(PORT, "127.0.0.1", () => {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ port: PORT, pid: process.pid, started: new Date().toISOString() }));
    log("ready on port " + PORT + " - one Camoufox browser for every batch of this run");
  });
}
