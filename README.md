# Hindi Shorts reel system (standalone)

Renders portrait Hindi Shorts on GitHub Actions and posts them to Buffer. Images come from Cloudflare Workers AI only
(FLUX.2 klein 4B; pollinations and hfspace are built-in last-resort fallbacks).

## What a reel gets
- Background: plain black, or random artwork from `assets/` (package key `random_bg`)
- Background music: `music_hindi/` songs ranked against the story by `music_picker.py` (package keys `bgm`, `bgm_profile`, `bgm_song`)
- Hook text and captions: `render_hindi.py` + `render_hindi_overlay.py`, Unicode Hindi fonts from `hindi_fonts.py` / `assets/hindi_fonts/`
- Gemini voice with forced-alignment word timing, optional thumbnail end frame, Google Drive hosting, Buffer posting

## How to run
1. **Package from Claude chat:** write the final package to `jobs/package.json` and push. The push starts `.github/workflows/shorts.yml`.
   Rules for writing packages: `jobs/rules_common.md` and `jobs/rules_cloudflare.md` (also routed by the `_instructions` key).
   A commit that only changes rules or `_instructions` should carry `[skip ci]`.
2. **Manual:** Actions > Hindi Shorts > Run workflow (idea, finished script, package, script_mode, art_style).

## Layout
- `.github/workflows/shorts.yml` - the one render workflow; `sync_music.yml` - downloads/measures bgm songs from Drive
- `pipeline/` - topic, script, prompts, package check, voice, Cloudflare image fields, Buffer, Drive (see `pipeline/README.md`)
- `render_hindi.py`, `render_hindi_overlay.py`, `render_v2_overlay.py`, `run_hindi.py` - renderer and its launcher
- `music_picker.py`, `music_hindi/` - bgm system; `assets/` - backgrounds and fonts; `state/topic_history.json` - topic de-duplication
- `requirements.txt`, `constraints.txt` - Python packages (CPU torch pinned)

## Secrets and variables
Secrets: `GEMINI_API_KEY` (+`_2`..`_6`), `HF_TOKEN` (+`_2`..`_6`), `CF_ACCOUNT_ID` / `CF_API_TOKEN` (+`_2`..`_6`), `BUFFER_TOKEN`,
`RCLONE_CONF`, optional `ELEVENLABS_API_KEY`, `FISH_API_KEY`. Variables: `BUFFER_YOUTUBE_CHANNEL_ID`, `BUFFER_INSTAGRAM_CHANNEL_ID`,
optional `BUFFER_FACEBOOK_CHANNEL_ID`, `DRIVE_FOLDER`.
