#!/usr/bin/env python3
"""Reference binding for the Cloudflare FLUX.2 klein pictures (installed by pipeline/image_fields.install).

THE PROBLEM (run 3 of the Ramu package, scenes 9 and 18): the reference note ("Image 0 is the river spirit: ... Image 1 is Ramu ...") sits in front
of the scene text, far away from the sentence that describes each figure, so with two figures and a bright held object the model swapped costumes
(the spirit's crown on the wrong figure, Ramu's kurta on the spirit). Nothing in the scene text said which image a figure came from.

THE FIX: the first mention of every figure or object that has a reference image gets its image number right behind it, in the same clause:
    "the river spirit (image 0), a tall blank white round-headed stick figure ..., and Ramu the woodcutter (image 1), a blank white ..."
The number is the one the reference note uses (images are numbered from 0 in the order they are sent), so look, name and image sit together.
Places and earlier scene pictures are not tagged (the place is described by the setting sentence). A figure whose label or aka is not found in the
text is left untagged.

It works by wrapping pipeline.image_fields.compose(), the one place that puts the note in front of the text, so nothing else changes. When the
tagged text plus the note does not fit the character limit, the untagged text is tried before any reference is dropped (a tag never costs a
reference).

Environment (all optional):
  REF_BIND        off = no image numbers in the text (the behavior before this module), default on
  REF_NOTE_SHORT  on = use the compact note ("Image 0: the river spirit. Image 1: ... Pose and place come from the text.") instead of the full
                  "take only ..." note, default off. Meant for an A/B run: the full note says what to take; the compact one leaves more room.
"""
import os
import re

SUBJECT_KINDS = ('character', 'animal', 'object')


def _on(name, default):
    return (os.environ.get(name) or default).strip().lower() not in ('0', 'off', 'false', 'no')


def bind_images(body, refs):
    """body with ' (image N)' put behind the first mention of each figure / animal / object reference (N = its place in refs, from 0).
    The label is tried first, then the other names of the sheet (aka). A mention that already carries a tag is left as it is."""
    out = body
    for i, r in enumerate(refs or []):
        if r.get('kind') not in SUBJECT_KINDS:
            continue
        names = [r.get('label') or ''] + list(r.get('keys') or [])
        for name in names:
            name = name.strip()
            if len(name) < 4:
                continue
            m = re.search(r'(?<!\w)' + re.escape(name) + r'(?!\w)', out, re.I)
            if not m:
                continue
            if not out[m.end():].startswith(' (image '):
                out = out[:m.end()] + ' (image %d)' % i + out[m.end():]
            break
    return out


def install(m):
    """Wraps m.compose (pipeline.image_fields) so the scene text carries the image numbers. Call it once, after the module is loaded."""
    orig = m.compose

    def compose(body, refs, limit):
        bind, short = _on('REF_BIND', 'on'), _on('REF_NOTE_SHORT', 'off')
        if not refs or not (bind or short):
            return orig(body, refs, limit)
        for n in range(len(refs), 0, -1):
            part = refs[:n]
            texts = [bind_images(body, part), body] if bind else [body]
            for text in texts:
                for compact in ((True, False) if short else (False, True)):
                    note = m.build_note(part, compact)
                    if len(note) + 1 + len(text) <= limit:
                        return note + ' ' + text, part
        return body, []

    m.compose = compose
    m.log('reference binding installed (REF_BIND=' + ('on' if _on('REF_BIND', 'on') else 'off') +
          ', REF_NOTE_SHORT=' + ('on' if _on('REF_NOTE_SHORT', 'off') else 'off') + ')')
