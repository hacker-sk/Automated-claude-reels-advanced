// Runs run_flow.js with a few small, named fixes applied to its source IN MEMORY (run_flow.js itself is not changed, so the other
// workflows that start it directly behave exactly as before). Use:  node -r ./use_profile_session.js run_flow_patched.js
//
// WHY: in the first live run Flow showed "Sorry, this image failed to generate" for the throwaway warm-up images. The warm-up only
// looked for the extension's "Done" message, so it waited 3 minutes per image, the extension stayed on GENERATING with its prompt box
// locked, and the REAL batch then died with "Start button stayed disabled" (a message that pointed at the project URL, which was fine).
//
// FIXES (each one is skipped with a ::warning:: if its anchor text is not found exactly once, and the batch then runs unpatched):
//   1. warmup-fail-detect : the warm-up wait also stops when a NEW "failed to generate" card appears in Flow (cards that were already
//                           there before the warm-up image are not counted).
//   2. warmup-fail-stop   : after one failed warm-up image the warm-up stops (no more throwaway images).
//   3. warmup-recover     : after a warm-up that did not finish cleanly, Flow is reloaded and the extension page is opened fresh, so the
//                           real batch starts from a clean queue.
//   4. submit-recover     : if the extension's Start button is still disabled for the real batch, Flow is reloaded, the wanted settings
//                           are applied again and the extension page is reopened, then the prompts are submitted once more.
//   5. submit-message     : the final error says what to look at instead of blaming the project URL.
//   6. download-behavior  : (live/attached browser only) images were generated but never matched to scenes. use_profile_session.js sets
//                           Chrome's download mode to "allow" in the download folder. In that mode Chrome saves every file under the
//                           name the server suggests ("unnamed.webp") and each new image OVERWRITES the previous one, so only the last
//                           image survives and it carries no [sNN] tag. Now Chrome is switched to "allowAndName": every download is a
//                           separate file named by its GUID in downloads/raw. FLOW_DL_FIX=off skips this fix.
//   7. download-first-step: in that mode Playwright's own copy of the download is never written, so download.saveAs always failed with
//                           ENOENT and the image only got its scene-tagged name in a second, "recovered" step. Now the GUID is read
//                           from download.path() and the file Chrome wrote in downloads/raw is copied to the scene-tagged name
//                           ("<time>-[s01]_....jpg") in the FIRST step, with no failed save and no error line. saveAs and the old
//                           ENOENT recovery stay as fallbacks.
//   8. download-check     : the "Saved ..." line only appears when the file really exists; otherwise a ::warning:: names the lost file.
//   9. block-stop-queue   : when Flow shows "We noticed some unusual activity", the extension's queue is stopped at once (its Stop button,
//                           best effort), so it does not keep sending generate requests into a blocked page during the long wait.
//  11. block-waits        : after a block the retries waited only 2, 5.5, 8 and 11 minutes and EVERY retry was blocked again at its first
//                           prompt (5 blocks in 45 minutes in one run). The waits are now 25-30 min, 40-50 min, then 50-60 min, so a
//                           flagged session is left alone for a long time instead of being tried again every few minutes. A retry that
//                           does not fit into the step time budget is skipped (existing rule), the other scenes use the fallback provider.
//  12. keep-chrome-open   : the old Flow tab is closed at the start ("closed 1 old Flow/extension tab(s)") and the batch closed its own tabs at
//                           the end, so the signed-in Chrome had NO tab left and quit ("Chrome stays open" was not true: the next batch
//                           found no browser on port 9333 and was lost). Now one blank tab is left and the run only disconnects.
//                           FLOW_KEEP_CHROME=off switches this off.
//  10. wait-jitter        : the fixed 8 s / 12 s waits around reloads and the Start click get a random spread of -20% to +30%, so the
//                           timing of the actions is not identical every time.
const fs = require("fs");
const path = require("path");
const Module = require("module");

const FILE = path.join(__dirname, "run_flow.js");
let src = fs.readFileSync(FILE, "utf8").replace(/\r\n/g, "\n");
const J = (a) => a.join("\n");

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
    to: "const BLOCK_WAITS_S = [[1500, 1800], [2400, 3000], [3000, 3600], [3000, 3600], [3000, 3600]]; // seconds to wait before retry 1..5 (long: short waits were blocked again every time)"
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

// Compile the patched source as if it were run_flow.js itself (same __dirname, same require paths).
const m = new Module(FILE, module.parent || null);
m.filename = FILE;
m.paths = Module._nodeModulePaths(path.dirname(FILE));
require.cache[FILE] = m;
m._compile(src, FILE);
