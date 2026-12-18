#!/usr/bin/env python3
"""Log relabeller: in a Gemini paid API run it says "Gemini paid API" where the shared picture steps still say "flow".

The prepare / make steps were written for Google Flow pictures (a folder of ready pictures + tagged prompts). In a gemini_paid run the pictures
come from the Gemini paid API instead, and the word "Flow" in the log was confusing. Usage (stdlib only, so it runs before pip install):

    python some_step.py 2>&1 | python pipeline/log_label.py

It only changes text of the log lines, nothing else, and only when the environment variable IMAGE_SOURCE is gemini_paid; in every other run
the lines pass through unchanged. Lines that start with ::warning:: / ::error:: / ::notice:: keep their command, only the words change.
"""
import os
import re
import sys

RULES = [
    (r'\[image_mode\] image mode: flow\b', '[image_mode] image mode: gemini_paid (pictures made by the Gemini paid API, not by the Google Flow app)'),
    (r'\[image_mode\] Flow package written', '[image_mode] Gemini paid API prompt package written'),
    (r'\(flow text (\d+)\)', r'(Gemini paid API prompt text \1)'),
    (r'\[flow_images\]', '[gemini_paid_images]'),
    (r'\[render-flow\]', '[render-gemini-paid]'),
    (r'(\d+) Flow prompts tagged', r'\1 Gemini paid API prompts tagged'),
    (r'(\d+) Flow images:', r'\1 Gemini paid API pictures:'),
    (r'Flow images will be used', 'Gemini paid API pictures will be used'),
    (r'Flow images', 'Gemini paid API pictures'),
    (r'image (\d+): ok via flow\b', r'image \1: ok via Gemini paid API'),
    (r'\bvia flow\b', 'via Gemini paid API'),
    (r'"flow"', '"gemini_paid_api"'),
    (r'\bbefore Flow\b', 'before the pictures'),
]
COMPILED = [(re.compile(a), b) for a, b in RULES]


def relabel(line):
    for rx, rep in COMPILED:
        line = rx.sub(rep, line)
    return line


def main():
    on = os.environ.get('IMAGE_SOURCE', '').strip().lower() == 'gemini_paid'
    for line in sys.stdin:
        sys.stdout.write(relabel(line) if on else line)
        sys.stdout.flush()


if __name__ == '__main__':
    try:
        main()
    except BrokenPipeError:
        pass
