// Cooldown / warm-up helpers for run_flow.js.
// Before the real images, Flow gets 2-3 throwaway generations, EACH with its own random settings taken from the Flow settings panel
// (ratio, model, thinking level, image count x1-x4) and its OWN randomly built prompt (no fixed prompt list: subject + place + style +
// light are combined at random, so two runs almost never send the same text). They are never kept. Afterwards run_flow.js switches
// Flow back to the wanted settings, like a person would.
const { resolveAspect } = require("./flow_helpers");

function esc(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// Same loose model matching as flow_helpers.js: "Nano Banana Lite" also matches "Nano Banana 2 Lite".
function looseModelRe(model) {
  return new RegExp(String(model).trim().split(/\s+/).map(esc).join(".{0,12}?"), "i");
}

// ---- Random throwaway prompts: built fresh from parts every time, never from a fixed list of whole prompts. ----
const SUBJECTS = ["a red apple", "a small paper boat", "a cozy reading chair", "a lone lighthouse", "a bowl of oranges", "a bicycle", "a cup of tea with steam rising", "a single oak tree", "a sleeping cat", "a stack of old books", "a wooden bridge", "a hot air balloon", "a pair of rain boots", "a coffee pot on a stove", "a snowy cabin", "a fishing boat", "a field of sunflowers", "a vintage camera", "a potted cactus", "a street lamp", "a red umbrella", "a flock of birds", "a mountain trail", "a small windmill", "a picnic basket", "a garden gate", "a glass jar of fireflies", "a quiet train station", "a market stall of fruit", "a paper kite", "a row of colorful houses", "a rowing boat", "a wooden swing", "a tiny greenhouse", "a stone well", "a snow-covered bench", "a desk with a lamp and a notebook", "a violin on a chair", "a puppy on a doorstep", "a basket of fresh bread", "a lantern", "a bowl of soup", "a pair of old shoes", "a stack of pancakes", "a toy sailboat", "a fox in tall grass", "a clock tower", "a canoe", "a vase of wildflowers", "a campfire"];
const SETTINGS = ["on a wooden table", "by a calm lake", "on a rocky coast", "in a quiet village", "next to a window", "in an autumn forest", "on a sunny hillside", "in a misty valley", "on a city rooftop", "beside a stream", "in an empty field", "under a starry sky", "on a snowy hill", "in a small courtyard", "at the end of a pier", "near an old stone wall", "in a sunlit meadow", "on a cobblestone street", "beside a mountain path", "in a cozy kitchen", "on a quiet beach", "in a small garden", "at the edge of a forest"];
const STYLES = ["watercolor style", "soft pencil sketch", "flat vector illustration", "oil painting", "paper cut-out style", "simple line art", "pastel colors", "realistic photo", "digital illustration", "ink drawing", "low-poly style", "storybook illustration", "minimal poster style", "cartoon style", "chalk drawing"];
const LIGHTS = ["soft daylight", "golden hour light", "at sunset", "at dawn", "in moonlight", "under an overcast sky", "warm lamp light", "bright midday sun", "on a foggy morning", "just after rain"];
const TEMPLATES = [
  (s, p, y, l) => s + " " + p + ", " + l,
  (s, p, y, l) => s + " " + p + ", " + y,
  (s, p, y, l) => s + " " + p + ", " + l + ", " + y,
  (s, p, y, l) => y + ": " + s + " " + p,
  (s, p, y, l) => s + ", " + y + ", " + l,
  (s, p, y, l) => "close up of " + s + " " + p,
  (s, p, y, l) => s + " " + p
];

function randomPrompt() {
  const pickOne = (a) => a[Math.floor(Math.random() * a.length)];
  return pickOne(TEMPLATES)(pickOne(SUBJECTS), pickOne(SETTINGS), pickOne(STYLES), pickOne(LIGHTS));
}

// Old helper (kept): a random { aspect, model } that differs from the wanted ratio (always) and the wanted model (when the list allows it).
// `tried` = picks already used, never repeated. Returns null when nothing is left.
function chooseCooldown(opts) {
  const wantRe = looseModelRe(opts.wantModel);
  const aspects = (opts.aspects || []).map((a) => resolveAspect(a)).filter(Boolean).map((a) => a.label).filter((l, i, arr) => arr.indexOf(l) === i && l !== opts.wantAspect);
  const models = opts.models || [];
  const other = models.filter((m) => !wantRe.test(m));
  const pool = other.length ? other : models;
  const used = new Set((opts.tried || []).map((t) => t.aspect + "|" + t.model));
  const pairs = [];
  for (const a of aspects) for (const m of pool) if (!used.has(a + "|" + m)) pairs.push({ aspect: a, model: m });
  if (!pairs.length) return null;
  return pairs[Math.floor(Math.random() * pairs.length)];
}

function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

// A fully random { aspect, model, thinking, count } from the Flow settings panel. Any ratio, any model, any thinking level, any count:
// nothing is forced to differ from the wanted settings. A combination already in `tried` is never repeated. Returns null when none is left.
function chooseWarmup(opts) {
  const aspects = (opts.aspects || []).map((a) => resolveAspect(a)).filter(Boolean).map((a) => a.label).filter((l, i, arr) => arr.indexOf(l) === i);
  const models = opts.models || [];
  const thinking = opts.thinking || [];
  const counts = (opts.counts && opts.counts.length) ? opts.counts : [1];
  if (!aspects.length || !models.length) return null;
  const key = (p) => [p.aspect, p.model, p.thinking, p.count].join("|");
  const used = new Set((opts.tried || []).map(key));
  for (let i = 0; i < 60; i++) {
    const p = { aspect: pick(aspects), model: pick(models), thinking: thinking.length ? pick(thinking) : null, count: pick(counts) };
    if (!used.has(key(p))) return p;
  }
  return null;
}

// n different, freshly built random one-line prompts (subject + place + style + light in a random sentence shape).
function pickCooldownPrompts(n) {
  const want = Math.max(1, n);
  const seen = new Set();
  for (let i = 0; i < 200 && seen.size < want; i++) seen.add(randomPrompt());
  return Array.from(seen);
}

module.exports = { chooseCooldown, chooseWarmup, pickCooldownPrompts, looseModelRe };
