// Random batch sizes for the long landscape Flow run (2026-12-17). Loaded by run_long_cloud.js, which appends these patches to the patch list
// that run_long_laptop.js applies IN MEMORY to run_long.js. Nothing on disk is changed.
//
// Every round, the missing images are split into batches of RANDOM size between FLOW_BATCH_MIN (default 2) and FLOW_BATCH_MAX (default 7),
// e.g. 4, 2, 7, 3, 6 ... (the last batch is never smaller than the minimum when it can be avoided). The pause between batches is already
// random (FLOW_LONG_PAUSE_MIN..MAX, set in run_long_cloud.js: 2 to 6 min).
// FLOW_RANDOM_BATCH=off -> no patches, the fixed batches of LONG_CHUNK (5) are used again.
if (String(process.env.FLOW_RANDOM_BATCH || "on").trim().toLowerCase() === "off") {
  console.log("long_random_batches.js: FLOW_RANDOM_BATCH=off - fixed batches");
  module.exports = [];
} else {
  const HELPER = [
    'const __BMIN = Math.max(1, parseInt(process.env.FLOW_BATCH_MIN || "2", 10) || 2);',
    'const __BMAX = Math.max(__BMIN, parseInt(process.env.FLOW_BATCH_MAX || "7", 10) || 7);',
    '// random batch sizes (each between __BMIN and __BMAX) that add up to n; the last batch is not smaller than __BMIN when that can be avoided',
    'function __batchPlan(n) {',
    '  const plan = [];',
    '  let left = n;',
    '  while (left > 0) {',
    '    let s = __BMIN + Math.floor(Math.random() * (__BMAX - __BMIN + 1));',
    '    if (s >= left) s = left;',
    '    else if (left - s < __BMIN) s = left <= __BMAX ? left : Math.max(__BMIN, left - __BMIN);',
    '    plan.push(s);',
    '    left -= s;',
    '  }',
    '  console.log("== random batch plan for this round: " + plan.join(", ") + " (" + plan.length + " batches, " + n + " image(s))");',
    '  return plan;',
    '}',
    'let rounds = 0;'
  ].join("\n");

  module.exports = [
    { name: "random batches: helper", from: "let rounds = 0;", to: HELPER },
    { name: "random batches: loop", from: "for (let i = 0; i < miss.length; i += CHUNK) {", to: "for (let i = 0, __plan = __batchPlan(miss.length), __pi = 0; i < miss.length; i += __plan[__pi++]) {" },
    { name: "random batches: this batch", from: "runChunk(passNo, ci, miss.slice(i, i + CHUNK));", to: "runChunk(passNo, ci, miss.slice(i, i + __plan[__pi]));" },
    { name: "random batches: more to come", from: "if (!blocked && !fatal && i + CHUNK < miss.length) {", to: "if (!blocked && !fatal && i + __plan[__pi] < miss.length) {" },
    { name: "random batches: pause log", from: '" min before the next batch of " + CHUNK + " (" + (miss.length - i - CHUNK) + "', to: '" min before the next batch of " + __plan[__pi + 1] + " (" + (miss.length - i - __plan[__pi]) + "' }
  ];
}
