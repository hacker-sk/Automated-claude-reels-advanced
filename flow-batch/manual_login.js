// One-time manual sign-in to Google Flow on THIS computer, in the REAL Google Chrome (falls back to Playwright's Chromium when Chrome is not
// installed or FLOW_BROWSER=chromium).
//
// Why real Chrome: Flow checks every generation with reCAPTCHA. In Playwright's Chromium the images failed with "Sorry, this image failed to
// generate" (not charged) - the known reCAPTCHA rejection - and the Google session was rejected whenever it was copied or reopened. People who
// run Flow automation successfully attach to a genuine Chrome with a normal profile folder and a debugging port. See chrome_path.js.
//
//   1. It starts Chrome like a normal browser (own process, flow-batch/chrome-profile, local debugging port) and opens Flow.
//   2. SIGN-IN GUARD (on by default, MANUAL_LOGIN_GUARD=off switches it off). Everything is done like a person would: the mouse travels to a
//      button along a curved path and clicks at a random spot inside it, typing has uneven key delays, pages are scrolled in small steps.
//        - Flow's start page: presses "Sign in" (or opens Google's sign-in page directly when there is no button).
//        - Gmail address and password are TYPED when the secrets FLOW_GOOGLE_EMAIL and FLOW_GOOGLE_PASSWORD are set (accounts.google.com
//          only, each step at most twice, so a wrong password can never lock the account). Without them you type them yourself.
//        - Account chooser: picks your account. A 400 error page: opens the next sign-in address.
//        - Extra Google screens (recovery phone / email, "simplify your sign-in" passkey offer, privacy / terms, "we updated", welcome, "protect
//          your account", ...): scrolls, ticks an "I agree" box when the page is about terms, and presses Skip / Not now / No thanks / I agree /
//          Got it / Continue / Done / Next. Only buttons with exactly these names are pressed, never Sign out, Change password, Remove, etc.
//          The passkey offer gets only "Not now" / "Skip" (Continue would open a Windows Hello window that nobody can click for you).
//        - 2-step verification: "tap Yes on your phone" and "tap the number on your phone" prompts are waited for (the number shown on the
//          screen is written to the workflow log in capital letters, so you can read it on the GitHub app and tap it), "Resend it" is pressed
//          after 100 s, "Don't ask again on this device" is ticked. With the secret FLOW_GOOGLE_TOTP_SECRET the 6-digit authenticator code is
//          typed for you and no phone is needed. A passkey / security-key check is left by "Try another way".
//        - Flow's first-visit pop-up ("Experience and shape AI tools ..."): Next is pressed and its marketing boxes stay empty.
//        Things only a person can do (captcha, a code sent by SMS, a video selfie, "this browser may not be secure") are announced in the
//        log and left to you in the window; nothing more is typed on those pages. Chrome's own window pop-ups (for example "Turn on sync")
//        are not part of the web page and cannot be clicked from outside: close them with the mouse if one shows up.
//   3. FIRST TIME ONLY: Chrome 137+ ignores --load-extension, so this script opens the ZAPI FLOW page of the Chrome Web Store in a tab and
//      waits until you have clicked "Add to Chrome". The extension then stays in the profile folder for good.
//   4. When Flow shows your projects (and the extension is there) it saves the Google cookies (session/cookies.json) and LEAVES THE BROWSER
//      OPEN, running on its own. The signed-in session lives in the Chrome profile folder (flow-batch/chrome-profile), so Flow Batch Images and
//      the Long Landscape Video flow step (browser mode "live") attach to that same browser; if it was closed or the laptop was restarted,
//      ensure_browser.js opens Chrome again from the same profile folder and you are still signed in.
//
// Screenshots of the prompts it meets (phone prompt, extra screens, stuck pages) are kept ONLY on the laptop in flow-batch/debug-login.
// The profile folder is KEPT on purpose in Chrome mode (it holds the extension and the login). MANUAL_LOGIN_CLEAN=1 wipes it for a fresh start
// (Playwright Chromium mode wipes by default, MANUAL_LOGIN_CLEAN=0 keeps it).
// Run it from the Flow Manual Login workflow, or by hand:  cd flow-batch  &&  node manual_login.js
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");

// Use the browser the workflows installed inside the runner folder, unless PLAYWRIGHT_BROWSERS_PATH is already set.
const PW_DIR = path.join(__dirname, "pw-browsers");
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(PW_DIR)) process.env.PLAYWRIGHT_BROWSERS_PATH = PW_DIR;
const { chromium } = require("playwright");
const { findChrome, profileDir, extensionInstalled, CHROME_EXT_ID, STORE_URL } = require("./chrome_path");

const CHROME = findChrome();
const PROFILE = profileDir(__dirname, CHROME);
const SESS_DIR = path.join(__dirname, "session");
const SESS_FILE = path.join(SESS_DIR, "cookies.json");
const DEBUG_DIR = path.join(__dirname, "debug-login");
const EXT_DIR = path.resolve(__dirname, "extension", "zapi-flow");
const START_URL = process.env.FLOW_START_URL || "https://flow.google.com/";
const PORT = parseInt(process.env.MANUAL_LOGIN_PORT || "9333", 10);
const WAIT_MIN = Math.max(1, parseInt(process.env.MANUAL_LOGIN_WAIT_MIN || "15", 10) || 15);
// Chrome mode keeps the profile unless MANUAL_LOGIN_CLEAN=1; Chromium mode wipes unless MANUAL_LOGIN_CLEAN=0.
const cleanVar = String(process.env.MANUAL_LOGIN_CLEAN === undefined ? "" : process.env.MANUAL_LOGIN_CLEAN).toLowerCase();
const CLEAN = CHROME ? (cleanVar === "1" || cleanVar === "true") : !(cleanVar === "0" || cleanVar === "false");

// Credentials come from repository secrets only, never from a file.
const EMAIL = String(process.env.FLOW_GOOGLE_EMAIL || "").trim();
const PASSWORD = String(process.env.FLOW_GOOGLE_PASSWORD || "");
const TOTP_SECRET = String(process.env.FLOW_GOOGLE_TOTP_SECRET || "").replace(/\s+/g, "");
const off = (v) => /^(0|off|false|no)$/i.test(String(v || ""));
const AUTOFILL = !!(EMAIL && PASSWORD) && !off(process.env.MANUAL_LOGIN_AUTOFILL);
const GUARD = !off(process.env.MANUAL_LOGIN_GUARD);

const SIGNIN_URLS = [
  "https://accounts.google.com/v3/signin/identifier?hl=en&flowName=GlifWebSignIn&flowEntry=ServiceLogin&continue=" + encodeURIComponent(START_URL),
  "https://accounts.google.com/ServiceLogin?hl=en&continue=" + encodeURIComponent(START_URL)
];
// Buttons that skip or accept Google's optional screens, best first (exact names only).
const SKIP_LABELS = ["skip", "skip for now", "not now", "no thanks", "no, thanks", "maybe later", "remind me later", "ask me later", "dismiss",
  "i understand", "i agree", "agree", "accept", "accept all", "got it", "continue", "done", "next", "cancel"];
const PASSKEY_LABELS = ["skip", "skip for now", "not now", "no thanks", "no, thanks", "maybe later", "remind me later", "ask me later", "cancel"];
const TERMS_RE = /terms|agree|accept|consent|privacy/i;
const PHONE_RE = /check your phone|tap yes|sent a notification|sent you a notification|tap the number|device you use to sign in|google sent a notification/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (m) => console.log(stamp() + " " + m);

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

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

async function portAnswers() {
  try { await getJson("http://127.0.0.1:" + PORT + "/json/version"); return true; } catch (e) { return false; }
}

async function waitForBrowser(child) {
  const end = Date.now() + 40000;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error("The browser closed straight away. Another browser may already be using the profile folder - close it (or stop any running workflow) and try again.");
    if (await portAnswers()) return;
    await sleep(500);
  }
  throw new Error("The browser did not open its debugging port in 40 s. Close any other browser that uses " + PROFILE + " and try again.");
}

// A browser left open by an earlier manual login holds the profile folder: close it first.
async function closeOldBrowser() {
  if (!(await portAnswers())) return;
  log("An earlier manual-login browser is still open - closing it first.");
  try {
    const old = await chromium.connectOverCDP("http://127.0.0.1:" + PORT);
    const s = await old.newBrowserCDPSession();
    await s.send("Browser.close");
  } catch (e) {}
  for (let i = 0; i < 30 && (await portAnswers()); i++) await sleep(500);
  await sleep(2000);
}

// Clean start: delete the browser profile and the old saved cookies (retries: Windows may still hold files for a moment).
async function wipeOldSession() {
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      fs.rmSync(PROFILE, { recursive: true, force: true });
      try { fs.rmSync(SESS_FILE, { force: true }); } catch (e) {}
      log("Clean start: the old browser profile and the old saved cookies were deleted.");
      return;
    } catch (e) {
      if (attempt === 6) throw new Error("Could not delete the old browser profile (" + PROFILE + "): " + String((e && e.message) || e).slice(0, 120) + ". Close every browser window on the laptop and run again.");
      await sleep(1500);
    }
  }
}

const isGoogleCookie = (c) => /google\./.test((c && c.domain) || "");
const hasLoginCookie = (list) => list.some((c) => (c.name === "SID" || c.name === "__Secure-1PSID") && isGoogleCookie(c));
function onSignedInFlowPage(urls) {
  return urls.some((u) => {
    try {
      const x = new URL(u);
      return /^(flow\.google\.com|labs\.google)$/.test(x.hostname) && !/^\/about/.test(x.pathname);
    } catch (e) { return false; }
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Human-like input: curved mouse paths with uneven speed, clicks at a random spot inside the target after a short look, key presses with
// uneven delays and now and then a longer pause, scrolling in small steps with pauses.
// ---------------------------------------------------------------------------------------------------------------------------------------
const mouse = { x: rnd(260, 520), y: rnd(260, 480) };

async function humanMove(page, x, y) {
  const sx = mouse.x, sy = mouse.y;
  const dist = Math.hypot(x - sx, y - sy);
  const steps = Math.max(12, Math.min(48, Math.round(dist / 16)));
  const cx = (sx + x) / 2 + rnd(-70, 70), cy = (sy + y) / 2 + rnd(-70, 70);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = t * t * (3 - 2 * t);   // slow start, fast middle, slow end
    const px = (1 - e) * (1 - e) * sx + 2 * (1 - e) * e * cx + e * e * x + rnd(-0.8, 0.8);
    const py = (1 - e) * (1 - e) * sy + 2 * (1 - e) * e * cy + e * e * y + rnd(-0.8, 0.8);
    await page.mouse.move(px, py);
    await sleep(rnd(5, 17));
  }
  mouse.x = x; mouse.y = y;
}

async function humanClick(page, loc) {
  await loc.scrollIntoViewIfNeeded({ timeout: 2500 }).catch(() => {});
  const box = await loc.boundingBox().catch(() => null);
  if (!box || box.width < 2 || box.height < 2) { await loc.click({ timeout: 5000 }); return; }
  const x = box.x + box.width * rnd(0.28, 0.72);
  const y = box.y + box.height * rnd(0.32, 0.68);
  await humanMove(page, x, y);
  await sleep(rnd(140, 420));
  await page.mouse.down();
  await sleep(rnd(45, 120));
  await page.mouse.up();
  await sleep(rnd(250, 700));
}

async function humanType(page, text) {
  for (const ch of text) {
    await page.keyboard.type(ch);
    await sleep(rnd(55, 165) + (Math.random() < 0.06 ? rnd(160, 430) : 0));
  }
}

async function humanFill(page, loc, text) {
  await humanClick(page, loc);
  await page.keyboard.press("ControlOrMeta+A").catch(() => {});
  await sleep(rnd(120, 300));
  await humanType(page, text);
  await sleep(rnd(350, 900));
}

async function humanScroll(page) {
  const n = 3 + Math.floor(Math.random() * 4);
  for (let i = 0; i < n; i++) {
    await page.mouse.wheel(0, rnd(90, 230)).catch(() => {});
    await sleep(rnd(200, 560));
  }
  if (Math.random() < 0.25) { await page.mouse.wheel(0, -rnd(40, 120)).catch(() => {}); await sleep(rnd(200, 400)); }
}

// A few small hand movements while waiting, so the page does not see a frozen pointer.
async function idleDrift(page) {
  if (Math.random() < 0.5) return;
  await humanMove(page, Math.max(30, mouse.x + rnd(-90, 90)), Math.max(30, mouse.y + rnd(-60, 60))).catch(() => {});
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Sign-in guard
// ---------------------------------------------------------------------------------------------------------------------------------------
const S = {
  path: "", pathSince: Date.now(), acts: 0, lastWarn: 0, warnedOnce: {},
  emailTries: 0, pwTries: 0, pwDone: false, chooserTries: 0,
  totpTries: 0, lastTotpAt: 0, altTried: 0, resend: 0,
  phoneSince: 0, phoneNote: 0, phoneKey: "", shotPhone: false,
  startTries: 0, lastStart: Date.now() - 12000, urlIdx: 0, flowActs: 0, shots: 0
};

async function shot(page, name) {
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    await page.screenshot({ path: path.join(DEBUG_DIR, name + ".png") });
  } catch (e) {}
}

function once(key, fn) { if (!S.warnedOnce[key]) { S.warnedOnce[key] = true; fn(); } }

async function visibleButtons(page) {
  return page.locator('button, [role="button"], input[type="submit"], a').evaluateAll((els) =>
    els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
      .map((e) => (e.innerText || e.value || e.getAttribute("aria-label") || "").trim().replace(/\s+/g, " "))
      .filter(Boolean).slice(0, 20)).catch(() => []);
}

async function pressNext(page) {
  const btn = page.getByRole("button", { name: /^next$/i }).first();
  if (await btn.isVisible().catch(() => false)) {
    try { await humanClick(page, btn); return; } catch (e) {}
  }
  await page.keyboard.press("Enter").catch(() => {});
}

// Ticks every unticked checkbox on the page (a person clicks the box). Used for "I agree" screens only.
async function tickBoxes(page) {
  let ticked = 0;
  const boxes = page.locator('input[type="checkbox"], [role="checkbox"]');
  const n = Math.min(8, await boxes.count().catch(() => 0));
  for (let i = 0; i < n; i++) {
    const b = boxes.nth(i);
    if ((await b.isChecked().catch(() => null)) !== false) continue;
    try { if (await b.isVisible().catch(() => false)) await humanClick(page, b); } catch (e) {}
    if ((await b.isChecked().catch(() => true)) === false) await b.check({ timeout: 3000, force: true }).catch(() => {});
    if ((await b.isChecked().catch(() => false)) === true) ticked++;
  }
  return ticked;
}

// "Don't ask again on this device" on the phone / code pages: ticked, so the next sign-in from this Chrome asks less.
async function dontAskAgain(page) {
  const b = page.getByLabel(/don.t ask again/i).first();
  if (!(await b.count().catch(() => 0))) return;
  if ((await b.isChecked().catch(() => null)) !== false) return;
  try { await humanClick(page, b); } catch (e) {}
  if ((await b.isChecked().catch(() => true)) === false) await b.check({ timeout: 3000, force: true }).catch(() => {});
}

// Presses the first visible button / link / text with exactly one of these names. Returns its name or "".
async function clickAction(page, labels) {
  for (const label of labels) {
    const re = new RegExp("^\\s*" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*$", "i");
    const cands = [page.getByRole("button", { name: re }), page.getByRole("link", { name: re }), page.getByText(re)];
    for (const c of cands) {
      const el = c.first();
      if (!(await el.count().catch(() => 0))) continue;
      await el.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
      if (!(await el.isVisible().catch(() => false))) continue;
      try { await humanClick(page, el); } catch (e) { await el.click({ timeout: 3000, force: true }).catch(() => {}); }
      return label;
    }
  }
  return "";
}

async function clickText(page, re) {
  const el = page.getByText(re).first();
  if (!(await el.isVisible().catch(() => false))) return false;
  try { await humanClick(page, el); } catch (e) { await el.click({ timeout: 3000, force: true }).catch(() => {}); }
  return true;
}

function announcePhone(nums) {
  const msg = nums.length ? "TAP THIS NUMBER ON YOUR PHONE: " + nums.join(" / ") : "TAP YES ON YOUR PHONE (or on the device where you are signed in to Google)";
  console.log("::notice title=Approve the Google sign-in::" + msg);
  log("=== " + msg + " ===");
}

// One extra Google screen (not a challenge): scroll, tick "agree" boxes when it is about terms, press Skip / Not now / Accept / ...
async function extraScreen(page, body) {
  if (S.acts >= 8) {
    once("acts-" + S.path, () => log("::warning::Pressed buttons on " + S.path + " 8 times and Google still shows it. Please do this page by hand in the window."));
    return;
  }
  let did = "";
  if (TERMS_RE.test(body)) {
    const t = await tickBoxes(page);
    if (t) did += "ticked " + t + " box(es), ";
  }
  const hasInput = (await page.locator('input[type="text"]:visible, input[type="tel"]:visible, input[type="email"]:visible, input[type="password"]:visible').count().catch(() => 0)) > 0;
  let labels = /passkey/.test(body) ? PASSKEY_LABELS : SKIP_LABELS;
  if (hasInput) labels = labels.filter((l) => l !== "next");
  const clicked = await clickAction(page, labels);
  if (did || clicked) {
    S.acts++;
    log("Extra Google screen " + S.path + ": " + did + (clicked ? "pressed '" + clicked + "'" : "").replace(/, $/, ""));
    if (S.shots < 6) await shot(page, "extra-" + ++S.shots);
    S.pathSince = Date.now();
    return;
  }
  await humanScroll(page);
  if (Date.now() - S.pathSince > 45000 && Date.now() - S.lastWarn > 60000) {
    S.lastWarn = Date.now();
    await shot(page, "stuck");
    log("::warning::No Skip / Accept button found on " + S.path + " - please do this page by hand. Buttons seen: " + (await visibleButtons(page)).join(" | "));
  }
}

// "Choose how you want to sign in" list / "Try another way": pick the authenticator code when the secret is set, else the phone prompt.
async function chooseChallenge(page) {
  if (S.altTried >= 4) return false;
  const re = TOTP_SECRET ? /authenticator|verification code/i : /tap yes|phone or tablet|google prompt/i;
  S.altTried++;
  if (await clickText(page, re)) { log("Chose the " + (TOTP_SECRET ? "authenticator code" : "phone prompt") + " sign-in check"); return true; }
  return false;
}

async function googlePage(page, u, signedIn) {
  const pth = u.pathname;
  if (pth !== S.path) {
    S.path = pth; S.pathSince = Date.now(); S.acts = 0;
    S.phoneSince = 0; S.shotPhone = false;
    log("Google page: " + pth);
  }
  const raw = await page.locator("body").innerText().catch(() => "");
  const body = raw.toLowerCase();

  // Things only a person can solve: announce once, type nothing more.
  if (/wrong password|incorrect password/.test(body)) {
    S.pwTries = 2;
    once("badpw", () => log("::warning::Google says the password is wrong. Check the FLOW_GOOGLE_PASSWORD secret, or type the password yourself in the window."));
    return;
  }
  if (/couldn.t find your google account/.test(body)) {
    S.emailTries = 2;
    once("bademail", () => log("::warning::Google cannot find that account. Check the FLOW_GOOGLE_EMAIL secret, or type the address yourself in the window."));
    return;
  }
  if (/this browser or app may not be secure|couldn.t sign you in/.test(body)) {
    S.emailTries = 2; S.pwTries = 2;
    once("insecure", () => log("::warning::Google refused this window for the sign-in. Sign in by hand in it; nothing more is typed."));
    return;
  }
  if (/type the text you hear or see/.test(body) || (await page.locator('img[src*="captcha"]').count().catch(() => 0))) {
    once("captcha", () => log("::warning::Google shows a captcha. Solve it by hand in the window."));
    return;
  }
  if (/\b400\b/.test(body) && /malformed|that.s an error/.test(body) && S.urlIdx < SIGNIN_URLS.length - 1) {
    S.urlIdx++;
    log("Google answered with a 400 page - opening sign-in address " + (S.urlIdx + 1));
    await page.goto(SIGNIN_URLS[S.urlIdx], { waitUntil: "domcontentloaded", timeout: 40000 }).catch(() => {});
    return;
  }

  // 2-step code from the authenticator app.
  const totpBox = page.locator('input[name="totpPin"], input#totpPin, input[autocomplete="one-time-code"]').first();
  if (await totpBox.isVisible().catch(() => false)) {
    await dontAskAgain(page);
    if (!TOTP_SECRET) { once("totp-hand", () => log("=== TYPE THE 6-DIGIT CODE FROM YOUR AUTHENTICATOR APP IN THE WINDOW ===")); return; }
    if (S.totpTries === 0 || (Date.now() - S.lastTotpAt > 35000 && S.totpTries < 2)) {
      await humanFill(page, totpBox, totp(TOTP_SECRET));
      await pressNext(page);
      S.totpTries++; S.lastTotpAt = Date.now();
      log("2-step code typed (try " + S.totpTries + ")");
    } else if (S.totpTries >= 2 && Date.now() - S.lastTotpAt > 35000) {
      once("totp-bad", () => log("::warning::Google rejected the 2-step code. Type a fresh code by hand in the window."));
    }
    return;
  }

  // Account chooser: pick the account.
  if (AUTOFILL && S.chooserTries < 2 && /choose an account/.test(body) && raw.toLowerCase().includes(EMAIL.toLowerCase())) {
    S.chooserTries++;
    log("Choosing the account on Google's account chooser");
    await clickText(page, new RegExp(EMAIL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
    return;
  }

  // Gmail address.
  const em = page.locator('input#identifierId, input[name="identifier"], input[type="email"], input[autocomplete="username"]').first();
  if (AUTOFILL && S.emailTries < 2 && (await em.isVisible().catch(() => false))) {
    S.emailTries++;
    await page.bringToFront().catch(() => {});
    log("Typing the Gmail address on the Google sign-in page ...");
    await humanFill(page, em, EMAIL);
    await pressNext(page);
    await sleep(3500);
    return;
  }

  // Password.
  const pw = page.locator('input[type="password"]:visible, input[name="Passwd"]:visible').first();
  if (AUTOFILL && S.pwTries < 2 && (await pw.isVisible().catch(() => false))) {
    S.pwTries++; S.pwDone = true;
    await page.bringToFront().catch(() => {});
    log("Typing the password on the Google sign-in page ...");
    await humanFill(page, pw, PASSWORD);
    await pressNext(page);
    await sleep(3500);
    return;
  }

  // Phone prompt ("tap Yes" / "tap the number").
  if (PHONE_RE.test(body)) {
    const nums = raw.split("\n").map((s) => s.trim()).filter((s) => /^\d{1,3}$/.test(s));
    const key = nums.join(",");
    const now = Date.now();
    if (!S.phoneSince) S.phoneSince = now;
    if (key !== S.phoneKey || now - S.phoneNote > 25000) { S.phoneKey = key; S.phoneNote = now; announcePhone(nums); }
    if (!S.shotPhone) { S.shotPhone = true; await shot(page, "phone-prompt"); }
    await dontAskAgain(page);
    if (TOTP_SECRET && S.altTried < 3) {
      // The authenticator code needs no phone: switch to it.
      S.altTried++;
      if (await clickText(page, /try another way/i)) { await sleep(1500); await clickText(page, /authenticator|verification code/i); log("Switched to the authenticator-code check"); }
      return;
    }
    if (now - S.phoneSince > 100000 && S.resend < 2) {
      S.resend++; S.phoneSince = now;
      if (await clickText(page, /^resend it$/i)) log("Pressed 'Resend it' (the prompt on the phone was not answered)");
    }
    await idleDrift(page);
    return;
  }

  // Passkey / security-key check: never press Continue (it opens a Windows window); go the other way.
  if (/use your passkey|passkey to confirm|security key|windows hello/.test(body) && /try another way/.test(body) && S.altTried < 4) {
    S.altTried++;
    if (await clickText(page, /try another way/i)) log("Passkey check: pressed 'Try another way'");
    return;
  }
  if (/choose how you want to sign in/.test(body)) { if (await chooseChallenge(page)) return; }

  if (pth.indexOf("/challenge") !== -1) {
    // An unknown sign-in check: only a person can answer it.
    if (Date.now() - S.pathSince > 60000 && Date.now() - S.lastWarn > 90000) {
      S.lastWarn = Date.now();
      await shot(page, "challenge");
      log("::warning::Google asks for a check on " + pth + " that cannot be done automatically. Please finish it in the window.");
    }
    return;
  }

  // Past the password: extra screens (recovery info, passkey offer, privacy / terms, welcome, "protect your account", ...).
  if (S.pwDone || signedIn) await extraScreen(page, body);
}

// Flow's own pages: the sign-in start page, and the first-visit pop-ups once signed in.
async function flowPage(page, u, signedIn) {
  if (!signedIn) {
    if (!AUTOFILL || S.startTries >= 3 || Date.now() - S.lastStart < 20000) return;
    const onAbout = /^\/about/.test(u.pathname) || u.pathname === "/" || u.pathname === "";
    if (!onAbout) return;
    S.startTries++; S.lastStart = Date.now();
    const re = /sign in|get started|try flow|create with flow/i;
    const btn = page.getByRole("button", { name: re }).or(page.getByRole("link", { name: re })).first();
    if (S.startTries <= 2 && (await btn.isVisible().catch(() => false))) {
      await page.bringToFront().catch(() => {});
      log("Flow start page: pressing the sign-in button");
      try { await humanClick(page, btn); } catch (e) { await btn.click({ timeout: 3000, force: true }).catch(() => {}); }
    } else {
      log("Flow start page has no sign-in button - opening Google's sign-in page");
      await page.goto(SIGNIN_URLS[S.urlIdx], { waitUntil: "domcontentloaded", timeout: 40000 }).catch(() => {});
    }
    return;
  }
  if (S.flowActs >= 12) return;
  const body = await page.locator("body").innerText().catch(() => "");
  // Flow's first-visit consent pop-up: Next / Continue only, the two marketing / research boxes stay EMPTY. "Sign out" is never pressed.
  if (/experience and shape ai tools|opt in to marketing emails|opt in to user research/i.test(body)) {
    const btn = page.getByRole("button", { name: /^(next|continue|accept|agree|done|got it|get started|save)$/i }).first();
    if (await btn.isVisible().catch(() => false)) {
      const label = String(await btn.innerText().catch(() => "")).trim();
      try { await humanClick(page, btn); } catch (e) { await btn.click({ timeout: 3000, force: true }).catch(() => {}); }
      S.flowActs++;
      log("Flow welcome pop-up: pressed '" + label + "' (boxes left empty)");
    }
    return;
  }
  // Another terms / welcome dialog on Flow: tick "agree" and accept (never Cancel / Done here).
  if (TERMS_RE.test(body) && /dialog|modal/.test(await page.locator('[role="dialog"]').count().then((n) => (n ? "dialog" : "")).catch(() => ""))) {
    const t = await tickBoxes(page);
    const clicked = await clickAction(page, SKIP_LABELS.filter((l) => l !== "cancel" && l !== "done" && l !== "next"));
    if (t || clicked) { S.flowActs++; log("Flow dialog: " + (t ? "ticked " + t + " box(es), " : "") + (clicked ? "pressed '" + clicked + "'" : "")); }
  }
}

async function guard(ctx, cookies) {
  const signedIn = hasLoginCookie(cookies);
  for (const page of ctx.pages()) {
    let u;
    try { u = new URL(page.url()); } catch (e) { continue; }
    try {
      if (u.hostname === "accounts.google.com") await googlePage(page, u, signedIn);
      else if (/^(flow\.google\.com|labs\.google)$/.test(u.hostname)) await flowPage(page, u, signedIn);
    } catch (e) {}
  }
}

(async () => {
  const exe = CHROME || chromium.executablePath();
  if (!exe || !fs.existsSync(exe)) throw new Error("No browser found (" + exe + "). Install Google Chrome, or run once inside flow-batch:  npx playwright install chromium");
  log(CHROME ? "Using the real Google Chrome: " + CHROME : "Google Chrome not found (or FLOW_BROWSER=chromium): using Playwright's Chromium. Flow may reject its generations (reCAPTCHA).");
  await closeOldBrowser();
  if (CLEAN) await wipeOldSession();
  else log("Profile folder kept (" + PROFILE + ").");
  fs.mkdirSync(PROFILE, { recursive: true });

  if (GUARD) {
    log("Sign-in guard is ON: " + (AUTOFILL ? "Gmail address and password are typed for you" : "you type the Gmail address and password (secrets missing or MANUAL_LOGIN_AUTOFILL is off)")
      + "; " + (TOTP_SECRET ? "the 2-step authenticator code is typed for you" : "2-step prompts (tap Yes / tap the number) are waited for - the number is written to this log")
      + "; skip / agree screens are clicked through like a person would.");
  } else {
    log("Sign-in guard is OFF (MANUAL_LOGIN_GUARD=off): sign in completely by hand in the window.");
  }
  log("The session is saved when Flow shows your projects and the browser STAYS OPEN on purpose - do not close it. You have " + WAIT_MIN + " minutes.");

  const args = [
    "--user-data-dir=" + PROFILE,
    "--remote-debugging-port=" + PORT,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1440,1020"
  ];
  if (!CHROME) {
    if (fs.existsSync(path.join(EXT_DIR, "manifest.json"))) {
      args.push("--disable-extensions-except=" + EXT_DIR, "--load-extension=" + EXT_DIR);
      log("ZAPI Flow extension is loaded in this browser.");
    } else {
      log("::warning::ZAPI Flow extension not found in " + EXT_DIR + " - the batch needs it, run the extension download step first.");
    }
  }
  args.push(START_URL);

  // The runner stops every process a job started when the job ends (it recognises them by RUNNER_TRACKING_ID). This browser must survive
  // the job, so that variable is not passed on. The Google credentials are not passed on either: the browser has no use for them.
  const env = Object.assign({}, process.env);
  delete env.RUNNER_TRACKING_ID;
  delete env.FLOW_GOOGLE_EMAIL;
  delete env.FLOW_GOOGLE_PASSWORD;
  delete env.FLOW_GOOGLE_TOTP_SECRET;
  const child = spawn(exe, args, { stdio: "ignore", detached: true, env });
  let childGone = false;
  child.on("exit", () => { childGone = true; });
  child.on("error", (e) => { childGone = true; console.error("Could not start the browser:", e.message); });

  await waitForBrowser(child);
  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + PORT);
  let closedByUser = false;
  browser.on("disconnected", () => { closedByUser = true; });

  const end = Date.now() + WAIT_MIN * 60000;
  let ok = false;
  let lastNote = 0;
  let signedVerified = false;
  let storeOpened = false;
  let lastExtCheck = 0;
  while (Date.now() < end && !closedByUser && !childGone) {
    await sleep(3000);
    const ctx = browser.contexts()[0];
    if (!ctx) continue;
    let cookies = [];
    try { cookies = await ctx.cookies(); } catch (e) { continue; }
    if (GUARD) await guard(ctx, cookies);
    const urls = ctx.pages().map((p) => p.url());
    if (!signedVerified && hasLoginCookie(cookies) && onSignedInFlowPage(urls)) {
      // Double check in a fresh tab: a signed-out visitor is sent to the public /about page.
      await sleep(6000);
      let verified = false;
      try {
        const t = await ctx.newPage();
        await t.goto(START_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
        await sleep(8000);
        verified = !/^\/about/.test(new URL(t.url()).pathname) && t.url().indexOf("accounts.google.com") === -1;
        await t.close().catch(() => {});
      } catch (e) { verified = false; }
      if (verified) signedVerified = true;
      else log("Signed-in check not passed yet - keep going in the window.");
    }
    if (signedVerified) {
      if (CHROME && Date.now() - lastExtCheck > 8000) {
        lastExtCheck = Date.now();
        if (!(await extensionInstalled(ctx, CHROME_EXT_ID))) {
          if (!storeOpened) {
            storeOpened = true;
            try {
              const sp = await ctx.newPage();
              await sp.goto(STORE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
            } catch (e) {}
            log("Signed in. Now install the ZAPI FLOW extension in this Chrome window: on the Chrome Web Store tab that opened click 'Add to Chrome', then 'Add extension'. Waiting for it ...");
          } else if (Date.now() - lastNote > 60000) {
            lastNote = Date.now();
            log("Waiting for the ZAPI FLOW extension to be installed (Add to Chrome) ... (" + Math.max(0, Math.round((end - Date.now()) / 60000)) + " min left)");
          }
          continue;
        }
        log("ZAPI FLOW extension is installed in this Chrome.");
        ok = true;
        break;
      }
      if (!CHROME) { ok = true; break; }
    } else if (Date.now() - lastNote > 60000) {
      lastNote = Date.now();
      log("Waiting for the sign-in to finish ... (" + Math.max(0, Math.round((end - Date.now()) / 60000)) + " min left)");
    }
  }

  if (!ok) {
    try { const s = await browser.newBrowserCDPSession(); await s.send("Browser.close"); } catch (e) {}
    await sleep(2000);
    try { child.kill(); } catch (e) {}
    throw new Error(closedByUser || childGone ? "The window was closed before sign-in finished. Nothing was saved." : "Time ran out before you were signed in to Flow" + (CHROME ? " and the extension was installed" : "") + ". Nothing was saved.");
  }

  const ctx = browser.contexts()[0];
  const list = (await ctx.cookies()).filter(isGoogleCookie);
  fs.mkdirSync(SESS_DIR, { recursive: true });
  fs.writeFileSync(SESS_FILE, JSON.stringify(list));
  log("Signed in. Saved " + list.length + " Google cookies to session/cookies.json");
  log("The browser stays open (do not close it). Flow Batch Images and the Long Landscape Video flow step now use this same browser.");

  // Leave the browser running on its own and end this script (the connection just drops, nothing is closed).
  child.unref();
  process.exit(0);
})().catch((e) => { console.error("::error::" + (e && e.message ? e.message : e)); process.exit(1); });
