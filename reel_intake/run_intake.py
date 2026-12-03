#!/usr/bin/env python3
"""Reel intake, entry point.

Runs fetch_transcripts.main() but replaces the "read one transcript" step with a page reader that works like a person
on the FREE SpeakApp plan: it closes the subscribe / discount pop-ups, opens the transcript from the home list, scrolls
to the end, and takes the text with the page's Copy button (falls back to the text on the page).
No paid API is used: everything here is what the normal web page shows a free account.
"""
import re
import sys

import fetch_transcripts as ft

POPUP_BUTTONS = re.compile(r"^\s*(no,? thanks|no thank you|maybe later|not now|skip|dismiss|close|got it|"
                           r"continue with free|continue for free|stay on free|i'?ll pass)\s*$", re.I)

SCROLL_JS = """() => {
  for (const el of document.querySelectorAll('*')) {
    const s = getComputedStyle(el);
    if ((s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
      el.scrollTop = el.scrollHeight;
    }
  }
  window.scrollTo(0, document.body.scrollHeight);
}"""


def dismiss_popups(page):
    """Close subscribe / discount offers that sometimes cover the page. Safe to call when there is none."""
    closed = 0
    for _ in range(3):
        hit = False
        try:
            btn = page.get_by_role("button", name=POPUP_BUTTONS).first
            if btn.is_visible():
                btn.click(timeout=2000)
                hit = True
        except Exception:
            pass
        if not hit:
            try:
                link = page.get_by_text(POPUP_BUTTONS).first
                if link.is_visible():
                    link.click(timeout=2000)
                    hit = True
            except Exception:
                pass
        if not hit:
            try:
                x = page.locator('[aria-label="Close" i], [aria-label="close" i], button[title="Close" i]').first
                if x.is_visible():
                    x.click(timeout=2000)
                    hit = True
            except Exception:
                pass
        if not hit:
            break
        closed += 1
        page.wait_for_timeout(800)
    if closed:
        ft.probe_log("  closed %d pop-up(s)" % closed)
    return closed


def prefix_of(rec):
    p = rec.get("preview")
    if isinstance(p, str):
        return re.sub(r"\s+", " ", p).strip()[:20]
    return ""


def from_start(text, prefix):
    """Cut page noise before the transcript, and say whether the transcript start was found."""
    flat = re.sub(r"[ \t]+", " ", text)
    if prefix:
        i = flat.find(prefix)
        if i >= 0:
            return flat[i:].strip(), True
        return flat.strip(), False
    return flat.strip(), True


def fetch_detail_text(page, ctx, captured, rec):
    rid = ft.rec_id(rec)
    title = str(ft.pick(rec, ft.TITLE_KEYS) or "")
    prefix = prefix_of(rec)
    ws = ft.workspace_id(captured)
    try:
        ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin="https://app.speakapp.com")
    except Exception as e:
        ft.probe_log("clipboard permission not granted: %s" % type(e).__name__)
    try:
        page.goto(ft.APP_URL + ("?ws=%s" % ws if ws else ""), wait_until="domcontentloaded", timeout=30000)
        ft.settle(page, 2500)
        dismiss_popups(page)
        start = len(captured)

        clicked = False
        for label in (title, title[:25]):
            if not label or clicked:
                continue
            for force in (False, True):
                try:
                    loc = page.get_by_text(label, exact=False).first
                    loc.scroll_into_view_if_needed(timeout=5000)
                    loc.click(timeout=6000, force=force)
                    clicked = True
                    break
                except Exception as e:
                    ft.probe_log("click '%s' (force=%s) failed: %s" % (label[:20], force, type(e).__name__))
                    dismiss_popups(page)
        ft.settle(page, 3000)
        dismiss_popups(page)
        for _ in range(3):  # long transcripts need scrolling to be fully on the page
            try:
                page.evaluate(SCROLL_JS)
            except Exception:
                pass
            page.wait_for_timeout(700)
        ft.shot(page, "detail-" + ft.safe_id(rid)[:8])
        ft.probe_log("opened %s -> %s (clicked=%s)" % (rid, page.url, clicked))
        if not clicked:
            return "", ""

        t = ft.text_from_captured(captured, rid, start)  # the page's own data call, if it carries the text
        if t:
            return t, "api"

        # the page's Copy button
        try:
            btn = page.get_by_role("button", name=re.compile(r"copy", re.I)).first
            if not btn.is_visible():
                btn = page.get_by_text(re.compile(r"^\s*copy( text| transcript)?\s*$", re.I)).first
            btn.click(timeout=5000)
            page.wait_for_timeout(600)
            clip = page.evaluate("navigator.clipboard.readText()") or ""
            text, found = from_start(clip, prefix)
            ft.probe_log("  copy button: %d chars, starts like the transcript: %s" % (len(text), found))
            if found and len(text) >= 40:
                return text, "copy-button"
        except Exception as e:
            ft.probe_log("  copy button failed: %s" % type(e).__name__)

        # the text shown on the page
        body = ft.visible_text(page)
        text, found = from_start(body, prefix)
        ft.probe_log("  page text: %d chars, starts like the transcript: %s" % (len(text), found))
        if found and len(text) >= 40:
            return text, "page-text"
    except Exception as e:
        ft.probe_log("page reader failed: %s %s" % (type(e).__name__, e))
    return "", ""


ft.fetch_detail_text = fetch_detail_text

if __name__ == "__main__":
    sys.exit(ft.main())
