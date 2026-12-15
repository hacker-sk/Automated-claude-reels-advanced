const fs = require("fs");
const path = require("path");

const ROLES = ["button", "menuitem", "option", "tab", "radio", "menuitemradio", "switch", "checkbox"];
const LAYER_SEL = '[role="dialog"],[role="menu"],[role="listbox"],[popover],[data-radix-popper-content-wrapper],.mdc-menu-surface';

function esc(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// Image shapes you can ask for. "icon" is the text Flow shows on the composer chip for that ratio.
const ASPECTS = {
  portrait:  { label: "9:16", icon: "crop_9_16",        ratio: 9 / 16 },
  "9:16":    { label: "9:16", icon: "crop_9_16",        ratio: 9 / 16 },
  landscape: { label: "16:9", icon: "crop_16_9",        ratio: 16 / 9 },
  "16:9":    { label: "16:9", icon: "crop_16_9",        ratio: 16 / 9 },
  square:    { label: "1:1",  icon: "crop_square",      ratio: 1 },
  "1:1":     { label: "1:1",  icon: "crop_square",      ratio: 1 },
  "3:4":     { label: "3:4",  icon: "crop_portrait",    ratio: 3 / 4 },
  "4:3":     { label: "4:3",  icon: "crop_landscape",   ratio: 4 / 3 }
};
function resolveAspect(name) {
  return ASPECTS[String(name === undefined || name === null || name === "" ? "portrait" : name).trim().toLowerCase()] || null;
}
// True when an image's real width/height matches the requested ratio (10% tolerance).
function matchesAspect(size, asp) {
  if (!size || !size.w || !size.h) return true;
  return Math.abs((size.w / size.h) / asp.ratio - 1) < 0.1;
}

// Click the first visible control matching `re` by role, then by text. `scope` is a page or a locator.
async function tryClick(scope, re, timeout) {
  for (const role of ROLES) {
    const l = scope.getByRole(role, { name: re });
    if (!(await l.count().catch(() => 0))) continue;
    try { await l.first().click({ timeout: timeout || 2500 }); return role; } catch (e) {}
  }
  const t = scope.getByText(re);
  if ((await t.count().catch(() => 0)) > 0) {
    try { await t.last().click({ timeout: timeout || 2500 }); return "text"; } catch (e) {}
  }
  return null;
}

async function layerText(pg) {
  return pg.evaluate((sel) => [...document.querySelectorAll(sel)].map((e) => e.innerText).join("\n---\n").slice(0, 3000), LAYER_SEL).catch(() => "");
}

// The composer chip reads like "Nano Banana 2 Lite crop_9_16 x1". The model dropdown inside the popover
// ("Nano Banana 2 Lite arrow_drop_down") must not be mistaken for it, so prefer the button that shows crop_/xN.
async function composerChip(pg) {
  const b = pg.getByRole("button", { name: /nano banana|imagen|banana|veo|omni/i });
  const n = await b.count().catch(() => 0);
  for (let i = n - 1; i >= 0; i--) {
    const t = await b.nth(i).innerText().catch(() => "");
    if (/crop_|\bx\s*\d\b/i.test(t)) return b.nth(i);
  }
  if (n > 0) return b.last();
  // Same search by visible text, not by accessible name: also finds the chip when Flow gives it another aria-label.
  const f = pg.locator('button,[role="button"]').filter({ hasText: /nano banana|imagen|veo|omni/i });
  const fn = await f.count().catch(() => 0);
  for (let i = fn - 1; i >= 0; i--) {
    const t = await f.nth(i).innerText().catch(() => "");
    if (/crop_|\bx\s*\d\b/i.test(t)) return f.nth(i);
  }
  if (fn > 0) return f.last();
  const t = pg.getByText(/nano banana|imagen|veo/i);
  if ((await t.count().catch(() => 0)) > 0) return t.last();
  return null;
}
async function chipText(pg) {
  const c = await composerChip(pg);
  return c ? (await c.innerText().catch(() => "")).replace(/\s+/g, " ").trim() : "";
}

// A chip is only trustworthy when it shows BOTH the ratio icon and the image count.
function chipReadable(t) {
  return /crop_/.test(t || "") && /\bx\s*\d\b/i.test(t || "");
}

// Model names are matched loosely so "Nano Banana Lite" also matches a label such as "Nano Banana 2 Lite".
function modelRegex(model) {
  return new RegExp(String(model).trim().split(/\s+/).map(esc).join(".{0,12}?"), "i");
}

async function popoverOpen(pg) {
  return (await pg.getByText(/^(16:9|4:3|1:1|3:4|9:16)$/).count().catch(() => 0)) > 0;
}

// Closes the settings popover (Escape closes an open dropdown first, then the popover). The composer chip must only be
// read while this has returned, otherwise the popover's own model dropdown can be read instead of the chip.
async function closePopover(pg) {
  for (let i = 0; i < 3; i++) {
    if (!(await popoverOpen(pg))) return true;
    await pg.keyboard.press("Escape").catch(() => {});
    await pg.waitForTimeout(500);
  }
  return !(await popoverOpen(pg));
}

// ---------------------------------------------------------------------------------------------------------------------------------
// FLOW'S SETTINGS POPOVER, current layout (seen in the debug files of 2026-12-13): "Image | Video" tabs, then a RATIO DROPDOWN
// ("16:9 arrow_drop_down"), a MODEL DROPDOWN ("Nano Banana 2 Lite arrow_drop_down") and the count buttons x1 x2 x3 x4.
// The ratio and the model are therefore NOT lists of buttons any more: the dropdown must be opened first, then the option picked.
// The old way (click a button named "9:16") found nothing, so the ratio never changed and the model only changed by luck.
// ---------------------------------------------------------------------------------------------------------------------------------

// Marks the dropdown button of the popover (kind "ratio" or "model") with data-cw-trigger so it can be clicked exactly.
// The composer chip is never marked: it shows "xN", the dropdown buttons show "arrow_drop_down".
async function tagTrigger(pg, kind) {
  return pg.evaluate((kind) => {
    document.querySelectorAll("[data-cw-trigger]").forEach((e) => e.removeAttribute("data-cw-trigger"));
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const txt = (e) => (e.innerText || e.textContent || "").replace(/\s+/g, " ").trim();
    const re = kind === "ratio" ? /\b\d{1,2}:\d{1,2}\b/ : /nano banana|imagen|veo|omni|banana/i;
    const all = [...document.querySelectorAll('button,[role="button"],[role="combobox"],[aria-haspopup]')].filter((e) => vis(e) && re.test(txt(e)) && !/\bx\s*\d\b/i.test(txt(e)));
    let cands = all.filter((e) => /arrow_drop_down|arrow_drop_up/.test(txt(e)));
    if (!cands.length) cands = all.filter((e) => e.getAttribute("aria-haspopup") || e.getAttribute("aria-expanded") !== null);
    cands.sort((a, b) => txt(a).length - txt(b).length);
    if (!cands.length) return false;
    cands[0].setAttribute("data-cw-trigger", kind);
    return true;
  }, kind).catch(() => false);
}

// Opens the ratio or model dropdown. Returns true when its button was found and clicked.
async function openDropdown(pg, kind) {
  if (!(await tagTrigger(pg, kind))) return false;
  try {
    await pg.locator('[data-cw-trigger="' + kind + '"]').first().click({ timeout: 3000 });
  } catch (e) { return false; }
  await pg.waitForTimeout(800);
  return true;
}

// Picks an option of the open dropdown (menu item / option / radio first, then text inside the newest pop-up layer).
async function pickOption(pg, re) {
  for (const role of ["menuitemradio", "menuitem", "option", "radio"]) {
    const l = pg.getByRole(role, { name: re });
    if (!(await l.count().catch(() => 0))) continue;
    try { await l.last().click({ timeout: 2500 }); return role; } catch (e) {}
  }
  const layers = pg.locator(LAYER_SEL);
  const ln = await layers.count().catch(() => 0);
  for (let i = ln - 1; i >= 0; i--) {
    const t = layers.nth(i).getByText(re);
    if (!(await t.count().catch(() => 0))) continue;
    try { await t.last().click({ timeout: 2500 }); return "layer-text"; } catch (e) {}
  }
  return null;
}

// Makes sure the settings popover is open (a dropdown choice can close it).
async function ensureOpen(pg) {
  if (await popoverOpen(pg)) return true;
  const c = await composerChip(pg);
  if (!c) return false;
  await c.click({ timeout: 3000 }).catch(() => {});
  await pg.waitForTimeout(900);
  return popoverOpen(pg);
}

// Writes what an open dropdown looks like (text + screenshot), so the next run shows the real option names. Never throws.
async function dumpDropdown(pg, debugDir, name) {
  try {
    fs.writeFileSync(path.join(debugDir, "02c-dropdown-" + name + ".txt"), await layerText(pg));
    await pg.screenshot({ path: path.join(debugDir, "02c-dropdown-" + name + ".png") }).catch(() => {});
  } catch (e) {}
}

// The composer chip was not found: write what the page looks like (screenshot + visible buttons + open dialogs) so the cause can be seen.
// At most 4 times per run. Never throws.
let CHIP_DUMPS = 0;
async function dumpChipMissing(pg, debugDir, tag) {
  if (CHIP_DUMPS >= 4) return;
  CHIP_DUMPS += 1;
  try {
    const base = path.join(debugDir, "chip-missing-" + CHIP_DUMPS + tag);
    await pg.screenshot({ path: base + ".png" }).catch(() => {});
    const info = await pg.evaluate(() => {
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const lab = (e) => ((e.getAttribute("aria-label") || "") + " | " + (e.textContent || "")).replace(/\s+/g, " ").trim().slice(0, 80);
      return {
        url: location.href,
        title: document.title,
        dialogs: [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]')].filter(vis).map((d) => (d.innerText || "").replace(/\s+/g, " ").trim().slice(0, 400)),
        buttons: [...document.querySelectorAll('button,[role="button"]')].filter(vis).map(lab).slice(0, 80)
      };
    }).catch(() => ({}));
    fs.writeFileSync(base + ".json", JSON.stringify(info, null, 2));
  } catch (e) {}
}

// Flow's composer has two modes. In Flow Agent mode the box says "Describe your goal" (greeting "Hey <n>, what do you want to create?"),
// the sparkle switch "Flow agent" sits at its right end and there is NO model / ratio / count chip, so the prompts would go to the agent,
// not to the image generator. This presses the "Flow agent" switch once to leave agent mode. It is only called when the chip is missing, so a
// switch that is already off is never pressed. Never throws. Returns true when the switch was pressed.
async function turnAgentOff(pg, note) {
  try {
    const tog = pg.locator('[aria-label*="flow agent" i]').first();
    if (!(await tog.count().catch(() => 0))) { note("Flow agent switch not found"); return false; }
    const goal = (await pg.getByPlaceholder(/describe your goal/i).count().catch(() => 0)) + (await pg.getByText(/describe your goal/i).count().catch(() => 0));
    await tog.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
    await tog.click({ timeout: 3000 });
    note("Flow agent mode looks ON (no settings chip" + (goal ? ", 'Describe your goal' box" : "") + ") - pressed the Flow agent switch to turn it off");
    return true;
  } catch (e) {
    note("Flow agent switch press failed: " + String(e && e.message).split("\n")[0].slice(0, 160));
    return false;
  }
}

// REDESIGNED FLOW (new Google account, Dec 15): the agent is a SIDE PANEL on the right ("Untitled session", "Hi <name> What would you like to
// create?", "Agent settings", "Open session history") with its own prompt box, and the normal composer with the settings chip
// (model / ratio / count) is NOT on the page while that panel is open. Prompts typed then go to the AGENT: it answers with a chat message
// ("Using your default model Nano Banana 3 and default count setting of 2x, I'll generate 2 images ..."), is slow (150-210 s per prompt,
// 10-minute timeouts) and often ends in "Something went wrong". The panel is closed with its "Close" button (icon right_panel_close),
// which brings the normal composer back. A panel that is already closed has no such button, so nothing is pressed then.
// Never throws. Returns true when the close button was pressed.
async function closeAgentPanel(pg, note) {
  try {
    const btn = pg.locator('button:has-text("right_panel_close"),[role="button"]:has-text("right_panel_close")').locator("visible=true").first();
    if (!(await btn.count().catch(() => 0))) return false;
    await btn.click({ timeout: 3000 });
    note("Flow agent side panel was open (prompts would go to the agent) - pressed its Close button");
    await pg.waitForTimeout(2500);
    return true;
  } catch (e) {
    note("Flow agent side panel close failed: " + String(e && e.message).split("\n")[0].slice(0, 160));
    return false;
  }
}

// Sets Agent off, model, aspect ratio and image count, then CHECKS the composer chip. Never throws.
// want = { agent, model, aspect, count }. Result.verdict: "ok" | "wrong" (chip shows other values) | "unknown" (chip unreadable).
// Settings are only "verified" when a readable chip shows the wanted model, ratio and count; anything unreadable is "unknown".
async function applyFlowSettings(pg, want, debugDir) {
  const asp = resolveAspect(want.aspect);
  const res = { want, ratio: asp && asp.label, steps: [], verified: false, verdict: "unknown" };
  const note = (s) => { res.steps.push(s); console.log("Settings:", s); };
  try {
    if (!asp) { note("unknown aspect '" + want.aspect + "' (use portrait, landscape, square, 3:4, 4:3)"); res.verdict = "wrong"; return res; }
    const modelRe = modelRegex(want.model);
    const ratioRe = new RegExp("(^|\\s)" + esc(asp.label) + "\\s*$");
    const countRe = new RegExp("^\\s*x\\s*" + Number(want.count) + "\\s*$", "i");
    const check = (t) => ({ model: modelRe.test(t || ""), icon: (t || "").indexOf(asp.icon) !== -1, count: new RegExp("\\bx\\s*" + Number(want.count) + "\\b", "i").test(t || "") });

    await closePopover(pg);
    res.chipBefore = await chipText(pg);
    // The text found may not be the chip at all (in the agent side panel the search can hit the agent's own chat message). A readable chip
    // shows the ratio icon and the count. Without one, first close the agent side panel, which brings the normal composer back.
    if (!chipReadable(res.chipBefore) && want.agent === "off") {
      if (await closeAgentPanel(pg, note)) {
        res.chipBefore = await chipText(pg);
        if (chipReadable(res.chipBefore)) note("agent side panel closed, the settings chip is back");
      }
    }
    if (!res.chipBefore) {
      // A pop-up that covers the page hides the chip from the page's accessibility tree. Record the page, click such pop-ups away, look again.
      note("composer settings chip not found - checking for a pop-up that covers the page");
      await dumpChipMissing(pg, debugDir, "a");
      let clicks = 0;
      try {
        const pr = require("./project_rotation");
        clicks += await pr.dismissWelcome(pg, null);
        clicks += await pr.dismissDialogs(pg, null);
      } catch (e) {}
      if (clicks) note(clicks + " pop-up click(s) made");
      await pg.waitForTimeout(2000);
      res.chipBefore = await chipText(pg);
      // Still no chip: the composer is probably in Flow Agent mode (no chip there). Turn the agent switch off and look again.
      if (!res.chipBefore && want.agent === "off") {
        if (await turnAgentOff(pg, note)) {
          await pg.waitForTimeout(2500);
          res.chipBefore = await chipText(pg);
          if (res.chipBefore) note("agent mode is off now, the settings chip is back");
        }
      }
      if (!res.chipBefore) {
        await dumpChipMissing(pg, debugDir, "b");
        note("composer settings chip not found (is the Flow project open?) - see chip-missing-*.png/json in the debug folder");
        return res;
      }
    }
    note("chip before: " + res.chipBefore);

    if (want.agent === "off") {
      const ag = pg.getByRole("button", { name: /^agent$/i });
      if ((await ag.count().catch(() => 0)) > 0) {
        const st = await ag.first().evaluate((e) => ({ p: e.getAttribute("aria-pressed"), c: e.getAttribute("aria-checked"), s: e.getAttribute("data-state"), cls: String(e.className).slice(0, 80) })).catch(() => ({}));
        res.agentAttrs = st;
        const on = st.p === "true" || st.c === "true" || st.s === "on" || st.s === "checked";
        if (on) { await ag.first().click({ timeout: 2500 }).catch(() => {}); note("Agent was ON - clicked to turn off"); }
        else note("Agent not detected as ON (attrs: " + JSON.stringify(st) + ")");
      } else note("Agent control not found");
    }

    let chip = res.chipBefore;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (attempt > 1) {
        // Re-read the chip only with the popover closed, so correct settings are never clicked again by mistake.
        await closePopover(pg);
        chip = await chipText(pg);
        note("chip re-read: " + (chip || "(unreadable)"));
      }
      if (!chipReadable(chip)) { note("chip not readable - not clicking blindly, settings stay unverified"); break; }
      const ok = check(chip);
      if (ok.model && ok.icon && ok.count) { note("settings already correct"); break; }
      note("attempt " + attempt + " needs: " + [!ok.model && "model", !ok.icon && "ratio", !ok.count && "count"].filter(Boolean).join("+"));

      const c = await composerChip(pg);
      if (!c) { note("chip vanished"); break; }
      await c.click({ timeout: 3000 }).catch(() => {});
      await pg.waitForTimeout(900);

      if (attempt === 1) {
        fs.writeFileSync(path.join(debugDir, "02b-settings-popover-text.txt"), await layerText(pg));
        await pg.screenshot({ path: path.join(debugDir, "02b-settings-open.png") }).catch(() => {});
        const html = await pg.evaluate(() => {
          const el = [...document.querySelectorAll("div,section")].reverse().find((e) => /generating will use/i.test(e.innerText || "") && (e.innerText || "").length < 400);
          let p = el; for (let i = 0; i < 2 && p && p.parentElement; i++) p = p.parentElement;
          return p ? p.outerHTML.slice(0, 9000) : "";
        }).catch(() => "");
        fs.writeFileSync(path.join(debugDir, "02b-popover.html"), html);
      }

      // 1) MODEL: open the model dropdown, pick the wanted model.
      if (!ok.model) {
        await ensureOpen(pg);
        let r = null;
        if (await openDropdown(pg, "model")) {
          if (attempt === 1) await dumpDropdown(pg, debugDir, "model");
          r = await pickOption(pg, modelRe);
          note("model dropdown pick: " + r);
          if (!r) await pg.keyboard.press("Escape").catch(() => {});
        } else {
          // Older layout (no dropdown button found): the model is a plain control inside the popover.
          const layer = pg.locator(LAYER_SEL);
          const scope = (await layer.count().catch(() => 0)) > 0 ? layer.last() : pg;
          r = await tryClick(scope, modelRe);
          note("model click (old layout): " + r);
        }
        await pg.waitForTimeout(800);
      }
      // 2) RATIO: open the ratio dropdown, pick the wanted ratio.
      if (!ok.icon) {
        await ensureOpen(pg);
        let r = null;
        if (await openDropdown(pg, "ratio")) {
          if (attempt === 1) await dumpDropdown(pg, debugDir, "ratio");
          r = await pickOption(pg, ratioRe);
          note("ratio " + asp.label + " dropdown pick: " + r);
          if (!r) await pg.keyboard.press("Escape").catch(() => {});
        } else {
          r = await tryClick(pg, ratioRe);
          note("ratio " + asp.label + " click (old layout): " + r);
        }
        await pg.waitForTimeout(600);
      }
      // 3) COUNT: the buttons x1 x2 x3 x4.
      if (!ok.count) {
        await ensureOpen(pg);
        note("count x" + want.count + " click: " + (await tryClick(pg, countRe)));
        await pg.waitForTimeout(500);
      }
    }

    await closePopover(pg);
    res.chipAfter = await chipText(pg);
    note("chip after: " + (res.chipAfter || "(unreadable)"));
    const fin = check(res.chipAfter);
    const readable = chipReadable(res.chipAfter);
    res.verified = readable && fin.model && fin.icon && fin.count;
    res.verdict = res.verified ? "ok" : (readable ? "wrong" : "unknown");
    await pg.screenshot({ path: path.join(debugDir, "02b-settings-after.png") }).catch(() => {});
  } catch (e) {
    note("settings error: " + String(e && e.message).slice(0, 200));
  }
  return res;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Thinking level + credits. The same settings popover also holds "Thinking level  Low | Medium | High" and the line
// "Generating will use N credits". Used by the warm-up (random thinking level, credit check) and to put the level back afterwards.
// ---------------------------------------------------------------------------------------------------------------------------------
const THINK_LEVELS = ["Low", "Medium", "High"];

async function openPopover(pg) {
  if (await popoverOpen(pg)) return true;
  const c = await composerChip(pg);
  if (!c) return false;
  await c.click({ timeout: 3000 }).catch(() => {});
  await pg.waitForTimeout(900);
  return popoverOpen(pg);
}

// Reads the open popover: { supported, selected, credits }. supported = the three Low/Medium/High buttons exist (not every model has
// a thinking level). selected = the highlighted one (aria state first, else the one button whose background differs), or null when unreadable.
// credits = the number in "Generating will use N credits", or null when that line is not there.
async function readPopoverExtras(pg) {
  return pg.evaluate((levels) => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const txt = (e) => (e.textContent || "").replace(/\s+/g, " ").trim();
    const btns = [...document.querySelectorAll('button,[role="button"],[role="radio"],[role="tab"],[role="option"]')].filter(vis);
    const found = levels.map((n) => ({ n, el: btns.find((e) => txt(e).toLowerCase() === n.toLowerCase()) })).filter((i) => i.el);
    let selected = null;
    if (found.length === levels.length) {
      const on = (e) => ["aria-pressed", "aria-checked", "aria-selected"].some((a) => e.getAttribute(a) === "true") || /^(on|checked|active|selected)$/i.test(e.getAttribute("data-state") || "");
      const byAttr = found.filter((i) => on(i.el));
      if (byAttr.length === 1) selected = byAttr[0].n;
      else {
        const bg = (e) => {
          for (let n = e, k = 0; n && k < 3; n = n.parentElement, k++) {
            const c = getComputedStyle(n).backgroundColor;
            if (c && c !== "transparent" && !/rgba\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(c)) return c;
          }
          return "none";
        };
        const bgs = found.map((i) => bg(i.el));
        const uniq = bgs.filter((c, i) => bgs.indexOf(c) === i);
        if (uniq.length === 2) {
          const lone = uniq.find((c) => bgs.filter((x) => x === c).length === 1);
          if (lone) selected = found[bgs.indexOf(lone)].n;
        }
      }
    }
    const m = /generating will use\s+(\d+)\s+credits?/i.exec(document.body.innerText || "");
    return { supported: found.length === levels.length, selected, credits: m ? parseInt(m[1], 10) : null };
  }, THINK_LEVELS).catch(() => ({ supported: false, selected: null, credits: null }));
}

// Opens the popover, reads it, closes it. Never throws. Returns { opened, supported, selected, credits }.
async function readPopoverState(pg) {
  const out = { opened: false, supported: false, selected: null, credits: null };
  try {
    out.opened = await openPopover(pg);
    if (out.opened) Object.assign(out, await readPopoverExtras(pg));
  } catch (e) {}
  await closePopover(pg).catch(() => {});
  return out;
}

// Sets the thinking level (Low / Medium / High) and reports the credits line. Never throws.
// Result: { level, supported, selected, credits, ok }. ok = the level is set, or the model has no thinking level, or the highlight
// could not be read (then the click was still made).
async function setThinkingLevel(pg, level) {
  const out = { level, supported: false, selected: null, credits: null, ok: false };
  try {
    if (!(await openPopover(pg))) return out;
    let ex = await readPopoverExtras(pg);
    out.supported = ex.supported;
    if (ex.supported && level && ex.selected !== level) {
      const layer = pg.locator(LAYER_SEL);
      const scope = (await layer.count().catch(() => 0)) > 0 ? layer.last() : pg;
      const re = new RegExp("^\\s*" + esc(level) + "\\s*$", "i");
      const r = (await tryClick(scope, re)) || (await tryClick(pg, re));
      console.log("Settings: thinking level " + level + " click: " + r);
      await pg.waitForTimeout(700);
      ex = await readPopoverExtras(pg);
    }
    out.selected = ex.selected;
    out.credits = ex.credits;
    out.ok = !ex.supported || !level || ex.selected === level || ex.selected === null;
  } catch (e) {
    console.log("Settings: thinking level error: " + String(e && e.message).slice(0, 160));
  }
  await closePopover(pg).catch(() => {});
  return out;
}

module.exports = { applyFlowSettings, resolveAspect, matchesAspect, ASPECTS, THINK_LEVELS, setThinkingLevel, readPopoverState };
