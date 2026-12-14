// Preload (node -r ./human_type_preload.js run_flow_direct.js): every human.type(page, text) call of the direct Flow engine goes through
// human_type.js (speed that varies by word, pauses, hesitation inside words, rare corrected typos, read-back check).
// It waits until the script itself loads ./human (so human.js is loaded in its normal order) and then replaces its `type` function.
// FLOW_HUMAN_TYPE=off switches this off (the old per-key typing of human.js stays).
const Module = require("module");
const { typeText } = require("./human_type");

if ((process.env.FLOW_HUMAN_TYPE || "").toLowerCase() !== "off") {
  const orig = Module.prototype.require;
  let done = false;
  Module.prototype.require = function (id) {
    const r = orig.apply(this, arguments);
    if (!done && typeof id === "string" && /(^|[\\/])human(\.js)?$/.test(id) && r && typeof r.type === "function") {
      try {
        r.type = (page, text) => typeText(page, text);
        done = true;
        console.log("Human typing installed: prompts are typed key by key with varying speed, pauses, hesitation and rare corrected typos (FLOW_HUMAN_TYPE=off to switch off)");
      } catch (e) {
        console.log("::warning::Human typing could not be installed (" + String(e && e.message).slice(0, 100) + ") - the old typing of human.js is used");
      }
    }
    return r;
  };
}
