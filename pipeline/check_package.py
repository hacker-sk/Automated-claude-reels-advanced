#!/usr/bin/env python3
"""Checks a Shorts package BEFORE any picture is made, and (with --fix) writes common English words in Devanagari.

  python pipeline/check_package.py [--fix] <package.json>

Why: the make job rejects a package whose narration has Latin letters ("scene N narration has Latin letters"). That used to show up only
after the ~90 minute Flow picture job had finished, and the pictures were lost. Now the Shorts Queue runs this before it starts a package,
and the prepare job runs it first thing, so a bad package fails in seconds.

--fix replaces the words listed in LOANWORDS (case-insensitive, whole words) inside the narration only, then re-checks. Words that are not
in the list stay as they are and are reported, so nothing is guessed. The file is only rewritten when the fix removed every Latin letter.
Exit code: 0 = package is valid (after the fix, if asked), 1 = still invalid (the reason is printed as ::error::).
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

LOANWORDS = {
    'red light': 'रेड लाइट', 'behavioral economics': 'बिहेवियरल इकोनॉमिक्स',
    'society': 'सोसाइटी', 'horn': 'हॉर्न', 'line': 'लाइन', 'practical': 'प्रैक्टिकल', 'simple': 'सिंपल', 'concept': 'कॉन्सेप्ट',
    'incentives': 'इंसेंटिव्स', 'incentive': 'इंसेंटिव', 'honest': 'ईमानदार', 'honesty': 'ईमानदारी', 'dishonesty': 'बेईमानी',
    'businessman': 'बिज़नेसमैन', 'taxes': 'टैक्स', 'tax': 'टैक्स', 'regulations': 'रेगुलेशंस', 'follow': 'फॉलो', 'bypass': 'बाईपास',
    'profit': 'प्रॉफिट', 'system': 'सिस्टम', 'indirectly': 'इनडायरेक्टली', 'reward': 'रिवॉर्ड', 'school': 'स्कूल', 'power': 'पावर',
    'respect': 'रिस्पेक्ट', 'ordinary': 'ऑर्डिनरी', 'time': 'टाइम', 'life': 'लाइफ', 'phone': 'फोन', 'mobile': 'मोबाइल', 'family': 'फैमिली',
    'friend': 'फ्रेंड', 'friends': 'फ्रेंड्स', 'problem': 'प्रॉब्लम', 'problems': 'प्रॉब्लम्स', 'moment': 'मोमेंट', 'smile': 'स्माइल',
    'happy': 'हैप्पी', 'sad': 'सैड', 'love': 'लव', 'relationship': 'रिलेशनशिप', 'relationships': 'रिलेशनशिप्स', 'office': 'ऑफिस',
    'boss': 'बॉस', 'job': 'जॉब', 'money': 'मनी', 'business': 'बिज़नेस', 'market': 'मार्केट', 'success': 'सक्सेस', 'failure': 'फेल्योर',
    'option': 'ऑप्शन', 'options': 'ऑप्शंस', 'choice': 'चॉइस', 'free': 'फ्री', 'internet': 'इंटरनेट', 'social media': 'सोशल मीडिया',
    'media': 'मीडिया', 'real': 'रियल', 'fake': 'फेक', 'positive': 'पॉज़िटिव', 'negative': 'नेगेटिव', 'stress': 'स्ट्रेस',
    'tension': 'टेंशन', 'confidence': 'कॉन्फिडेंस', 'attitude': 'एटीट्यूड', 'ego': 'ईगो', 'mind': 'माइंड', 'idea': 'आइडिया',
    'plan': 'प्लान', 'rule': 'रूल', 'rules': 'रूल्स', 'game': 'गेम', 'level': 'लेवल', 'result': 'रिज़ल्ट', 'free time': 'फ्री टाइम',
}
_KEYS = sorted(LOANWORDS, key=len, reverse=True)
_LATIN = re.compile(r'[A-Za-z]')


def fix_narration(text):
    for k in _KEYS:
        text = re.sub(r'(?<![A-Za-z])' + re.escape(k) + r'(?![A-Za-z])', LOANWORDS[k], text, flags=re.I)
    return text


def latin_words(pkg):
    out = []
    for i, s in enumerate(pkg.get('scenes') or []):
        w = re.findall(r'[A-Za-z]+', str((s or {}).get('narration') or ''))
        if w:
            out.append((i + 1, w))
    return out


def main(argv):
    fix = '--fix' in argv
    paths = [a for a in argv if not a.startswith('--')]
    if len(paths) != 1:
        print('usage: check_package.py [--fix] <package.json>')
        return 2
    path = paths[0]
    try:
        with open(path, encoding='utf-8') as f:
            pkg = json.load(f)
    except Exception as e:
        print('::error::%s is not valid JSON: %s' % (path, e))
        return 1
    if fix and isinstance(pkg, dict) and isinstance(pkg.get('scenes'), list) and latin_words(pkg):
        fixed = json.loads(json.dumps(pkg))
        for s in fixed['scenes']:
            if isinstance(s, dict) and isinstance(s.get('narration'), str):
                s['narration'] = fix_narration(s['narration'])
        if not latin_words(fixed):
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(fixed, f, ensure_ascii=False, indent=2)
            print('Wrote the English words of %d scene(s) in Devanagari' % len(latin_words(pkg)))
            pkg = fixed
        else:
            print('Some English words are not in the word list, nothing was changed')
    bad = latin_words(pkg) if isinstance(pkg, dict) else []
    if bad:
        print('::error::English letters in the narration (write them in Devanagari): ' +
              '; '.join('scene %d: %s' % (n, ' '.join(w)) for n, w in bad))
        return 1
    try:
        from pipeline import package
        package.parse(json.dumps(pkg, ensure_ascii=False))
    except Exception as e:
        print('::error::%s' % e)
        return 1
    print('Package OK')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
