// Runs run_flow.js with a few small, named fixes applied to its source IN MEMORY (run_flow.js itself is not changed, so the other
// workflows that start it directly behave exactly as before). Use:  node -r ./use_profile_session.js run_flow_patched.js
//
// FIXES (each one is skipped with a ::warning:: if its anchor text is not found exactly once, and the batch then runs unpatched):
//   1. warmup-fail-detect : the warm-up wait also stops when a NEW "failed to generate" card appears in Flow.
//   2. warmup-fail-stop   : after one failed warm-up image the warm-up stops (no more throwaway images).
//   3. warmup-recover     : after a warm-up that did not finish cleanly, Flow is reloaded and the extension page is opened fresh.
//   4. submit-recover     : if the extension's Start button is still disabled for the real batch, Flow is reloaded, the wanted settings
//                           are applied again and the extension page is reopened, then the prompts are submitted once more.
//   5. submit-message     : the final error says what to look at instead of blaming the project URL.
//   6. download-behavior  : (live/attached browser only) Chrome is switched to "allowAndName": every download is a separate file named by
//                           its GUID in downloads/raw (otherwise each image overwrites the previous one). FLOW_DL_FIX=off skips this.
//   7. download-first-step: the GUID is read from download.path() and the file Chrome wrote in downloads/raw is copied to the scene-tagged
//                           name ("<time>-[s01]_....jpg") in the FIRST step; saveAs and the old ENOENT recovery stay as fallbacks.
//   8. download-check     : the "Saved ..." line only appears when the file really exists; otherwise a ::warning:: names the lost file.
//   9. block-stop-queue   : when Flow shows "We noticed some unusual activity", the extension's queue is stopped at once (best effort).
//  10. wait-jitter        : the fixed 8 s / 12 s waits get a random spread of -20% to +30%.
//  11. block-waits        : every wait before a block retry is a random 5-10 minutes (never more than 10; the original 1.5-2.5 min were too
//                           short, 25-60 min too long: the whole batch should finish as soon as possible). Override with FLOW_BLOCK_WAITS,
//                           e.g. "3-6,5-8" (minutes, min-max per retry; the last entry repeats; each value is capped at 10).
//  12. keep-chrome-open   : one blank tab is left and the run only disconnects, so the signed-in Chrome survives between batches
//                           (it quits when its last tab closes). FLOW_KEEP_CHROME=off switches this off.
//  13. wait-online        : every flow.goto(...) first waits until the internet works (DNS lookup of flow.google.com, up to 30 min) and is
//                           repeated when the page load fails because of the network. A network outage is no longer counted as a failed
//                           block retry. FLOW_NET_GATE=off switches this off.
//  14. warmup-flow-done   : a warm-up generation also counts as finished when Flow itself shows all its new images (x1-x4) but the
//                           extension still says GENERATING (seen with Nano Banana Pro x4: the 4 images were in Flow, the extension never
//                           reported them, the 3 min wait ran out and the warm-up was marked "did not finish"). The extension's queue is
//                           then stopped and its page reopened, so it is not left busy for the next generation or the real batch. The
//                           longest wait for ONE warm-up generation is 5 min instead of 3.
const fs = require("fs");
const path = require("path");
const Module = require("module");

const FILE = path.join(__dirname, "run_flow.js");
let src = fs.readFileSync(FILE, "utf8").replace(/\r\n/g, "\n");
const J = (a) => a.join("\n");

const NET_GATE = J([
  "async function __waitOnline(maxMin) {",
  "  const dns = require('dns');",
  "  const end = Date.now() + (maxMin || 30) * 60000;",
  "  let down = false, since = 0, lastLog = 0;",
  "  for (;;) {",
  "    try { await dns.promises.lookup('flow.google.com'); if (down) console.log('Network is back after ' + Math.round((Date.now() - since) / 1000) + ' s'); return true; }",
  "    catch (e) {",
  "      if (!down) { down = true; since = Date.now(); }",
  "      if (Date.now() - lastLog > 60000) { lastLog = Date.now(); console.log('::warning::No internet (DNS lookup failed) - waiting until it is back'); }",
  "      if (Date.now() > end) return false;",
  "      await new Promise((r) => setTimeout(r, 10000));",
  "    }",
  "  }",
  "}",
  "async function gotoOnline(pg, url, opts) {",
  "  for (let a = 1; ; a++) {",
  "    await __waitOnline(30);",
  "    try { return await pg.goto(url, opts); }",
  "    catch (e) {",
  "      if (a < 4 && /ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_CONNECTION|ERR_TIMED_OUT/.test(String(e && e.message))) { console.log('::warning::page load failed (' + String(e.message).split('\\n')[0].slice(0, 80) + ') - waiting for the network, then trying again'); continue; }",
  "      throw e;",
  "    }",
  "  }",
  "}"
]);

const patches = [
  {
    name: "warmup-fail-detect (start)",
    from: J([
      "    const began = Date.now();",
      "    while (Date.now() - began < maxMs) {"
    ]),
    to: J([
      "    const began = Date.now();",
      "    const failRe = /failed to generate/gi;",
      "    const failBase = ((await flow.locator(\"body\").innerText().catch(() => \"\")).match(failRe) || []).length;",
      "    while (Date.now() - began < maxMs) {"
    ])
  },
  {
    name: "warmup-fail-detect (check)",
    from: J([
      "      if (BLOCK_RE.test(ftxt)) return { finished: false, blocked: true };",
      "      await flow.waitForTimeout(8000);"
    ]),
    to: J([
      "      if (BLOCK_RE.test(ftxt)) return { finished: false, blocked: true };",
      "      if (Date.now() - began > 20000 && (ftxt.match(failRe) || []).length > failBase) {",
      "        console.log(\"::warning::Flow shows a 'failed to generate' card for the warm-up image - giving up on the warm-up (Flow does not charge for it)\");",
      "        return { finished: false, blocked: false, failed: true };",
      "      }",
      "      await flow.waitForTimeout(8000);"
    ])
  },
  {
    name: "warmup-fail-stop (remember)",
    from: "        if (w.blocked) out.blocked = true;",
    to: J([
      "        if (w.blocked) out.blocked = true;",
      "        if (w.failed) out.failed = true;"
    ])
  },
  {
    name: "warmup-fail-stop (leave loop)",
    from: "        if (blocked || out.blocked) break;",
    to: "        if (blocked || out.blocked || out.failed) break;"
  },
  {
    name: "warmup-recover",
    from: "  const cool = await cooldownPass();",
    to: J([
      "  const cool = await cooldownPass();",
      "  if (cool.ran && (!cool.finished || cool.failed)) {",
      "    console.log(\"::warning::The warm-up did not finish cleanly - reloading Flow and opening a fresh extension page so the real batch starts from a clean state\");",
      "    try {",
      "      await flow.goto(FLOW_URL, { waitUntil: \"domcontentloaded\" });",
      "      await flow.waitForTimeout(12000);",
      "      await resetUi();",
      "    } catch (e) { console.log(\"Warm-up recovery step failed:\", String(e && e.message).slice(0, 160)); }",
      "  }"
    ])
  },
  // These "warmup-flow-done" patches must stay AFTER "warmup-fail-detect (check)": that one anchors on the BLOCK_RE line followed by the
  // 8 s wait, and the "(check)" patch below adds its lines right behind the BLOCK_RE line.
  {
    name: "warmup-flow-done (wait cap)",
    from: "const COOL_WAIT_MS = 3 * 60000;",
    to: "const COOL_WAIT_MS = 5 * 60000;"
  },
  {
    name: "warmup-flow-done (start)",
    from: "  async function cooldownWait(expected, list, ignoreText, maxMs) {",
    to: J([
      "  async function cooldownWait(expected, list, ignoreText, maxMs, wantImgs) {",
      "    // Loaded picture tiles in the Flow page (icons and avatars are too small to count). -1 = could not be read.",
      "    const imgCount = () => flow.evaluate(() => [...document.images].filter((i) => i.complete && i.naturalWidth >= 256 && i.getBoundingClientRect().width >= 120).length).catch(() => -1);",
      "    const imgBase = wantImgs ? await imgCount() : -1;",
      "    let imgSince = 0;"
    ])
  },
  {
    name: "warmup-flow-done (check)",
    from: "      if (BLOCK_RE.test(ftxt)) return { finished: false, blocked: true };",
    to: J([
      "      if (BLOCK_RE.test(ftxt)) return { finished: false, blocked: true };",
      "      if (imgBase >= 0) {",
      "        // All new images are in Flow for 30 s and the extension still has not reported them: its status is stuck, Flow is done.",
      "        const imgNow = await imgCount();",
      "        if (imgNow >= 0 && imgNow - imgBase >= wantImgs) {",
      "          if (!imgSince) imgSince = Date.now();",
      "          else if (Date.now() - imgSince > 30000) {",
      "            console.log(\"::notice::Warm-up: Flow shows all \" + wantImgs + \" new image(s) but the extension still says it is generating - counting this warm-up generation as finished\");",
      "            return { finished: true, blocked: false, stuck: true };",
      "          }",
      "        } else imgSince = 0;",
      "      }"
    ])
  },
  {
    name: "warmup-flow-done (call)",
    from: "const w = await cooldownWait(1, [list[g - 1]], before, COOL_WAIT_MS);",
    to: "const w = await cooldownWait(1, [list[g - 1]], before, COOL_WAIT_MS, ok.pick.count);"
  },
  {
    name: "warmup-flow-done (remember)",
    from: "        if (!w.finished) allFinished = false;",
    to: J([
      "        if (!w.finished) allFinished = false;",
      "        if (w.stuck) out.stuck = true;"
    ])
  },
  {
    name: "warmup-flow-done (fresh extension page)",
    from: "        if (g < total && !w.blocked) await flow.waitForTimeout(4000 + Math.floor(Math.random() * 8000));",
    to: J([
      "        if (w.stuck) {",
      "          console.log(\"Warm-up \" + g + \"/\" + total + \": stopping the extension's queue and opening a fresh extension page (it kept saying GENERATING)\");",
      "          try {",
      "            if (typeof stopExtensionQueue === \"function\") await stopExtensionQueue();",
      "            await resetUi();",
      "          } catch (e) { console.log(\"Warm-up: fresh extension page failed:\", String(e && e.message).slice(0, 120)); }",
      "        }",
      "        if (g < total && !w.blocked) await flow.waitForTimeout(4000 + Math.floor(Math.random() * 8000));"
    ])
  },
  {
    name: "submit-recover",
    from: J([
      "    await submit(prompts);",
      "  } catch (e) {",
      "    await ui.screenshot({ path: path.join(DEBUG_DIR, \"03-disabled.png\") });"
    ]),
    to: J([
      "    try { await submit(prompts); }",
      "    catch (e0) {",
      "      console.log(\"::warning::The extension's Start button is not ready (\" + String(e0 && e0.message).slice(0, 80) + \") - reloading Flow, applying the settings again and opening a fresh extension page, then trying once more\");",
      "      await flow.goto(FLOW_URL, { waitUntil: \"domcontentloaded\" });",
      "      await flow.waitForTimeout(12000);",
      "      await applySceneSettings(true);",
      "      await resetUi();",
      "      await submit(prompts);",
      "    }",
      "  } catch (e) {",
      "    await ui.screenshot({ path: path.join(DEBUG_DIR, \"03-disabled.png\") });"
    ])
  },
  {
    name: "submit-message",
    from: "\"Start button stayed disabled - the Flow tab must be inside an open Flow project (check repo variable FLOW_PROJECT_URL) and Agent mode must be off\"",
    to: "\"Start button stayed disabled even after reloading Flow and opening a fresh extension page. Look at debug/03-disabled.png and debug/03-flow-state.png: 'GENERATING' or failed cards mean the extension or Flow is still busy; a sign-in or /about page means the session is out (run Flow Manual Login); a wrong settings chip means Agent mode or the model is not as wanted.\""
  },
  {
    name: "download-behavior",
    from: "  CONTEXT = context;",
    to: J([
      "  CONTEXT = context;",
      "  // Attached browser only (context.browser() is null for a browser Playwright started itself): one file per download, named by its GUID.",
      "  if ((process.env.FLOW_DL_FIX || \"\").toLowerCase() !== \"off\") {",
      "    try {",
      "      const br = typeof context.browser === \"function\" ? context.browser() : null;",
      "      if (br) {",
      "        fs.mkdirSync(RAW_DIR, { recursive: true });",
      "        const ds = await br.newBrowserCDPSession();",
      "        await ds.send(\"Browser.setDownloadBehavior\", { behavior: \"allowAndName\", downloadPath: RAW_DIR });",
      "        console.log(\"download fix: Chrome saves every download as its own GUID-named file in \" + RAW_DIR + \" (no more overwriting)\");",
      "      }",
      "    } catch (e) { console.log(\"::warning::download fix not applied:\", String(e && e.message).slice(0, 140)); }",
      "  }"
    ])
  },
  {
    name: "download-first-step",
    from: "    await d.saveAs(target).catch((e) => console.log(\"download save failed:\", e.message));",
    to: J([
      "    // FIRST step, no failed save before it: Chrome wrote the file as downloads/raw/<GUID> (Playwright's own copy does not exist, so",
      "    // saveAs would fail with ENOENT). The GUID comes from Playwright's artifact path; the file is copied straight to its tagged name.",
      "    let placed = \"\";",
      "    try {",
      "      let art = \"\";",
      "      try { art = String((await d.path()) || \"\"); } catch (e0) {}",
      "      const guid = art ? path.win32.basename(art) : \"\";",
      "      const cands = [];",
      "      if (art) cands.push(art);",
      "      if (guid) for (const dir of [RAW_DIR, DL_DIR]) cands.push(path.join(dir, guid));",
      "      for (const c of cands) {",
      "        if (c && fs.existsSync(c) && fs.statSync(c).size > 0) { fs.copyFileSync(c, target); placed = c; break; }",
      "      }",
      "    } catch (e1) {}",
      "    if (!placed) {",
      "      // Fallbacks (unchanged): Playwright's own save, then the GUID taken from its ENOENT message.",
      "      await d.saveAs(target).catch((e) => {",
      "        console.log(\"download save failed:\", e.message);",
      "        try {",
      "          const mm = /copyfile '([^']+)'/.exec(String(e.message));",
      "          const guid = mm ? path.win32.basename(mm[1]) : \"\";",
      "          for (const dir of [RAW_DIR, DL_DIR]) {",
      "            const c = guid ? path.join(dir, guid) : \"\";",
      "            if (c && fs.existsSync(c)) { fs.copyFileSync(c, target); console.log(\"download recovered from \" + c); return; }",
      "          }",
      "        } catch (e2) {}",
      "      });",
      "    }"
    ])
  },
  {
    name: "download-check",
    from: "    console.log(\"Saved\", path.basename(target), own ? \"(extension's own name)\" : \"(no extension name found)\");",
    to: J([
      "    if (!fs.existsSync(target)) console.log(\"::warning::Download NOT on disk (image lost): \" + path.basename(target));",
      "    else console.log(\"Saved\", path.basename(target), own ? \"(extension's own name)\" : \"(no extension name found)\");"
    ])
  },
  {
    name: "block-stop-queue (function)",
    from: "  // ZAPI FLOW: one prompt per line",
    to: J([
      "  // Flow blocked this session: stop the extension's queue at once, so it does not keep sending generate requests into a blocked page",
      "  // while the run waits. Best effort: presses a visible Stop / Cancel / Abort button of the extension page, if it has one.",
      "  async function stopExtensionQueue() {",
      "    try {",
      "      if (!ui || ui.isClosed()) return;",
      "      const btn = ui.locator(\"button:visible\").filter({ hasText: /(stop|cancel|abort)/i }).first();",
      "      if (await btn.count()) {",
      "        await btn.click({ timeout: 3000 });",
      "        console.log(\"Block: extension queue stopped with its Stop button\");",
      "        await ui.waitForTimeout(1500);",
      "      } else {",
      "        const labels = await ui.locator(\"button:visible\").allInnerTexts().catch(() => []);",
      "        console.log(\"Block: no Stop button found in the extension page (buttons: \" + labels.map((s) => s.trim().slice(0, 20)).join(\" | \") + \") - its queue may keep running\");",
      "      }",
      "    } catch (e) { console.log(\"Block: could not stop the extension queue:\", String(e && e.message).slice(0, 100)); }",
      "  }",
      "",
      "  // ZAPI FLOW: one prompt per line"
    ])
  },
  {
    name: "block-stop-queue (call)",
    from: "        await flow.screenshot({ path: path.join(DEBUG_DIR, \"blocked.png\") }).catch(() => {});",
    to: J([
      "        await flow.screenshot({ path: path.join(DEBUG_DIR, \"blocked.png\") }).catch(() => {});",
      "        await stopExtensionQueue();"
    ])
  },
  {
    name: "block-waits",
    from: "const BLOCK_WAITS_S = [[90, 150], [240, 360], [360, 540], [480, 720], [600, 900]]; // seconds to wait before retry 1..5",
    to: "const BLOCK_WAITS_S = (() => { try { const a = String(process.env.FLOW_BLOCK_WAITS || \"5-10\").split(\",\").map((x) => x.split(\"-\").map((m) => Math.round(Math.min(10, parseFloat(m)) * 60))); if (a.length && a.every((p) => p.length === 2 && p[0] > 0 && p[1] >= p[0])) { while (a.length < 5) a.push(a[a.length - 1]); return a; } } catch (e) {} return [[300, 600], [300, 600], [300, 600], [300, 600], [300, 600]]; })(); // seconds to wait before retry 1..5 (random 5-10 min each: the whole batch should finish soon)"
  },
  {
    name: "keep-chrome-open",
    from: "  await context.close();",
    to: J([
      "  {",
      "    // Attached (live) Chrome quits when its LAST tab closes. Leave one blank tab open and only disconnect (for a CDP browser,",
      "    // browser.close() ends the connection, not Chrome). A browser that Playwright started itself is closed as before.",
      "    let kept = false;",
      "    try {",
      "      const br = typeof context.browser === \"function\" ? context.browser() : null;",
      "      if (br && (process.env.FLOW_KEEP_CHROME || \"\").toLowerCase() !== \"off\") {",
      "        const pgs = context.pages().filter((p) => !p.isClosed());",
      "        const keep = pgs[0] || null;",
      "        if (keep) {",
      "          await keep.goto(\"about:blank\").catch(() => {});",
      "          for (const p of pgs) { if (p !== keep) await p.close().catch(() => {}); }",
      "          await br.close();",
      "          kept = true;",
      "          console.log(\"Chrome kept open: one blank tab left, this run only disconnected\");",
      "        }",
      "      }",
      "    } catch (e) { console.log(\"Keep-open step failed, closing the usual way:\", String(e && e.message).slice(0, 100)); }",
      "    if (!kept) await context.close();",
      "  }"
    ])
  }
];

for (const p of patches) {
  const n = src.split(p.from).length - 1;
  if (n !== 1) { console.log("::warning::run_flow patch '" + p.name + "' NOT applied (anchor found " + n + " times)"); continue; }
  src = src.replace(p.from, () => p.to);
  console.log("run_flow patch applied: " + p.name);
}

// wait-jitter: the fixed 8 s / 12 s waits (after a reload, after the Start click, in the wait loops) get a random spread.
let jitterN = 0;
src = src.replace(/waitForTimeout\((8000|12000)\)/g, (m, ms) => { jitterN++; return "waitForTimeout(Math.round(" + ms + " * (0.8 + Math.random() * 0.5)))"; });
console.log("run_flow patch applied: wait-jitter (" + jitterN + " fixed waits)");

// wait-online: every flow.goto(...) waits for the internet first (also covers the goto calls added by the patches above).
if ((process.env.FLOW_NET_GATE || "").toLowerCase() !== "off") {
  let gotoN = 0;
  src = src.replace(/\bflow\.goto\(/g, () => { gotoN++; return "gotoOnline(flow, "; });
  src += "\n" + NET_GATE + "\n";
  console.log("run_flow patch applied: wait-online (" + gotoN + " flow.goto calls)");
}

// Compile the patched source as if it were run_flow.js itself (same __dirname, same require paths).
const m = new Module(FILE, module.parent || null);
m.filename = FILE;
m.paths = Module._nodeModulePaths(path.dirname(FILE));
require.cache[FILE] = m;
m._compile(src, FILE);
