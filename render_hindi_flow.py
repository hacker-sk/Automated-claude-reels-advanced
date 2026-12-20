#!/usr/bin/env python3
"""Hindi Shorts renderer that prefers Google Flow images.

run_shorts.py starts this instead of render_hindi.py (RENDER_SCRIPT). It
  1. reuses the voiceover that was made BEFORE Flow (so the voice and timing stay the same), when it belongs to this narration,
  2. reuses the word timing saved with that voice (so no alignment runs a second time), only together with that same voice,
  3. when no saved timing fits, works out the word timing itself by FORCED ALIGNMENT of the known script (same as prepare),
     and only if that fails or gives the wrong word count falls back to the renderer's own align_words (Whisper),
  4. matches the Flow images in FLOW_DIR to the scenes (scene_NN files, pipeline/flow_images.py),
  5. replaces render_hindi.generate_image so a scene with a Flow image uses it and every other scene goes through the
     normal providers (HINDI_IMAGE_ORDER).
render_hindi.py itself is unchanged. Any Flow problem just means the normal providers make the images.
One log line starts with 'VOICE CASE:' and says which case happened: reused, regenerated (and why) or hash mismatch.

2026-12-19: a Flow image is used whatever its shape or size. The usual Flow shapes (3:4 as asked in the package, 1:1) go through the renderer
exactly as before. Any OTHER shape (16:9, 9:16, 4:3 ...) is no longer cropped to a square (that cut away most of a wide picture): the whole picture
is shown, centred in the picture window, never stretched, on a blurred copy of itself that fills the rest of the window. Only when the reel
has its framed picture window (render_hindi_overlay layout); the old full-screen layout already centres other shapes on a blurred copy.
"""
import json
import os
import shutil
import sys
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import render_hindi as rh  # noqa: E402
from PIL import Image, ImageFilter  # noqa: E402

# width / height of the pictures the renderer already handles well: 3:4 (the Flow aspect of the package) and 1:1
USUAL_RATIOS = ((0.66, 0.84), (0.92, 1.08))


def log(*a):
    print('[render-flow]', *a, flush=True)


def flow_dir():
    d = os.environ.get('FLOW_DIR', '').strip()
    if os.environ.get('FLOW_ENABLED', '').strip().lower() == 'false' or not d or not os.path.isdir(d):
        return ''
    return d


def load_scenes():
    try:
        jp = json.loads(os.environ['PAYLOAD']).get('job_path')
        with open(os.path.join(HERE, jp), encoding='utf-8') as fh:
            return json.load(fh)['scenes']
    except Exception:  # noqa
        log('could not read the job scenes')
        traceback.print_exc()
        return None


CASE_TEXT = {
    'reused': 'REUSED the voiceover and word timing made before Flow',
    'no_prep': 'REGENERATED: no prepare data was found, the renderer makes its own voice and aligns the script itself',
    'voice_missing': 'REGENERATED: the saved voice file is missing or too small, the renderer makes its own voice and aligns the script itself',
    'hash_mismatch': 'HASH MISMATCH: the narration changed since prepare, the renderer makes its own voice and aligns the script itself, Flow images are not used',
}


def use_forced_alignment():
    """Word timing by FORCED ALIGNMENT of the known script (same call as the prepare job). Falls back to the renderer's own
    align_words (Whisper) when the alignment fails or does not return exactly one timing per script word."""
    try:
        from pipeline import align_forced
        original = rh.align_words

        def align_words(script_words, duration, audio_path):
            try:
                words = align_forced.forced_words(script_words, duration, audio_path, log=log)
                if words and len(words) == len(script_words):
                    rh.log('word timing: forced alignment of the known script (' + str(len(words)) + ' words)')
                    return words
                log('forced alignment returned ' + str(len(words or [])) + ' words for ' + str(len(script_words)) + ', using the renderer timing')
            except Exception as e:  # noqa
                log('forced alignment not used, using the renderer timing: ' + str(e)[:200])
            return original(script_words, duration, audio_path)

        rh.align_words = align_words
        log('word timing will use forced alignment first, Whisper only as fallback')
        return True
    except Exception:  # noqa
        log('forced alignment could not be installed, the renderer runs its own word timing')
        traceback.print_exc()
        return False


def use_flow_voice(scenes, fdir):
    """Reuse the voice made before Flow when it was made from exactly this narration. Returns True when it is reused."""
    try:
        from pipeline import flow_images
        narration = flow_images.narration_of(scenes)
        status, vp, _ = flow_images.voice_status(fdir, narration)
        log('VOICE CASE: ' + CASE_TEXT.get(status, status))
        if not vp:
            return False

        def make_voice(text, path):
            shutil.copyfile(vp, path)
            rh.log('voice: reused the voiceover made before Flow')

        rh.make_voice = make_voice
        return True
    except Exception:  # noqa
        log('VOICE CASE: REGENERATED: voice reuse failed, the renderer makes its own voice and aligns the script itself')
        traceback.print_exc()
        return False


def use_flow_words(scenes, fdir):
    """Reuse the saved word timing. Only called when the saved voice is reused, so the timing belongs to this exact audio."""
    try:
        from pipeline import flow_images
        words = flow_images.find_words(fdir, flow_images.narration_of(scenes))
        if not words:
            return False
        original = rh.align_words  # already the forced-alignment version when it could be installed

        def align_words(script_words, duration, audio_path):
            if len(script_words) == len(words) and all(w[0] == s for w, s in zip(words, script_words)):
                rh.log('word timing: reused the timing saved before Flow (' + str(len(words)) + ' words), alignment not run again')
                return words
            rh.log('word timing: the saved timing does not fit this script, running the word timing again')
            return original(script_words, duration, audio_path)

        rh.align_words = align_words
        log('the word timing saved before Flow will be reused')
        return True
    except Exception:  # noqa
        log('saved word timing could not be used, the renderer runs its own')
        traceback.print_exc()
        return False


def load_flow_map(scenes, fdir):
    if not fdir or not scenes:
        log('no Flow images to use')
        return {}
    try:
        from pipeline import flow_images
        return flow_images.build_map(scenes, fdir, rh.WORK)
    except Exception:  # noqa
        log('Flow matching failed, using the normal image providers for every scene')
        traceback.print_exc()
        return {}


def is_usual_shape(im):
    r = im.width / float(max(1, im.height))
    return any(lo <= r <= hi for lo, hi in USUAL_RATIOS)


def centred_on_square(im, size):
    """The whole picture, centred on a square canvas: never cropped, never stretched. The rest of the canvas is a darkened, blurred
    copy of the same picture (the same look the renderer uses for other shapes in the full-screen layout)."""
    im = im.convert('RGB')
    bg = im.copy()
    scale = max(size / float(bg.width), size / float(bg.height))
    bg = bg.resize((int(bg.width * scale) + 1, int(bg.height * scale) + 1), Image.BILINEAR)
    left, top = (bg.width - size) // 2, (bg.height - size) // 2
    bg = bg.crop((left, top, left + size, top + size)).filter(ImageFilter.GaussianBlur(40))
    bg = Image.blend(bg, Image.new('RGB', bg.size, (0, 0, 0)), 0.35)
    k = min(size / float(im.width), size / float(im.height))
    fg = im.resize((max(1, int(round(im.width * k))), max(1, int(round(im.height * k)))), Image.LANCZOS)
    bg.paste(fg, ((size - fg.width) // 2, (size - fg.height) // 2))
    return bg


def install(flow_map):
    original = rh.generate_image

    def generate_image(idx, prompt, compact, order):
        path = flow_map.get(idx)
        if path:
            try:
                im = Image.open(path)
                im.load()
                im = im.convert('RGB')
                shape = ''
                try:
                    framed = bool(rh.hov.STATE.get('layout'))
                except Exception:  # noqa
                    framed = False
                if framed and not is_usual_shape(im):
                    # an unusual shape would be cropped to a square by the renderer; show the whole picture, centred, instead
                    im = centred_on_square(im, int(getattr(rh.hov, 'CANVAS', 1242)))
                    shape = ', shape ' + str(round(Image.open(path).width / float(Image.open(path).height), 2)) + ' kept whole and centred'
                rh.log('image ' + str(idx + 1) + ': ok via flow (' + os.path.basename(path) + shape + ')')
                return im, 'flow'
            except Exception as e:  # noqa
                rh.log('image ' + str(idx + 1) + ': Flow image unreadable (' + str(e)[:100] + '), using the normal providers')
        return original(idx, prompt, compact, order)

    rh.generate_image = generate_image


if __name__ == '__main__':
    # Forced alignment goes in first, so every later wrapper (saved-timing reuse) falls back to it, not to plain Whisper.
    use_forced_alignment()
    fdir = flow_dir()
    scenes = load_scenes() if fdir else None
    if fdir and scenes:
        if use_flow_voice(scenes, fdir):
            use_flow_words(scenes, fdir)
    else:
        log('VOICE CASE: REGENERATED: no Flow data for this run, the renderer makes its own voice and aligns the script itself')
    fm = load_flow_map(scenes, fdir)
    log('Flow images will be used for ' + str(len(fm)) + ' scene(s)')
    install(fm)
    rh.main()
