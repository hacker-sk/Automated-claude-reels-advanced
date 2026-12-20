#!/usr/bin/env python3
"""Starts the Hindi renderer with the mood based music picker (music_picker.py), the Unicode caption fonts (hindi_fonts.py) and the look patch installed.

Used by pipeline/run_shorts.py (Hindi Shorts / chat packages).
The voice (Gemini prebuilt Iapetus + description + the delivery style of the script) comes from the payload (gemini_voice, gemini_style); the
voice text is built by pipeline/voice_patch.py. Forced-alignment-first word timing is installed from there too.
pipeline/look_patch.py switches the look and sound by payload: black background unless random_bg, small captions under the square, no music unless bgm.
pipeline/thumb_frame.py adds the thumbnail (THUMB_DIR) as a 0.3 second silent last frame right before the upload and writes its position for Buffer.
pipeline/image_fields.py feeds every image model the scene's image fields in the form it takes (plain text: the fields merged into one text;
separate fields: sent as they are) and makes the 'cloudflare' provider use FLUX.2 [klein] 4B (CF_IMAGE_MODEL).
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import render_hindi as rh  # noqa: E402
import music_picker  # noqa: E402
import hindi_fonts  # noqa: E402

if __name__ == '__main__':
    hindi_fonts.ensure_fonts(HERE)      # real Unicode Hindi fonts for the captions (the fonts in the repo are old non-Unicode ones)
    music_picker.install(rh)            # quieter song
    try:
        from pipeline import voice_patch
        voice_patch.apply_voice(rh)               # voice description text (the designed voice is no longer used)
        voice_patch.apply_forced_alignment(rh)    # forced alignment first when this job has to time the words
    except Exception as e:  # noqa
        print('[run_hindi] voice/alignment patch not installed, renderer defaults are used: ' + str(e)[:200], flush=True)
    try:
        from pipeline import look_patch
        look_patch.install(rh)                    # black background, small captions under the square, music only on request
    except Exception as e:  # noqa
        print('[run_hindi] look patch not installed, the old look and music are used: ' + str(e)[:200], flush=True)
    try:
        from pipeline import thumb_frame
        thumb_frame.install(rh)                   # thumbnail as a very short last frame (only when THUMB_DIR has an image)
    except Exception as e:  # noqa
        print('[run_hindi] thumbnail end frame not installed, the video gets no end frame: ' + str(e)[:200], flush=True)
    try:
        from pipeline import image_fields
        image_fields.install(rh)                  # image fields per model (text or separate fields); Cloudflare = FLUX.2 [klein] 4B
    except Exception as e:  # noqa
        print('[run_hindi] image fields not installed, the old Cloudflare model and single prompts are used: ' + str(e)[:200], flush=True)
    rh.main()
