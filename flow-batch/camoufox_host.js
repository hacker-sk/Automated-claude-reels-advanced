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
//   node camoufox_host.js pause S  what run_long_laptop.js starts for the pause between batches (and before an extra attempt) instead of
//                                  node pause_browse.js S : the host browses random sites for S seconds in a temporary tab of the ONE browser
//                                  (pause_browse.js needs CDP, which Firefox has not), then the Flow tab comes back. Always ends with code 0.
//   node camoufox_host.js stop     saves the Google cookies, closes the browser, ends the host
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
// between batches, and the "once per process" flags of both files can be reset for a fresh load of Flow.
//
// Env: CAMOUFOX_HOST_PORT (default 9444). Everything camoufox_session.js reads (CAMOUFOX_HEADLESS, CAMOUFOX_OS, ...) applies to the one browser.
"use strict";
const fs = require("fs");
const path = require("path");
const http = require("http");
const Module = require("module");

const ROOT = __dirname;
const DIR = path.join(ROOT, "long_debug");
const STATE_FILE = path.join(DIR, "camoufox_host.json");
const FAIL_FILE = path.join(DIR, "camoufox_host.failed");
const PORT = parseInt(process.env.CAMOUFOX_HOST_PORT || "9444", 10);
const MODE = process.argv[2] || "host";
const short = (e) => String((e && e.message) || e).slice(0, 200);
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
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
  // never fails: when the host cannot be reached run_long_laptop.js sleeps the rest of the pause itself
  request("POST", "/pause", { env: process.env, seconds: parseFloat(process.argv[3]) || 0 }).then(() => process.exit(0), (e) => { console.log("::warning::Pause browsing not possible (" + short(e) + ") - plain wait instead"); process.exit(0); });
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

  // Between batches nobody moves the mouse of the Flow tab by itself (a Chromium batch process was gone then); a batch lifts the hold again.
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

  function setEnv(env) {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, env);
    process.env.FLOW_BROWSER = "camoufox";
  }

  async function runBatch(env) {
    current = null;
    setEnv(env);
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

  // The pause between batches (and the wait before an extra attempt): random-site browsing in a temporary tab of the ONE browser, then the Flow
  // tab comes back to the front. Always lasts its full time. Never throws.
  async function runPause(env, seconds) {
    setEnv(env);
    const ms = Math.round(seconds * 1000);
    const t0 = Date.now();
    hold(true);
    if (process.env.FLOW_PAUSE_BROWSE !== "off" && seconds >= 40) {
      try {
        const st = await require("./pause_browse").browseFor(real, ms - 1500, null);
        log("pause browsing: " + st.sites + " site(s), " + st.reads + " read(s), " + st.longScrolls + " long scroll(s), " + st.scrolls + " short scroll(s), " + st.clicks + " click(s), " + st.typed + " typed search(es) in " + Math.round((Date.now() - t0) / 1000) + " s - back on the Flow tab");
        if (st.labels && st.labels.length) log("pause browsing clicked / typed: " + st.labels.slice(0, 8).join(" | "));
      } catch (e) { log("::warning::pause browsing failed, plain wait instead: " + short(e)); }
    }
    await sleep(ms - (Date.now() - t0));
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
      if (req.url === "/batch" || req.url === "/pause") {
        let data = {};
        try { data = JSON.parse(body || "{}"); } catch (e) {}
        let gone = false;
        res.on("close", () => { if (!res.writableEnded) gone = true; });
        const isBatch = req.url === "/batch";
        queue = queue.then(async () => {
          if (gone) { log("the caller of a " + (isBatch ? "batch" : "pause") + " has gone - not started"); return; }
          if (isBatch) reply({ code: await runBatch(data.env || {}) });
          else { await runPause(data.env || {}, data.seconds || 0); reply({ ok: true }); }
        }).catch((e) => { log((isBatch ? "batch" : "pause") + " error: " + short(e)); reply(isBatch ? { code: 1 } : { ok: false }); });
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
