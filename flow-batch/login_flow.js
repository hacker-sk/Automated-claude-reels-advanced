// Logs in to Google with credentials from repo secrets and saves fresh Flow session cookies
// to session/cookies.json (same format run_flow.js reads). Never logs or uploads cookie values.
// It saves ONLY the cookies. It does not create or save any Flow project: a Flow run uses the project it already has saved
// (session/project.json, kept from earlier runs) and creates a new one itself only when there is none (see project_rotation.js).
// Supports the "tap Yes on your phone" prompt and the "tap the number shown on screen" prompt: it prints the number in the
// job log (and as a ::notice:: at the top of the run page) and waits for you to approve it on your phone.
// If Google asks for an authenticator code and no FLOW_GOOGLE_TOTP_SECRET is set, it clicks "Try another way" and picks the
// "Tap Yes on your phone" option instead (keep your phone ready when the job runs).
// If Google wants BOTH (phone approval and then a code), the code needs FLOW_GOOGLE_TOTP_SECRET; without it the script stops
// with a clear message right after the phone approval.
// After approval it clicks through Google's optional extra screens (recovery info, passkey offer,
// terms, etc.) by pressing Skip / Not now / Cancel / Accept, scrolling to the button and ticking
// any "I agree" checkbox first when needed.
// The sign-in page is opened through several start URLs in turn: Google answers the old ServiceLogin link with a
// "400 ... malformed" page at times, so a 400 page (or a missing email box) moves on to the next start URL.
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const EMAIL = (process.env.FLOW_GOOGLE_EMAIL || "").trim();
const PASSWORD = process.env.FLOW_GOOGLE_PASSWORD || "";
const TOTP_SECRET = (process.env.FLOW_GOOGLE_TOTP_SECRET || "").replace(/\s+/g, "");
const FLOW_URL = "https://labs.google/fx/tools/flow";
const WAIT_SEC = Number(process.env.LOGIN_WAIT_SEC) || 270;
const SESS_DIR = path.resolve(__dirname, "session");
const SESS_FILE = path.join(SESS_DIR, "cookies.json");
const DEBUG_DIR = path.resolve(__dirname, "debug-login");
fs.mkdirSync(SESS_DIR, { recursive: true });
fs.mkdirSync(DEBUG_DIR, { recursive: true });

// Start URLs for the Google sign-in page, tried in this order. After a successful sign-in the script leaves
// accounts.google.com and then opens Flow itself, so the "continue" address of the first ones is just the account page.
const ACCOUNT_URL = "https://myaccount.google.com/";
const START_URLS = [
  "https://accounts.google.com/v3/signin/identifier?hl=en&flowName=GlifWebSignIn&flowEntry=ServiceLogin&continue=" + encodeURIComponent(ACCOUNT_URL),
  "https://accounts.google.com/signin/v2/identifier?hl=en&flowName=GlifWebSignIn&flowEntry=ServiceLogin&continue=" + encodeURIComponent(ACCOUNT_URL),
  "https://accounts.google.com/?hl=en",
  "https://accounts.google.com/ServiceLogin?hl=en&continue=" + encodeURIComponent(ACCOUNT_URL),
  "https://accounts.google.com/ServiceLogin?hl=en&continue=" + encodeURIComponent(FLOW_URL),
];

function base32Decode(s) {
  const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s.toUpperCase().replace(/=+$/, "")) {
    const v = alpha.indexOf(ch);
    if (v >= 0) bits += v.toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function totp(secret) {
  const counter = Math.floor(Date.now() / 30000);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const h = crypto.createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 0xf;
  const code = (((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1000000;
  return String(code).padStart(6, "0");
}

const log = (m) => console.log(new Date().toISOString().slice(11, 19) + " " + m);

// Buttons that skip or accept Google's optional screens, in order of preference
// (skip-type buttons first, accept-type next, Cancel last).
const ACTIONS = [
  "skip", "skip for now", "not now", "no thanks", "no, thanks", "maybe later", "remind me later", "ask me later",
  "i understand", "i agree", "agree", "accept", "accept all", "got it", "continue", "done", "cancel",
];
const TERMS_RE = /terms|agree|accept|consent|privacy policy/i;

// Page text of the "approve on your phone" screen, and of the option on Google's "Try another way" list that leads to it.
const PHONE_PROMPT_BODY_RE = /check your phone|tap yes|sent a notification|sent you a notification|tap the number|device you use to sign in|google sent a notification/;
const PHONE_OPTION_RE = /tap yes|yes on your (phone|tablet)|google prompt|prompt on your|phone or tablet|use your phone|notification/i;
// Page text of a code-entry challenge (authenticator app / security code).
const CODE_CHALLENGE_BODY_RE = /verification code|authenticator|enter a code|security code|6-digit/;
// The phone prompt was refused on the phone.
const PHONE_DENIED_RE = /you tapped no|request was denied|denied the request|sign-in was declined|you declined/;

(async () => {
  if (!EMAIL || !PASSWORD) {
    console.error("FLOW_GOOGLE_EMAIL / FLOW_GOOGLE_PASSWORD secrets are missing");
    process.exit(1);
  }
  const args = ["--disable-blink-features=AutomationControlled"];
  const opts = { headless: false, ignoreDefaultArgs: ["--enable-automation"], args };
  let browser;
  try {
    browser = await chromium.launch({ ...opts, channel: "chrome" });
  } catch (e) {
    log("Chrome channel unavailable, using bundled Chromium");
    browser = await chromium.launch(opts);
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "en-US" });
  const page = await context.newPage();
  const shot = (name) => page.screenshot({ path: path.join(DEBUG_DIR, name + ".png") }).catch(() => {});
  const pathOf = () => { try { return new URL(page.url()).pathname; } catch (_) { return "?"; } };
  const clickText = async (re) => {
    const el = page.getByText(re).first();
    if (await el.isVisible().catch(() => false)) {
      await el.click({ timeout: 5000 }).catch(() => {});
      return true;
    }
    return false;
  };
  // Presses the blue "Next" button if it is there, otherwise Enter.
  const pressNext = async () => {
    const btn = page.getByRole("button", { name: /^next$/i }).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click({ timeout: 5000 }).catch(() => page.keyboard.press("Enter"));
    } else {
      await page.keyboard.press("Enter");
    }
  };

  // Names of the visible buttons/links on the page (labels only) - used to diagnose a stuck page.
  const visibleButtons = async () =>
    page
      .locator('button, [role="button"], input[type="submit"], a')
      .evaluateAll((els) =>
        els
          .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
          .map((e) => (e.innerText || e.value || e.getAttribute("aria-label") || "").trim().replace(/\s+/g, " "))
          .filter(Boolean)
          .slice(0, 20)
      )
      .catch(() => []);

  // Ticks any unticked checkbox (scrolls to it first). Used for "I agree to the terms" screens.
  const tickBoxes = async () => {
    let ticked = 0;
    const boxes = page.locator('input[type="checkbox"], [role="checkbox"]');
    const n = await boxes.count().catch(() => 0);
    for (let i = 0; i < n; i++) {
      const b = boxes.nth(i);
      const checked = await b.isChecked().catch(() => null);
      if (checked !== false) continue;
      await b.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
      await b.check({ timeout: 3000, force: true }).catch(() => {});
      if ((await b.isChecked().catch(() => true)) === false) await b.evaluate((el) => el.click()).catch(() => {});
      if ((await b.isChecked().catch(() => false)) === true) ticked++;
    }
    return ticked;
  };

  // Clicks the first matching skip/accept button, scrolling it into view first. Returns its label or "".
  const clickAction = async (labels) => {
    for (const label of labels) {
      const re = new RegExp("^\\s*" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*$", "i");
      const cands = [page.getByRole("button", { name: re }), page.getByRole("link", { name: re }), page.getByText(re)];
      for (const c of cands) {
        const el = c.first();
        if (!(await el.count().catch(() => 0))) continue;
        await el.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
        if (!(await el.isVisible().catch(() => false))) continue;
        try {
          await el.click({ timeout: 5000 });
        } catch (_) {
          await el.click({ timeout: 3000, force: true }).catch(() => {});
        }
        return label;
      }
    }
    return "";
  };

  // Handles one extra Google screen: ticks "agree" boxes, then clicks Skip / Not now / Accept / Cancel.
  // termsOnly = only act when the page talks about terms/agreeing (used on the Flow page itself).
  const handleExtraScreen = async (termsOnly) => {
    const text = await page.locator("body").innerText().catch(() => "");
    if (termsOnly && !TERMS_RE.test(text)) return "";
    let did = "";
    if (TERMS_RE.test(text)) {
      const t = await tickBoxes();
      if (t) did += "ticked " + t + " checkbox(es), ";
    }
    const labels = termsOnly ? ACTIONS.filter((l) => l !== "cancel" && l !== "done") : ACTIONS;
    const clicked = await clickAction(labels);
    if (clicked) return did + "clicked '" + clicked + "'";
    return did ? did.replace(/, $/, "") : "";
  };

  // Flow's first-visit consent pop-up ("Experience and shape AI tools for creativity": two empty boxes "Opt in to marketing emails" /
  // "Opt in to user research", buttons "Sign out" / "Next"). It covers the page. The boxes are left EMPTY and only Next / Continue / Done
  // is pressed. "Sign out" is never clicked.
  const dismissWelcome = async () => {
    let n = 0;
    for (let i = 0; i < 6; i++) {
      const marker = page.getByText(/experience and shape ai tools|opt in to marketing emails|opt in to user research/i).first();
      if (!(await marker.isVisible().catch(() => false))) break;
      const btn = page.getByRole("button", { name: /^(next|continue|accept|agree|done|got it|get started|save)$/i }).first();
      if (!(await btn.isVisible().catch(() => false))) { await page.waitForTimeout(1200); continue; }
      const label = (await btn.innerText().catch(() => "")).trim();
      await btn.click({ timeout: 5000 }).catch(() => {});
      n++;
      log("Flow welcome pop-up: pressed '" + label + "' (boxes left empty)");
      await page.waitForTimeout(1800);
    }
    return n;
  };

  // Google asked for an authenticator code but there is no TOTP secret: open "Try another way" and pick the
  // "Tap Yes on your phone" option. Returns true if that option was found and clicked.
  const switchToPhonePrompt = async () => {
    const tryLink = page.getByText(/try another way/i).first();
    if (!(await tryLink.isVisible().catch(() => false))) {
      log("No 'Try another way' link on " + pathOf());
      await shot("no-try-another-way");
      return false;
    }
    await tryLink.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(2500);
    const opt = page.getByText(PHONE_OPTION_RE).first();
    if (await opt.isVisible().catch(() => false)) {
      await opt.click({ timeout: 5000 }).catch(() => {});
      log("Chose the phone-prompt option on 'Try another way'");
      await shot("chose-phone-prompt");
      return true;
    }
    const lines = (await page.locator("body").innerText().catch(() => ""))
      .split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 15);
    log("'Try another way' did not offer a phone prompt. Options on screen: " + lines.join(" | "));
    await shot("no-phone-option");
    return false;
  };

  // The number Google shows for "tap this number on your phone" (1-3 digits on its own line, or in a "tap 42" sentence).
  const numberOnScreen = (raw) => {
    const alone = raw.split("\n").map((s) => s.trim()).filter((s) => /^\d{1,3}$/.test(s));
    if (alone.length) return alone[0];
    const m = raw.match(/\btap\s+(?:the\s+number\s+)?(\d{1,3})\b/i);
    return m ? m[1] : "";
  };

  let exitCode = 0;
  try {
    // Google's email box is not always type="email" (the new sign-in page uses a plain text box), so match it several ways.
    const emailBox = page
      .locator('input#identifierId, input[name="identifier"], input[type="email"], input[autocomplete="username"]')
      .or(page.getByRole("textbox", { name: /email or phone/i }))
      .first();

    // Open the sign-in page. A 400 "malformed request" page, or no email box, moves on to the next start URL.
    let opened = false;
    for (let i = 0; i < START_URLS.length && !opened; i++) {
      const startUrl = START_URLS[i];
      log("Opening Google sign-in (start URL " + (i + 1) + " of " + START_URLS.length + ": " + new URL(startUrl).pathname + ")");
      await context.clearCookies().catch(() => {});
      try {
        await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 40000 });
      } catch (e) {
        log("Start URL " + (i + 1) + " did not load: " + String(e.message || e).split("\n")[0]);
      }
      try {
        await emailBox.waitFor({ state: "visible", timeout: 20000 });
        opened = true;
        break;
      } catch (_) {
        const txt = await page.locator("body").innerText().catch(() => "");
        const is400 = /\b400\b|malformed|that.s an error/i.test(txt);
        log("Start URL " + (i + 1) + ": no email box" + (is400 ? " - Google answered with a 400 error page" : "") + " (page: " + pathOf() + ")");
        await shot("start-url-" + (i + 1) + "-failed");
      }
    }
    if (!opened) {
      throw new Error("Google sign-in page never showed the email box (tried " + START_URLS.length + " start URLs; last page: " + pathOf() + ")");
    }

    await emailBox.click().catch(() => {});
    await emailBox.fill(EMAIL);
    await pressNext();
    log("Email submitted");

    let pwDone = false, totpTries = 0, lastTotpAt = 0, altTried = 0, phoneNoted = false, phoneSwitches = 0;
    let phoneApprovedOnce = false, lastNum = "", resends = 0;
    let lastPath = "", pathSince = Date.now(), actsOnPath = 0, shotsTaken = 0;
    const deadline = Date.now() + WAIT_SEC * 1000;
    const bothNeededMsg =
      "Google wants BOTH the phone approval and a verification code. The code needs the FLOW_GOOGLE_TOTP_SECRET repo secret " +
      "(the authenticator app's base32 setup key); add it and run again.";
    while (Date.now() < deadline) {
      await page.waitForTimeout(1500);
      const url = page.url();
      if (!/accounts\.google\.com/.test(url)) break;
      const rawBody = await page.locator("body").innerText().catch(() => "");
      const body = rawBody.toLowerCase();

      const curPath = pathOf();
      if (curPath !== lastPath) {
        lastPath = curPath;
        pathSince = Date.now();
        actsOnPath = 0;
        log("Google page: " + curPath);
      }

      if (/wrong password|couldn.t find your google account|couldn.t sign you in|this browser or app may not be secure/.test(body)) {
        throw new Error("Google refused the sign-in (wrong credentials, or the automated browser was blocked)");
      }
      if (/captcha|type the text you hear or see/.test(body) || (await page.locator('img[src*="captcha"]').count().catch(() => 0))) {
        throw new Error("Google showed a captcha - cannot continue automatically");
      }
      if (pwDone && PHONE_DENIED_RE.test(body)) {
        throw new Error("The sign-in request was denied on the phone (tapped No / wrong number). Run the job again and tap Yes or the number shown in the log.");
      }

      const totpBox = page.locator('input[name="totpPin"], input#totpPin, input[autocomplete="one-time-code"]').first();
      if (await totpBox.isVisible().catch(() => false)) {
        if (!TOTP_SECRET) {
          // Phone already approved and Google still wants a code: both are needed, the code needs the secret.
          if (phoneApprovedOnce) throw new Error(bothNeededMsg);
          // No secret: try the phone prompt instead of giving up.
          if (phoneSwitches < 2) {
            phoneSwitches++;
            log("Google asks for a 2-step code and FLOW_GOOGLE_TOTP_SECRET is not set - trying the phone prompt instead");
            if (await switchToPhonePrompt()) continue;
          }
          throw new Error("Google asks for a 2-step code, no phone-prompt option was available, and FLOW_GOOGLE_TOTP_SECRET is not set");
        }
        if (totpTries === 0 || (Date.now() - lastTotpAt > 35000 && totpTries < 2)) {
          await totpBox.fill(totp(TOTP_SECRET));
          await pressNext();
          totpTries++;
          lastTotpAt = Date.now();
          log("2-step code submitted (try " + totpTries + ")");
        } else if (totpTries >= 2 && Date.now() - lastTotpAt > 35000) {
          throw new Error("Google rejected the 2-step code");
        }
        continue;
      }

      const pw = page.locator('input[type="password"]:visible, input[name="Passwd"]:visible').first();
      if (!pwDone && (await pw.isVisible().catch(() => false))) {
        await pw.fill(PASSWORD);
        await pressNext();
        pwDone = true;
        log("Password submitted");
        continue;
      }

      if (pwDone && TOTP_SECRET && altTried < 3 && /try another way/.test(body) && !PHONE_PROMPT_BODY_RE.test(body)) {
        altTried++;
        await clickText(/try another way/i);
        await page.waitForTimeout(1500);
        await clickText(/authenticator|verification code/i);
        log("Switched to authenticator-code challenge");
        continue;
      }

      // "Tap Yes on your phone" / "tap this number" prompt: wait for the approval on the phone (no secret needed).
      if (pwDone && PHONE_PROMPT_BODY_RE.test(body)) {
        const num = numberOnScreen(rawBody);
        if (!phoneNoted) {
          phoneNoted = true;
          log("Waiting for you to APPROVE the sign-in on your phone (up to " + WAIT_SEC + " seconds from start)");
          await shot("phone-prompt");
        }
        if (num && num !== lastNum) {
          lastNum = num;
          log("TAP THIS NUMBER ON YOUR PHONE: " + num);
          // Shows as an annotation at the top of the run page, so you do not have to open the log.
          console.log("::notice title=Tap this number on your phone::" + num);
          await shot("phone-number-" + num);
        }
        // Google's prompt can expire or not arrive: press "Resend it" / "Try again" (at most twice).
        if (resends < 2 && Date.now() - pathSince > 60000) {
          const resent = await clickText(/^\s*(resend it|resend|try again|send again)\s*$/i);
          if (resent) {
            resends++;
            lastNum = "";
            pathSince = Date.now();
            log("Phone prompt not answered for 60 seconds - asked Google to send it again (" + resends + " of 2)");
          }
        }
        continue;
      }

      // Code-entry challenge (e.g. /challenge/skotp) with no TOTP secret: switch to the phone prompt via "Try another way".
      if (pwDone && !TOTP_SECRET && /try another way|enter a code|verification code|authenticator/.test(body) && (CODE_CHALLENGE_BODY_RE.test(body) || /skotp|totp/.test(curPath))) {
        // The phone was already approved and the code is asked on top of it.
        if (phoneApprovedOnce) throw new Error(bothNeededMsg);
        if (phoneSwitches < 2 && /try another way/.test(body)) {
          phoneSwitches++;
          log("Google asks for an authenticator code and FLOW_GOOGLE_TOTP_SECRET is not set - trying the phone prompt instead (" + curPath + ")");
          if (await switchToPhonePrompt()) continue;
        }
        throw new Error("Google asks for an authenticator code and does not offer a phone prompt for this account. Set the FLOW_GOOGLE_TOTP_SECRET repo secret.");
      }

      // Anything else on accounts.google.com after the password is an extra screen
      // (recovery info, passkey offer, terms, ...): skip / accept it.
      if (pwDone) {
        if (phoneNoted) {
          log("Phone approved - continuing through Google's extra screens");
          phoneNoted = false;
          phoneApprovedOnce = true;
        }
        const did = await handleExtraScreen(false);
        if (did) {
          actsOnPath++;
          log("Extra screen " + curPath + ": " + did);
          if (shotsTaken < 6) await shot("extra-" + ++shotsTaken);
          if (actsOnPath > 8) {
            throw new Error("Clicked through " + curPath + " 8 times but Google keeps showing it. Buttons: " + (await visibleButtons()).join(" | "));
          }
        } else {
          // Nothing clickable in view: scroll down in case the button is below the fold.
          await page.mouse.wheel(0, 700).catch(() => {});
          await page.keyboard.press("End").catch(() => {});
          if (Date.now() - pathSince > 40000) {
            await shot("stuck");
            throw new Error("Stuck on Google page " + curPath + " with no Skip/Accept button found. Buttons: " + (await visibleButtons()).join(" | "));
          }
        }
      }
    }
    if (/accounts\.google\.com/.test(page.url())) {
      throw new Error("Still on Google sign-in after timeout - phone not approved in time? (path: " + pathOf() + ")");
    }

    log("Signed in, opening Flow");
    await page.goto(FLOW_URL, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(6000);
    // Flow's first-visit consent pop-up first (boxes stay empty), then any other terms/welcome dialog.
    await dismissWelcome();
    for (let i = 0; i < 6; i++) {
      if (/accounts\.google\.com/.test(page.url())) {
        const did = await handleExtraScreen(false);
        if (!did) break;
        log("Extra screen " + pathOf() + ": " + did);
        await page.waitForTimeout(3000);
        continue;
      }
      const did = await handleExtraScreen(true);
      if (!did) break;
      log("Flow dialog: " + did);
      await page.waitForTimeout(3000);
    }
    if (/accounts\.google\.com/.test(page.url())) throw new Error("Flow redirected back to sign-in (path: " + pathOf() + ")");

    const all = await context.cookies();
    const google = all.filter((c) => /google\./.test(c.domain || ""));
    const hasSession = google.some((c) => c.name === "SID" || c.name === "__Secure-1PSID");
    if (!hasSession) throw new Error("Login finished but no Google session cookie was set");
    fs.writeFileSync(SESS_FILE, JSON.stringify(google));
    await shot("flow-after-login");
    log("Saved " + google.length + " Google cookies to session/cookies.json");
  } catch (e) {
    console.error("LOGIN FAILED: " + e.message);
    console.error("Page at failure: " + pathOf());
    await shot("failure");
    exitCode = 1;
  }
  await browser.close();
  process.exit(exitCode);
})();
