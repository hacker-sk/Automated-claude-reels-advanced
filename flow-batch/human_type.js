"use strict";
// Human-like typing, one key at a time (used by the direct Flow engine for every prompt and by pause_browse.js for the search boxes of the
// sites it visits).
//
// What it does, the way a person at a keyboard does:
//   - a personal speed for each text (about 85-150 ms per key) that drifts a little from word to word, and short bursts of 3-6 faster words;
//   - every key has its own delay: common letter pairs are quicker, capitals / digits / punctuation slower, the first letter of a word a bit slower;
//   - pauses: a short one between some words, longer ones after commas and full stops, and every 8-20 words a "thinking" pause of 1-3 s;
//   - hesitation INSIDE a word: now and then (long words) it stops after 2-5 letters for a third of a second or more, then finishes the word;
//   - SUDDEN STOPS (2026-12-17, long landscape video only): in about 6 of 10 prompts (random, not every prompt) the typing stops dead somewhere in the
//     middle of the text, anywhere, also inside a word, for a random 1 to 10 seconds, then goes on. A prompt that gets stops gets 1 to 4 of them
//     (about 35% one, 35% two, 22% three, 8% four), each at its own random place and with its own random wait. Only texts of 200 characters or more
//     (the prompts, not the search words typed on the sites visited in the pauses). Switch: FLOW_TYPE_STOPS = auto (default: on when the run has
//     LONG_BUDGET_MIN, which only the long landscape video workflow sets, so the Hindi Shorts are not changed) | on | off.
//   - typos (2026-12-15: 0 to 5): each text gets its own number of typos, 0 to 5 (about 15% none, 20% one, 20% two, 20% three, 15% four,
//     10% five), at random places (never in the first 3 characters). A typo hits a neighbouring key, sometimes one or two more letters follow,
//     then it notices, waits, deletes with Backspace and types the right letters. maxTypos (default 5) is the upper limit; with maxTypos 1 the
//     text gets exactly one;
//   - at the end the focused box is read back; if it does not hold the exact text (a typo that was not removed, a dropped key, an editor that
//     changed something) the box is emptied and the full text is inserted at once, so a wrong prompt is never sent.
// typeText(page, text, { typos: true|false, maxTypos: 5, verify: true|false, log: true|false, stops: true|false })
// Needs only page.keyboard (Playwright). Throws only when the page is gone.
const rand = (a, b) => a + Math.random() * (b - a);
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5; // bell shaped, about -1 .. 1
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Keys next to a letter on a QWERTY keyboard (for believable typos).
const NEAR = { q: "wa", w: "qes", e: "wrd", r: "etf", t: "ryg", y: "tuh", u: "yij", i: "uok", o: "ipl", p: "ol", a: "qsz", s: "awdx", d: "sefc", f: "drgv", g: "fthb", h: "gyjn", j: "hukm", k: "jilm", l: "kop", z: "asx", x: "zsdc", c: "xdfv", v: "cfgb", b: "vghn", n: "bhjm", m: "njk" };
const COMMON = new Set(["th", "he", "in", "er", "an", "re", "on", "at", "en", "nd", "ti", "es", "or", "te", "of", "ed", "is", "it", "al", "ar", "st", "to", "nt", "ng", "se", "ha", "as", "ou", "io", "le", "ve", "co", "me", "de", "hi", "ri", "ro", "ic", "ne", "ea", "ra", "ce"]);
const isWordChar = (c) => /[\p{L}\p{N}'’-]/u.test(c);

// What the focused box holds now (null when the focus is not on an input / textarea / editable element).
async function focusedText(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    if (!(el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return null;
    return String(("value" in el && typeof el.value === "string") ? el.value : (el.innerText || el.textContent || ""));
  }).catch(() => null);
}

// Are the sudden stops on for this call? (see the header: FLOW_TYPE_STOPS auto | on | off)
function stopsWanted(o) {
  if (o.stops === true) return true;
  if (o.stops === false) return false;
  const m = String(process.env.FLOW_TYPE_STOPS || "auto").trim().toLowerCase();
  if (m === "on") return true;
  if (m === "off") return false;
  return !!String(process.env.LONG_BUDGET_MIN || "").trim();
}

async function typeText(page, text, opts) {
  const o = opts || {};
  const s = String(text);
  const kb = page.keyboard;
  const st = { base: rand(85, 150), tempo: 1, burst: 0, mult: 1 };
  const maxTypos = o.typos === false ? 0 : (Number.isFinite(o.maxTypos) ? o.maxTypos : 5);
  let typos = 0, inWord = false, wordPos = 0, hesitateAt = -1, wordsSinceThink = 0, thinkAt = Math.round(rand(8, 20)), prev = "";
  const t0 = Date.now();

  // How many typos this text gets (0-5, random) and where: chosen before typing starts.
  const eligible = [];
  for (let k = 3; k < s.length; k++) if (/[a-z]/.test(s[k]) && NEAR[s[k]]) eligible.push(k);
  let target = 0;
  if (maxTypos > 0) {
    if (maxTypos === 1) target = 1;
    else { const r = Math.random(); const n = r < 0.15 ? 0 : r < 0.35 ? 1 : r < 0.55 ? 2 : r < 0.75 ? 3 : r < 0.9 ? 4 : 5; target = Math.min(maxTypos, n); }
  }
  const typoAt = new Set();
  for (let guard = 0; typoAt.size < Math.min(target, eligible.length) && guard < 400; guard++) typoAt.add(eligible[Math.floor(Math.random() * eligible.length)]);

  // Sudden stops: decided before typing starts. About 6 of 10 long texts get 1-4 stops at random places, each 1-10 s (never in the first or the
  // last 10 characters). FLOW_TYPE_STOPS_SCALE only shortens the waits for tests.
  const stopAt = new Map();
  if (stopsWanted(o) && s.length >= 200 && Math.random() < 0.6) {
    const sc = parseFloat(process.env.FLOW_TYPE_STOPS_SCALE);
    const scale = Number.isFinite(sc) && sc >= 0 ? sc : 1;
    const r = Math.random();
    const n = r < 0.35 ? 1 : r < 0.7 ? 2 : r < 0.92 ? 3 : 4;
    for (let guard = 0; stopAt.size < n && guard < 200; guard++) stopAt.set(Math.floor(rand(10, s.length - 10)), Math.round(rand(1000, 10000) * scale));
  }
  let stopMs = 0, stopsDone = 0;

  const delayFor = (p, ch) => {
    let d = st.base * st.tempo * st.mult * (1 + gauss() * 0.35);
    const pair = (p + ch).toLowerCase();
    if (COMMON.has(pair)) d *= 0.8;
    if (p && p.toLowerCase() === ch.toLowerCase() && /[a-z]/i.test(ch)) d *= 1.25; // same key twice in a row
    if (/[A-Z]/.test(ch)) d *= rand(1.3, 1.8);
    else if (/[0-9]/.test(ch)) d *= rand(1.2, 1.6);
    else if (/[^\w\s]/.test(ch)) d *= rand(1.3, 2.0);
    if (inWord && wordPos <= 1) d *= rand(1.1, 1.4); // the first letter of a word
    return Math.max(32, d);
  };

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const wc = isWordChar(ch);
    if (wc && !inWord) {
      inWord = true;
      wordPos = 0;
      let j = i;
      while (j < s.length && isWordChar(s[j])) j++;
      const len = j - i;
      hesitateAt = (len >= 5 && Math.random() < 0.05) ? Math.floor(rand(2, Math.min(len - 1, 5) + 0.99)) : -1;
      st.tempo = clamp(st.tempo + gauss() * 0.08, 0.7, 1.45); // the speed wanders from word to word
      if (st.burst > 0) { st.burst--; st.mult = 0.7; }
      else { st.mult = 1; if (Math.random() < 0.1) st.burst = Math.floor(rand(3, 7)); }
    } else if (!wc && inWord) {
      inWord = false;
      wordsSinceThink++;
    }

    // a typo (at one of the places chosen above): a neighbouring key, maybe a letter or two more, then it is noticed and corrected
    if (typos < maxTypos && wc && typoAt.has(i) && NEAR[ch]) {
      const wrong = NEAR[ch][Math.floor(Math.random() * NEAR[ch].length)];
      await kb.type(wrong);
      await sleep(delayFor(prev, wrong));
      const extra = Math.random() < 0.55 ? 0 : 1 + Math.floor(Math.random() * 2);
      let done = 0;
      for (let k = 1; k <= extra && i + k < s.length; k++) {
        await kb.type(s[i + k]);
        done++;
        await sleep(delayFor(s[i + k - 1], s[i + k]));
      }
      await sleep(rand(220, 700)); // noticing it
      for (let n = 0; n < 1 + done; n++) { await kb.press("Backspace"); await sleep(rand(60, 150)); }
      await sleep(rand(120, 320));
      typos++;
    }

    await kb.type(ch);
    if (wc) wordPos++;
    if (i === s.length - 1) break;

    // a sudden stop in the middle of the text (see the header): the hands leave the keyboard for 1-10 s
    if (stopAt.has(i)) { const w = stopAt.get(i); stopMs += w; stopsDone++; await sleep(w); }

    let d = delayFor(prev, ch);
    prev = ch;
    if (inWord && wc && wordPos === hesitateAt) d += rand(300, 900); // stops in the middle of a word
    if (ch === " ") {
      if (Math.random() < 0.05) d += rand(150, 500);
      if (wordsSinceThink >= thinkAt) { d += rand(900, 2800); wordsSinceThink = 0; thinkAt = Math.round(rand(8, 20)); }
    } else if (/[,;:]/.test(ch)) {
      d += rand(220, 700);
    } else if (/[.!?]/.test(ch) && (i + 1 >= s.length || /\s/.test(s[i + 1]))) {
      d += rand(450, 1400);
    }
    await sleep(d);
  }

  // Read the box back: a wrong prompt must never be sent.
  let replaced = false;
  if (o.verify !== false) {
    const got = await focusedText(page);
    const norm = (v) => String(v || "").replace(/\s+/g, " ").trim();
    if (got !== null && norm(got) && norm(got) !== norm(s)) {
      console.log("::warning::Human typing: the box does not hold the exact text (" + norm(got).length + " of " + norm(s).length + " characters) - replacing it with the full text at once");
      await kb.press("Control+A");
      await kb.press("Backspace");
      await kb.insertText(s);
      replaced = true;
    }
  }
  const ms = Date.now() - t0;
  if (o.log !== false) console.log("Human typing: " + s.length + " characters in " + Math.round(ms / 1000) + " s, " + typos + " typo(s) corrected" + (stopsDone ? ", " + stopsDone + " sudden stop(s) of 1-10 s (" + Math.round(stopMs / 1000) + " s in total)" : "") + (replaced ? ", box replaced by the full text" : ""));
  return { ms, typos, replaced, stops: stopsDone, stopMs };
}

module.exports = { typeText };
