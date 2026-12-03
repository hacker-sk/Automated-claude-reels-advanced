#!/usr/bin/env python3
"""Reel intake.

Logs in to the SpeakApp web app (email + one-time code, the code is read from the mailbox over IMAP),
reads the finished transcripts and saves every NEW one as reels/queue/<id>.json with status "pending".
It never starts shorts.yml: the scripts are made one by one in the Claude chat, which sets the file to "made".

Exit codes: 0 ok (also when nothing is new) | 1 login/browser error | 2 no recordings found on the page
            | 3 a finished recording was found but its transcript could not be read.
Every run writes screenshots and the page's data requests to reel_intake_debug/ (uploaded as an artifact).
"""
import email
import email.header
import email.utils
import html
import imaplib
import json
import os
import re
import sys
import time
import traceback
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urljoin

APP_URL = os.environ.get("SPEAKAPP_URL") or "https://app.speakapp.com/"
MAIL_USER = os.environ.get("MAIL_USER", "")
MAIL_PASS = os.environ.get("MAIL_PASS", "")
LOGIN_EMAIL = os.environ.get("SPEAKAPP_EMAIL") or MAIL_USER
IMAP_HOST = os.environ.get("MAIL_IMAP_HOST") or "imap.gmail.com"
MAX_NEW = int(os.environ.get("MAX_NEW") or "10")
FIRST_RUN_IMPORT = int(os.environ.get("FIRST_RUN_IMPORT") or "3")

QUEUE = Path("reels/queue")
SEEN = QUEUE / "_seen.json"
STATE_DIR = Path(".speakapp-state")
STATE_FILE = STATE_DIR / "storage.json"
DEBUG = Path("reel_intake_debug")

UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/124.0.0.0 Safari/537.36")
DONE = {"done", "completed", "complete", "ready", "finished", "success", "succeeded", "transcribed", "processed"}
TEXT_KEYS = ("transcript", "transcription", "fullText", "full_text", "text", "content")
# "transcriptions" is what the SpeakApp recordings API uses (a list of transcription objects)
LIST_KEYS = ("transcriptions", "segments", "utterances", "paragraphs", "words", "transcript", "transcription")
TITLE_KEYS = ("title", "name", "fileName", "filename")
DATE_KEYS = ("createdAt", "created_at", "created", "date", "startedAt", "updatedAt", "updated_at")
ID_KEYS = ("id", "_id", "uuid", "recordingId", "recording_id")

# headers (Authorization) the web app itself sends to its /api/ calls, reused for direct API reads
API_HEADERS = {}

EMAIL_SEL = ('input[type="email"], input[name="email"], input[autocomplete="email"], '
             'input[autocomplete="username"], input[placeholder*="mail" i]')
CODE_SEL = ('input[autocomplete="one-time-code"], input[inputmode="numeric"], input[name*="code" i], '
            'input[placeholder*="code" i], input[maxlength="1"]')
SUBMIT_RE = re.compile(r"^(?!.*(google|apple|facebook|microsoft|github)).*"
                       r"(continue|next|send|code|sign in|log in|submit|verify|confirm)", re.I | re.S)


def log(*a):
    print(*a, flush=True)


# ----------------------------------------------------------------------------- data helpers
def walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v)


def pick(d, keys):
    for k in keys:
        v = d.get(k)
        if v not in (None, "", [], {}):
            return v
    return None


def rec_id(d):
    v = pick(d, ID_KEYS)
    return str(v) if isinstance(v, (str, int)) and not isinstance(v, bool) else None


def extract_text(d, depth=0):
    if depth > 4 or not isinstance(d, dict):
        return ""
    for k in TEXT_KEYS:
        v = d.get(k)
        if isinstance(v, str) and len(v.strip()) >= 20:
            return v.strip()
    for k in LIST_KEYS:
        v = d.get(k)
        if isinstance(v, list) and v:
            parts = []
            for x in v:
                if isinstance(x, dict):
                    t = str(x.get("text") or x.get("word") or x.get("content") or "").strip()
                    if not t:
                        t = extract_text(x, depth + 1)
                    parts.append(t)
                elif isinstance(x, str):
                    parts.append(x.strip())
            t = " ".join(p for p in parts if p)
            if len(t) >= 20:
                return t
        elif isinstance(v, dict):
            t = extract_text(v, depth + 1)
            if t:
                return t
    return ""


def trunc(o, n=400):
    if isinstance(o, str):
        return o[:n]
    if isinstance(o, list):
        return [trunc(x, n) for x in o[:5]]
    if isinstance(o, dict):
        return {k: trunc(v, n) for k, v in o.items()}
    return o


def looks_like_recording(d):
    if not rec_id(d):
        return False
    if not pick(d, TITLE_KEYS) and not extract_text(d):
        return False
    status = d.get("status") or d.get("state")
    # a segment/word of a transcript has an id and text but none of these: it is not a recording
    return (any(k in d for k in ("duration", "durationSec", "duration_seconds", "language", "lang"))
            or isinstance(status, str))


def is_ready(d):
    status = d.get("status") or d.get("state")
    if isinstance(status, str):
        return status.strip().lower() in DONE
    return True


def find_recordings(captured):
    found = {}
    for item in captured:
        for d in walk(item["data"]):
            if not isinstance(d, dict) or not looks_like_recording(d):
                continue
            rid = rec_id(d)
            prev = found.get(rid)
            if prev is None or (not extract_text(prev) and extract_text(d)):
                found[rid] = d
    recs = [d for d in found.values() if is_ready(d)]
    if any(pick(d, DATE_KEYS) for d in recs):
        recs.sort(key=lambda d: str(pick(d, DATE_KEYS) or "").zfill(20), reverse=True)
    return recs


def text_from_captured(captured, rid, start):
    for item in captured[start:]:
        data = item["data"]
        for d in walk(data):
            if isinstance(d, dict) and rec_id(d) == str(rid):
                t = extract_text(d)
                if t:
                    return t
        if str(rid) in item["url"]:
            for d in walk(data):
                t = extract_text(d) if isinstance(d, dict) else ""
                if t:
                    return t
    return ""


def safe_id(rid):
    return re.sub(r"[^A-Za-z0-9_.-]", "_", str(rid))[:80]


# ----------------------------------------------------------------------------- queue (the "database")
def load_seen():
    try:
        return json.loads(SEEN.read_text(encoding="utf-8"))
    except Exception:
        return None


def queue_files():
    return [p for p in sorted(QUEUE.glob("*.json")) if not p.name.startswith("_")]


def counts():
    pending = made = 0
    for p in queue_files():
        try:
            s = json.loads(p.read_text(encoding="utf-8")).get("status")
        except Exception:
            continue
        if s == "made":
            made += 1
        elif s == "pending":
            pending += 1
    return pending, made


def save_item(rec, text, origin):
    rid = rec_id(rec)
    item = {
        "id": rid,
        "status": "pending",
        "source": "speakapp",
        "title": str(pick(rec, TITLE_KEYS) or ""),
        "created_at": str(pick(rec, DATE_KEYS) or ""),
        "language": str(rec.get("language") or rec.get("lang") or ""),
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "text_origin": origin,
        "needs_check": origin != "api",
        "transcript": text,
    }
    (QUEUE / (safe_id(rid) + ".json")).write_text(json.dumps(item, ensure_ascii=False, indent=2) + "\n",
                                                  encoding="utf-8")


# ----------------------------------------------------------------------------- mailbox (login code)
def extract_code(text):
    text = re.sub(r"(?is)<(style|script).*?</\1>", " ", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    m = re.search(r"(?i)code[^0-9]{0,40}(?<![\w#.])(\d{4,8})(?![\w])", text)
    if not m:
        m = re.search(r"(?<![\w#.])(\d{6})(?![\w])", text)
    return m.group(1) if m else ""


def _body(msg):
    parts = []
    for p in (msg.walk() if msg.is_multipart() else [msg]):
        if p.get_content_type() in ("text/plain", "text/html"):
            payload = p.get_payload(decode=True)
            if payload:
                parts.append(payload.decode(p.get_content_charset() or "utf-8", "replace"))
    return "\n".join(parts)


def read_code(after, wait_s=150):
    since = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%d-%b-%Y")
    deadline = time.time() + wait_s
    while time.time() < deadline:
        for folder in ("INBOX", "[Gmail]/Spam"):
            M = None
            try:
                M = imaplib.IMAP4_SSL(IMAP_HOST)
                M.login(MAIL_USER, MAIL_PASS)
                typ, _ = M.select(folder, readonly=True)
                if typ != "OK":
                    continue
                typ, data = M.search(None, "SINCE", since)
                for i in reversed(data[0].split()[-20:]):
                    typ, d = M.fetch(i, "(RFC822)")
                    msg = email.message_from_bytes(d[0][1])
                    try:
                        dt = email.utils.parsedate_to_datetime(msg["Date"])
                        if dt.tzinfo is None:
                            dt = dt.replace(tzinfo=timezone.utc)
                    except Exception:
                        dt = datetime.now(timezone.utc)
                    if dt < after - timedelta(minutes=2):
                        continue
                    subject = str(email.header.make_header(email.header.decode_header(msg.get("Subject", ""))))
                    text = subject + "\n" + _body(msg)
                    if "speak" not in (msg.get("From", "") + text).lower():
                        continue
                    code = extract_code(text)
                    if code:
                        return code
            except Exception as e:  # keep trying until the deadline
                log("mailbox check failed:", type(e).__name__)
            finally:
                try:
                    if M:
                        M.logout()
                except Exception:
                    pass
        time.sleep(6)
    raise RuntimeError("No login code found in the mailbox within %d s" % wait_s)


# ----------------------------------------------------------------------------- browser helpers
def shot(page, name):
    try:
        page.screenshot(path=str(DEBUG / (name + ".png")), full_page=True)
    except Exception:
        pass


def settle(page, ms=1500):
    try:
        page.wait_for_load_state("networkidle", timeout=20000)
    except Exception:
        pass
    page.wait_for_timeout(ms)


def _visible(loc):
    try:
        return loc.is_visible()
    except Exception:
        return False


def is_login_page(page):
    if _visible(page.locator(EMAIL_SEL).first):
        return True
    if re.search(r"/(login|signin|sign-in|sign_in|auth|welcome)", page.url, re.I):
        return True
    return _visible(page.get_by_text(re.compile(r"continue with (google|email|apple)|sign in|log in", re.I)).first)


def submit(page):
    try:
        page.get_by_role("button", name=SUBMIT_RE).first.click(timeout=4000)
    except Exception:
        page.keyboard.press("Enter")


def login(page):
    log("Not logged in: signing in with email + one-time code")
    shot(page, "login-0-start")
    if not _visible(page.locator(EMAIL_SEL).first):
        for pat in (r"continue with email", r"(sign|log) ?in with email", r"e-?mail", r"sign in|log in"):
            try:
                page.get_by_text(re.compile(pat, re.I)).first.click(timeout=4000)
                page.wait_for_timeout(1500)
                if _visible(page.locator(EMAIL_SEL).first):
                    break
            except Exception:
                continue
    box = page.locator(EMAIL_SEL).first
    box.wait_for(state="visible", timeout=30000)
    box.fill(LOGIN_EMAIL)
    asked = datetime.now(timezone.utc)
    submit(page)
    code_input = page.locator(CODE_SEL).first
    code_input.wait_for(state="visible", timeout=45000)
    shot(page, "login-1-code-page")
    code = read_code(asked)
    code_input.click()
    page.keyboard.type(code, delay=120)
    page.wait_for_timeout(1000)
    if is_login_page(page):
        submit(page)
    for _ in range(30):
        if not is_login_page(page):
            break
        page.wait_for_timeout(1500)
    else:
        raise RuntimeError("Still on the login page after entering the code")
    log("Login ok")


def visible_text(page):
    for sel in ("main", "body"):
        try:
            t = page.inner_text(sel, timeout=5000).strip()
            if t:
                return t[:20000]
        except Exception:
            continue
    return ""


def probe_log(line):
    with open(DEBUG / "detail_probe.txt", "a", encoding="utf-8") as f:
        f.write(line + "\n")


def workspace_id(captured):
    env = os.environ.get("SPEAKAPP_WS")
    if env:
        return env
    for c in captured:
        m = re.search(r"workspaceId=([0-9a-fA-F-]{36})", c["url"])
        if m:
            return m.group(1)
    return ""


def fetch_detail_text(page, ctx, captured, rec):
    rid = rec_id(rec)
    title = str(pick(rec, TITLE_KEYS) or "")
    start = len(captured)
    ws = workspace_id(captured)

    # 1) ask the web app's own API directly, with the same login the page uses
    base = urljoin(APP_URL, "api/")
    urls = []
    if ws:
        urls.append("%srecordings/%s?workspaceId=%s" % (base, rid, ws))
    urls += ["%srecordings/%s" % (base, rid), "%srecordings/%s/transcriptions" % (base, rid),
             "%srecordings/%s/transcription" % (base, rid)]
    for url in urls:
        try:
            r = ctx.request.get(url, headers=API_HEADERS, timeout=15000)
            probe_log("%s -> %s" % (url, r.status))
            if r.status == 200 and "json" in r.headers.get("content-type", ""):
                data = r.json()
                captured.append({"url": url, "data": data})
                probe_log("  keys/sample: " + json.dumps(trunc(data), ensure_ascii=False)[:800])
                t = text_from_captured(captured, rid, len(captured) - 1)
                if t:
                    return t, "api"
        except Exception as e:
            probe_log("%s -> error %s" % (url, type(e).__name__))

    # 2) open the recording in the web page like a person would and read what the page loads
    try:
        page.goto(APP_URL + ("?ws=%s" % ws if ws else ""), wait_until="domcontentloaded", timeout=30000)
        settle(page, 2500)
        start = len(captured)
        clicked = False
        for label in (title, title[:25]):
            if not label or clicked:
                continue
            try:
                loc = page.get_by_text(label, exact=False).first
                loc.scroll_into_view_if_needed(timeout=5000)
                loc.click(timeout=8000)
                clicked = True
            except Exception as e:
                probe_log("click '%s' failed: %s" % (label[:20], type(e).__name__))
        settle(page, 3500)
        shot(page, "detail-" + safe_id(rid)[:8])
        probe_log("opened %s -> page url %s (clicked=%s)" % (rid, page.url, clicked))
        for c in captured[start:]:
            probe_log("  loaded %s :: %s" % (c["url"], json.dumps(trunc(c["data"], 200), ensure_ascii=False)[:600]))
        t = text_from_captured(captured, rid, start)
        if t:
            return t, "api"
        body = visible_text(page)
        probe_log("  page text length %d" % len(body))
        if clicked and len(body) >= 40:
            return body, "page-text"
    except Exception as e:
        probe_log("page open failed: %s %s" % (type(e).__name__, e))
    return "", ""


def collect_recordings(page, captured):
    recs = find_recordings(captured)
    if recs:
        return recs
    for _ in range(4):
        page.mouse.wheel(0, 2500)
        page.wait_for_timeout(800)
    recs = find_recordings(captured)
    if recs:
        return recs
    for path in ("", "recordings", "library", "notes", "home"):
        try:
            page.goto(urljoin(APP_URL, path), wait_until="domcontentloaded", timeout=30000)
            settle(page, 3000)
        except Exception:
            continue
        recs = find_recordings(captured)
        if recs:
            return recs
    return []


# ----------------------------------------------------------------------------- main
def write_summary(lines):
    p = os.environ.get("GITHUB_STEP_SUMMARY")
    if p:
        with open(p, "a", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")


def main():
    if not (LOGIN_EMAIL and MAIL_USER and MAIL_PASS):
        log("::error::Secrets missing: set MAIL_USER and MAIL_PASS (and SPEAKAPP_EMAIL if the login email differs)")
        return 1
    from playwright.sync_api import sync_playwright

    for d in (DEBUG, QUEUE, STATE_DIR):
        d.mkdir(parents=True, exist_ok=True)
    captured = []

    def on_response(resp):
        try:
            if resp.status == 200 and "json" in resp.headers.get("content-type", "") \
                    and resp.request.resource_type in ("xhr", "fetch"):
                captured.append({"url": resp.url, "data": resp.json()})
        except Exception:
            pass

    def on_request(req):
        try:
            if "speakapp.com/api/" in req.url:
                auth = req.headers.get("authorization")
                if auth:
                    API_HEADERS["authorization"] = auth
        except Exception:
            pass

    code = 0
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--no-sandbox"])
        kw = {"viewport": {"width": 1366, "height": 900}, "user_agent": UA}
        if STATE_FILE.exists():
            kw["storage_state"] = str(STATE_FILE)
        ctx = browser.new_context(**kw)
        page = ctx.new_page()
        page.on("response", on_response)
        page.on("request", on_request)
        try:
            page.goto(APP_URL, wait_until="domcontentloaded", timeout=60000)
            settle(page, 3000)
            if is_login_page(page):
                login(page)
                page.goto(APP_URL, wait_until="domcontentloaded", timeout=60000)
                settle(page, 3000)
            ctx.storage_state(path=str(STATE_FILE))
            shot(page, "library")

            recs = collect_recordings(page, captured)
            (DEBUG / "network_urls.txt").write_text(
                "\n".join("%s  %s" % (c["url"], list(c["data"].keys())[:12] if isinstance(c["data"], dict)
                                      else "list[%d]" % len(c["data"])) for c in captured), encoding="utf-8")
            (DEBUG / "recordings_found.json").write_text(json.dumps(
                [{"id": rec_id(r), "title": pick(r, TITLE_KEYS), "status": r.get("status"),
                  "has_text": bool(extract_text(r)), "keys": sorted(r.keys())[:30]} for r in recs],
                ensure_ascii=False, indent=2), encoding="utf-8")
            if recs:  # one raw recording (long strings cut), to see what the list really holds
                (DEBUG / "recording_sample.json").write_text(
                    json.dumps(trunc(recs[0]), ensure_ascii=False, indent=2), encoding="utf-8")
            (DEBUG / "page_text.txt").write_text(visible_text(page)[:5000], encoding="utf-8")
            log("Finished recordings found on the page:", len(recs))
            if not recs:
                log("::error::No finished recordings found. See the reel-intake-debug artifact "
                    "(screenshots + network_urls.txt) to adjust the reader.")
                return 2

            seen = load_seen()
            have = {p.stem for p in queue_files()}
            if seen is None:
                todo = recs[:FIRST_RUN_IMPORT]
                seen = {"baseline_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                        "ignored": [rec_id(r) for r in recs[FIRST_RUN_IMPORT:]]}
                log("First run: importing the newest %d, ignoring %d older recordings"
                    % (len(todo), len(seen["ignored"])))
                SEEN.write_text(json.dumps(seen, indent=2) + "\n", encoding="utf-8")
            else:
                ignored = set(seen.get("ignored", []))
                todo = [r for r in recs if safe_id(rec_id(r)) not in have and rec_id(r) not in ignored]
            todo = todo[:MAX_NEW]

            added = missing = 0
            for rec in todo:
                text, origin = extract_text(rec), "api"
                if not text:
                    text, origin = fetch_detail_text(page, ctx, captured, rec)
                if not text:
                    log("Transcript not readable yet for", rec_id(rec))
                    missing += 1
                    continue
                save_item(rec, text, origin)
                added += 1
                log("Saved", rec_id(rec), "(%s)" % origin)
            pending, made = counts()
            write_summary(["### Reel intake", "New this run: %d | pending: %d | made: %d" % (added, pending, made)])
            log("New: %d, pending: %d, made: %d" % (added, pending, made))
            if missing:
                log("::error::%d finished recording(s) had no readable transcript. "
                    "See the reel-intake-debug artifact." % missing)
                code = 3
        except Exception as e:
            log("::error::Reel intake failed: %s: %s" % (type(e).__name__, e))
            (DEBUG / "error.txt").write_text(traceback.format_exc(), encoding="utf-8")
            shot(page, "error")
            code = 1
        finally:
            try:
                ctx.storage_state(path=str(STATE_FILE))
            except Exception:
                pass
            browser.close()
    return code


if __name__ == "__main__":
    sys.exit(main())
