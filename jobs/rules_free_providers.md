# Free providers (pollinations and hfspace): fallback only

Read `rules_common.md` and `rules_pictures.md` first.

These two providers have no image_mode of their own. They are the LAST links of every provider chain and only make a picture when the providers before them failed for it:

- qwen, flow, flow_cloud: Qwen, then Cloudflare, then pollinations, then hfspace
- cloudflare: Cloudflare, then pollinations, then hfspace
- gemini_paid: no fallback at all (a failed sheet is retried once, then the run fails; see `rules_gemini_paid.md`)

The provider order is set by the image_mode of the package (`pipeline/image_mode.py`, PROVIDER_ORDER); no repository variable changes it any more. The environment variable IMAGE_MODE, when set, wins over the package key.

## What this means for writing a package

1. There are no writing rules of their own for these providers: the scene fields are written for the provider that is FIRST in the package's mode, and the free providers get the same text (as written in qwen and cloudflare modes, molded in the two Flow modes, trimmed for Cloudflare's 2000 character limit before it).
2. Because a free provider can end up making a picture, keep the things that must never be lost (the figures, the body, the pose, the face, the main action) in framing, characters and action, and the supporting scenery in setting, light and mood (the fallback trimming drops mood first, then shortens setting and light). Keep a scene inside the 2000 characters Cloudflare can take whenever the user wants fallbacks to look right.
3. Do not ask for a free provider by name in a package. If the user wants only the free providers, say that this has no mode of its own and ask which mode should come first.
4. In the make log, a line from pollinations or hfspace for a scene means every provider before it failed for that scene; say so when grading a run.

No prompt formats of these two providers are documented in this repo beyond this; if the user wants rules for them, they have to be written from a graded run.
