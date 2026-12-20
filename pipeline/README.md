# Hindi portrait Shorts pipeline (GitHub Actions)

Workflow: `.github/workflows/shorts.yml`, entry point: `pipeline/run_shorts.py`. n8n is not needed at runtime.

## Flow

Package from Claude chat (push `jobs/package.json`) or manual run (GitHub Mobile: Actions > Hindi Shorts > Run workflow):
check package (`check_package.py`) -> image prompts (`image_prompts.py`, or the package's own) -> Cloudflare images -> Gemini voice +
word timing -> render with bg, bgm, hook text and captions (`render_hindi.py`, started through `run_hindi.py`) -> output check ->
Google Drive (`drive_host.py`) -> Buffer (`buffer.py`) -> topic history -> run summary.

Manual runs: fill in an `idea` (script is written for you) or a finished `script` (used word for word, English words respelled in
Devanagari), or leave both empty for an automatic topic (`topics.py` -> `script.py`). Optional: `script_mode` (auto/truth/story) and
`art_style`. There is no preview or approval step: the video is rendered and posted on Buffer.

## Files

- `topic_banks.py`, `topics.py`: niches, topic prompts, duplicate prevention. History is `state/topic_history.json`.
- `script_prompts_truth.py`, `script_prompts_story.py`, `script.py`: prompts, validation, retries, narration.
- `styles.py`, `image_prompts.py`: art styles and image prompts.
- `gemini.py`: Gemini client with the original model fallback order and API key rotation.
- `buffer.py`: schedules on YouTube and Instagram (required) and Facebook (best effort).
- `run_shorts.py`: runs all steps, starts the renderer, validates `output/video.mp4` and `output/result.json`.
- `image_fields.py`, `ref_binding.py`: how scene image fields become the Cloudflare FLUX.2 klein text and reference images.
- `voice_patch.py`, `align_forced.py`: Gemini voice text and forced-alignment word timing for the captions.
- `look_patch.py`, `thumb_frame.py`: black or random artwork background, caption look, bgm only on request, optional thumbnail end frame.
- `package.py`, `check_package.py`: package format and the Devanagari narration check.
- `drive_host.py`: puts the finished video on Google Drive (public link for Buffer).
- `sync_music.py`, `analyze_music.py`: download and measure the bgm songs in `music_hindi/` (workflow `sync_music.yml`).

## Secrets and variables

- Secrets: `GEMINI_API_KEY` (+ `_2`..`_6`), `HF_TOKEN` (+ `_2`..`_6`), `ELEVENLABS_API_KEY`, `FISH_API_KEY`,
  `CF_ACCOUNT_ID` / `CF_API_TOKEN` (+ `_2`..`_6`), `BUFFER_TOKEN`, `RCLONE_CONF` (Google Drive hosting).
- Variables: `BUFFER_YOUTUBE_CHANNEL_ID`, `BUFFER_INSTAGRAM_CHANNEL_ID`, optional `BUFFER_FACEBOOK_CHANNEL_ID`,
  optional `DRIVE_FOLDER`. The image order is set in `shorts.yml` (`cloudflare,pollinations,hfspace`).
  The Buffer channel ids may also be stored as secrets of the same name.

## State and concurrency

One run at a time (`concurrency: hindi-shorts`, queued, never cancelled). After Buffer accepts the video, the topic is
added to `state/topic_history.json` and committed back to `main` (pull --rebase and push, up to 5 tries).

## Failure behaviour

A failed step stops the run and the reason is shown in the run summary and log. Nothing is published unless the
video passed validation (portrait, audio, 5 to 180 s, public URL). If Buffer accepts only some channels, the run is marked
failed but the topic is still recorded so it is not reused. A copy of every rendered video is kept as a GitHub release
(newest 20).

## Not part of this pipeline

Landscape rendering, Flow, Gemini paid grids, Qwen/Modal, queues, schedules and the Speak-app intake (all removed).
