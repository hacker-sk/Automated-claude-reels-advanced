#!/usr/bin/env node
// Internet gate + continuous watch for the long landscape video on the HOME LAPTOP.
//   node net_gate.js check          exit 0 = GitHub and Flow both reachable, 1 = not
//   node net_gate.js wait [maxMin]  waits until both are reachable (default LONG_NET_WAIT_MIN = 600 minutes), logs every minute,
//                                   exit 0 = back online, 1 = gave up
//   node net_gate.js watch          continuous watcher (started by run_long_laptop.js, stops when its parent process is gone). Every 10 s it
//                                   checks both sites and writes every event (offline / online / previous run cut off) to
//                                   long_debug/net_state.json (uploaded with the long-flow-debug artifact).
//   node net_gate.js end            marks this run as ended normally (so the next run knows it was NOT cut off)
// A run that was cut off (GitHub ended the job, laptop or runner lost) never reaches "end"; the next run's watcher then logs
// "previous_run_cut_off" with the last time the old run was alive.
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const STATE = path.join(ROOT, "long_debug", "net_state.json");
const END = path.join(ROOT, "long_debug", "net_clean_end.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probe() {
  const bad = [];
  for (const [name, url] of [["GitHub", "https://api.github.com/"], ["Flow", "https://flow.google.com/"]]) {
    try { await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(8000) }); } catch (e) { bad.push(name); }
  }
  return bad;
}

function readState() { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch (e) { return { events: [] }; } }
function writeState(s) {
  try { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(s, null, 1)); } catch (e) {}
}
function logEvent(s, ev, extra) {
  s.events = (s.events || []).concat([Object.assign({ t: new Date().toISOString(), ev }, extra || {})]).slice(-200);
}

async function waitOnline(maxMin) {
  const t0 = Date.now();
  let last = 0, was = false;
  for (;;) {
    const bad = await probe();
    if (!bad.length) {
      if (was) console.log("Internet is back after " + Math.round((Date.now() - t0) / 1000) + " s - the run goes on where it left off");
      return true;
    }
    was = true;
    const mins = (Date.now() - t0) / 60000;
    if (mins >= maxMin) { console.log("::error::No connection to " + bad.join(" and ") + " for " + maxMin + " min, giving up the wait"); return false; }
    if (Date.now() - last > 60000) {
      last = Date.now();
      console.log("::warning::No connection to " + bad.join(" and ") + " for " + mins.toFixed(1) + " min - waiting for it (up to " + maxMin + " min)");
    }
    await sleep(10000);
  }
}

async function watch() {
  const parent = parseInt(process.env.NET_PARENT || "0", 10);
  const runId = (process.env.GITHUB_RUN_ID || "local") + "-" + (process.env.GITHUB_RUN_ATTEMPT || "1");
  let s = readState();
  let clean = false;
  try { clean = fs.statSync(END).mtimeMs >= (s.run_started ? Date.parse(s.run_started) : 0); } catch (e) {}
  if (s.run_open && !clean) {
    logEvent(s, "previous_run_cut_off", { run: s.run, last_seen: s.last_seen });
    console.log("::warning::The previous run (" + s.run + ") was cut off; it was last alive at " + s.last_seen + " (runner or GitHub connection lost). Continuing with the images that are still missing.");
  }
  try { fs.unlinkSync(END); } catch (e) {}
  s.run = runId; s.run_open = true; s.run_started = new Date().toISOString(); s.offline = false; s.offline_since = null;
  writeState(s);
  let off = 0;
  for (;;) {
    if (parent) { try { process.kill(parent, 0); } catch (e) { if (e.code !== "EPERM") return; } }
    const bad = await probe();
    const now = Date.now();
    if (bad.length && !off) {
      off = now; s.offline = true; s.offline_since = new Date(now).toISOString();
      logEvent(s, "offline", { unreachable: bad });
      console.log("::warning::Internet watch: no connection to " + bad.join(" and ") + ". Flow work waits and goes on from where it left when it is back.");
    } else if (!bad.length && off) {
      const secs = Math.round((now - off) / 1000);
      logEvent(s, "online", { offline_s: secs });
      s.offline = false; s.offline_since = null; off = 0;
      console.log("Internet watch: connection back after " + secs + " s");
    }
    s.last_seen = new Date(now).toISOString();
    writeState(s);
    await sleep(10000);
  }
}

const cmd = process.argv[2];
if (cmd === "check") probe().then((b) => process.exit(b.length ? 1 : 0));
else if (cmd === "wait") waitOnline(parseFloat(process.argv[3] || process.env.LONG_NET_WAIT_MIN || "600") || 600).then((ok) => process.exit(ok ? 0 : 1));
else if (cmd === "watch") watch();
else if (cmd === "end") {
  try { fs.mkdirSync(path.dirname(END), { recursive: true }); fs.writeFileSync(END, JSON.stringify({ t: new Date().toISOString() })); } catch (e) {}
} else { console.log("usage: node net_gate.js check | wait [maxMin] | watch | end"); process.exit(2); }
