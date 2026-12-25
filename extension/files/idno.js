// 6.9.12: the ID number of this profile comes by itself, and the small sign on the extension's icon.
// - A Chrome profile cannot see the other profiles. The Laptop Assistant (1.8.2+, 127.0.0.1 of this laptop, no internet) keeps the list 1, 2, 3 ... and gives every
//   profile its own number, never two the same. Without the Assistant (or with an older one, or with its tick off) the number is typed by hand as before.
// - The icon shows the number, or a red "!" when somebody must look: no contact with the WhatsApp program for 5 minutes, or Facebook has locked / logged out this ID
//   or closed its Marketplace. The pop-up says in plain words what to do. Nothing is opened or refreshed.
const NO_EVERY_MS = 5 * 60 * 1000;
const NO_AWAY_MS = 5 * 60 * 1000;
const NO_FB_MS = 2 * 60 * 1000; // a state of Facebook counts when it stayed for 2 minutes (a page that is still loading looks logged out for a moment)
let noBusy = false;

// Asks the Assistant (at most every 5 minutes; every minute while the first numbers are being given) and takes over the number.
async function noTick(force) {
  if (noBusy) return;
  noBusy = true;
  try {
    const s = (await chrome.storage.local.get("mmNo")).mmNo || {};
    const now = Date.now();
    const due = force || !(now - (s.at || 0) >= 0 && now - (s.at || 0) < (s.state === "wait" ? 50000 : NO_EVERY_MS));
    const st = await libLoad();
    if (!due && !(s.state === "ok" && s.no > 0 && st.settings.idNo !== s.no)) return;
    const r = await noAsk({ a: "get", cur: st.settings.idNo || 0 });
    const next = noState(s, r, now);
    await chrome.storage.local.set({ mmNo: next });
    if (next.state === "ok" && next.no > 0) await noTake(next.no);
  } finally {
    noBusy = false;
  }
}
const noTake = (no) => libLock(() => noTakeNow(no));
async function noTakeNow(no) {
  const st = await libLoad(); // read again right before it is written
  if (st.settings.idNo === no) return;
  st.settings.idNo = no;
  if (no > st.settings.idTotal) st.settings.idTotal = no <= 50 ? 50 : 100;
  await libSave(st);
}

// ---------- the sign on the icon ----------
// "gone" = since when there is no contact. Kept per browser session; a laptop that slept or a Chrome that just started begins to count again.
async function noConn(now) {
  const mem = chrome.storage.session || chrome.storage.local;
  const c = (await mem.get("mmConn")).mmConn || {};
  const ok = Number((await chrome.storage.local.get("waOkAt")).waOkAt) || 0;
  const n = { seen: now, gone: c.gone || 0, bad: false };
  if (now - ok < 90000 && now >= ok) n.gone = 0;
  else if (!n.gone || now < n.gone || now - (c.seen || 0) > 3 * 60000 || now < (c.seen || 0)) n.gone = now;
  n.bad = !!n.gone && now - n.gone >= NO_AWAY_MS;
  await mem.set({ mmConn: n });
  return n;
}
// what somebody must look at: [{ k, t, s }], the most important first
async function noTrouble() {
  const now = Date.now();
  const s = await chrome.storage.local.get(["fbState", "fbSince", "mpState"]);
  const conn = (await (chrome.storage.session || chrome.storage.local).get("mmConn")).mmConn || {};
  const out = [];
  const held = s.fbSince && now - s.fbSince >= NO_FB_MS;
  if (held && s.fbState === "checkpoint") out.push({ k: "locked", t: "Facebook has locked or suspended this ID", s: "Open Facebook in this profile and see what it asks for. Tell Hamid." });
  else if (held && s.fbState === "loggedout") out.push({ k: "out", t: "This ID is logged out of Facebook", s: "Open Facebook in this profile and log in again." });
  if (s.mpState === "blocked") out.push({ k: "mp", t: "Marketplace is closed for this ID", s: "Do not post ads from this ID. Tell Hamid." });
  if (conn.bad) out.push({ k: "wa", t: "No contact with the WhatsApp program", s: "Customer messages wait here until it is back. 1) Is the main laptop on and on the same Wi-Fi? 2) ExpressVPN on this laptop: Settings, turn ON \"Allow access to devices on local network\"." });
  return out;
}
let noShown = "";
async function noBadge() {
  try {
    const bad = (await noTrouble()).length > 0;
    const n = Number((await libLoad()).settings.idNo) || 0;
    const text = bad ? "!" : n ? String(n) : "";
    const key = text + bad;
    if (key === noShown) return;
    await chrome.action.setBadgeBackgroundColor({ color: bad ? "#DC2626" : "#1E3A8A" });
    if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ color: "#FFFFFF" });
    await chrome.action.setBadgeText({ text: text });
    await chrome.action.setTitle({ title: "Marketplace Monitor by Hamid" + (n ? " - ID " + n : "") + (bad ? " - click to see what is wrong" : "") });
    noShown = key;
  } catch (e) {
    /* only a sign */
  }
}
// Once a minute.
async function noMinute() {
  await noTick().catch(() => {});
  await noConn(Date.now()).catch(() => {});
  await noBadge();
}
// The number was changed, or the program / Facebook is back: shown at once, not a minute later
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== "local") return;
  if (ch.mpState || ch.fbState || (ch.mmLib && ch.mmLib.oldValue && ch.mmLib.newValue && (ch.mmLib.oldValue.settings || {}).idNo !== (ch.mmLib.newValue.settings || {}).idNo)) noBadge();
  if (ch.waOkAt && noShown === "!true") noConn(Date.now()).then(noBadge, () => {});
});
async function noInfo() {
  const s = (await chrome.storage.local.get("mmNo")).mmNo || {};
  return { state: s.state || "", no: s.no || 0, waitMin: s.state === "wait" ? Math.max(1, Math.ceil(((s.until || 0) - Date.now()) / 60000)) : 0, trouble: await noTrouble() };
}

// ---------- a photo or a voice message ----------
// Facebook's list only says "Sara sent a photo." The owner reads on WhatsApp that he has to look on Facebook. The words themselves stay as they are in this profile
// (they are how a message is recognised); the note is only added to what goes to WhatsApp, and taken off again when the owner's answer comes back.
const NO_KINDS = [
  [/photos?|pictures?|images?/i, "\u{1F4F7} Photo aayi hai: Facebook par dekhein"],
  [/voice|audio/i, "\u{1F3A4} Voice message aaya hai: Facebook par sunein"],
  [/videos?|reel/i, "\u{1F3A5} Video aayi hai: Facebook par dekhein"],
  [/attachments?|files?|sticker|gif/i, "\u{1F4CE} File ya tasveer aayi hai: Facebook par dekhein"]
];
const NO_MEDIA = /^(?:([^\n:!?]{1,60})\s)?sent\s+(?:you\s+)?(?:an?|the|\d{1,2})\s+((?:voice\s+(?:message|clip|note)|audio(?:\s+(?:message|clip))?|photos?|pictures?|images?|videos?|reel|attachments?|files?|sticker|gif))s?\s*\.?$/i;
function noMark(text, name) {
  const t = String(text || "");
  return t
    .split("\n")
    .map((line) => {
      const m = NO_MEDIA.exec(line.replace(/^\s*\d{1,2}\.\s+/, "").trim());
      // only Facebook's own notice, which begins with the customer's name ("I sent a photo yesterday" is something he wrote)
      if (!m || (m[1] && waFirst(m[1]) !== waFirst(name))) return line;
      const k = NO_KINDS.find((x) => x[0].test(m[2]));
      return k ? line + " (" + k[1] + ")" : line;
    })
    .join("\n");
}
const noUnmark = (text) => String(text || "").replace(/ \((?:\u{1F4F7}|\u{1F3A4}|\u{1F3A5}|\u{1F4CE}) [^()\n]{4,40}: Facebook par (?:dekhein|sunein)\)/gu, "");
