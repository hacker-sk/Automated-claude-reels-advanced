# Provider: Flow Cloud (image_mode "flow_cloud")

Read `rules_common.md` first (every package; for pictures read PICTURES FOR EVERY PROVIDER and PICTURES FOR THE PAID PROVIDERS), then `rules_flow_laptop.md` for the Flow writing rules (they are the same for both Flow setups: same Flow text, same molded fallback chain). Only the machine that runs Flow differs.

Flow here means the Google Flow APP, used in a browser. It is not the Gemini paid API (see `rules_gemini_paid.md`); never mix the two names. Flow is a paid, high-quality model: write plain descriptive prompts, with no weak-model guards and no grid (the sheet system exists only in the Gemini paid API mode).

## Who makes the pictures

image_mode "flow_cloud" = Google Flow in a browser on a GitHub VM (job flow in shorts.yml, ubuntu, called Flow Cloud; login workflow 'Flow Cloud Login Refresh'). Pictures Flow did not make go down the chain Qwen, then Cloudflare, then the free providers, from the same fields, molded. When a Flow Cloud run reports a missing login session, tell the user to run 'Flow Cloud Login Refresh'. Write "flow_cloud" ONLY when the user explicitly asks for Flow Cloud pictures.

Spellings that also work (case, spaces and dashes do not matter): cloud, vm, flow_vm, flow_runner, github, flow_github, github_flow, cloud_flow.

## FLOW CLOUD SETTINGS (the package key "flow_cloud")

With image_mode "flow_cloud" the package may carry a "flow_cloud" object that sets how Flow Cloud makes the pictures. Every field is optional and a missing field uses the default, so write the object only when the user asks to change a Flow setting (it is ignored in every other mode).

- "engine": "direct" = the default, the typed-prompt engine of the long video with no ZAPI extension; "extension" = the old ZAPI extension way.
- "model": a Flow model name that is listed in allowedModels of `flow-batch/config.json` (default Nano Banana 2.1); an unlisted name is replaced by the default.
- "aspect": 3:4 by default; also 9:16, 16:9, 1:1, 4:3, portrait, landscape, square.
- "batch": pictures per batch, 1 to 10, default 5.
- "pause_min" and "pause_max": minutes between batches, default 2 and 6.
- "delay_min" and "delay_max": seconds between two pictures of a batch, default 45 and 90.
- "type_mode": "type" = every key typed, the default; "mixed" = the first characters typed and the rest pasted, about three times faster; "paste" = all pasted.

Typing a prompt takes about 0.16 seconds per character, so a 2500-character prompt takes about 7 minutes to type; a reel with many long prompts may not finish inside the 205-minute Flow step, and the pictures Flow did not reach are made by the fallback chain. So keep Flow Cloud prompts in the 500 to 1400 character range of `rules_flow_laptop.md`.

Example: "flow_cloud": {"model": "Nano Banana 2.1", "aspect": "3:4", "batch": 5, "type_mode": "type"}

## Checks before pushing (on top of `rules_flow_laptop.md`)

1. image_mode is "flow_cloud" and the reply says it is Flow Cloud.
2. The flow_cloud object is written only when the user asked for a change, and the model is one the config allows.
3. The longest prompt is kept short enough to type in time (see above).

The long landscape video has its own image_mode (cloud or laptop) in `jobs/long_package.json`; see the main `README.md`, not this file.
