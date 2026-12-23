// Marketplace Monitor by Hamid - page size (zoom) of the Facebook pages.
// Whenever Chrome is opened (or the extension is loaded / updated) every Facebook and Messenger tab of this profile is set to
// 80 % (the number can be changed on the status page). A tab is set once per browser session, so a size the person picks by
// hand afterwards is not taken back again until Chrome is opened the next time. A page is NEVER reloaded for this: only the
// size changes. Chrome keeps the size per website address (www.facebook.com, web.facebook.com ...) inside the profile.
const ZM_DEFAULT_PCT = 80;
const ZM_MIN_PCT = 25;
const ZM_MAX_PCT = 200;
const ZM_URL = /^https:\/\/(?:(?:www|web|m)\.)?(?:facebook|messenger)\.com(?:[\/:?#]|$)/i;
let zmRunning = false;

function zmIsFacebook(url) {
  return typeof url === "string" && ZM_URL.test(url);
}

function zmHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (e) {
    return "";
  }
}

async function zmSettings() {
  try {
    const s = await chrome.storage.local.get(["pageZoom", "pageZoomPct"]);
    let pct = Math.round(Number(s.pageZoomPct));
    if (!(pct >= ZM_MIN_PCT && pct <= ZM_MAX_PCT)) pct = ZM_DEFAULT_PCT;
    return { on: s.pageZoom !== false, pct: pct };
  } catch (e) {
    return { on: true, pct: ZM_DEFAULT_PCT };
  }
}

async function zmCount() {
  try {
    const d = new Date().toISOString().slice(0, 10);
    const s = await chrome.storage.local.get(["zmStats"]);
    const st = s.zmStats && s.zmStats.d === d ? s.zmStats : { d: d, n: 0 };
    st.n = Math.min(1000000, (st.n || 0) + 1);
    await chrome.storage.local.set({ zmStats: st });
  } catch (e) {
    /* a counter only */
  }
}

// Sets one tab (nothing else happens to it). seen = { tabId: "host|percent" } for this browser session; it is changed here.
// Returns true when the size was really changed.
async function zmTab(tab, cfg, seen) {
  try {
    if (!cfg.on || !tab || tab.id === undefined || tab.discarded || !zmIsFacebook(tab.url)) return false;
    const key = zmHost(tab.url) + "|" + cfg.pct;
    if (seen[tab.id] === key) return false;
    const want = cfg.pct / 100;
    let now = 1;
    try {
      now = await chrome.tabs.getZoom(tab.id);
    } catch (e) {
      return false; // the tab is gone or not ready: the next look tries again
    }
    seen[tab.id] = key;
    if (Math.abs(now - want) < 0.005) return false;
    await chrome.tabs.setZoom(tab.id, want);
    zmCount();
    return true;
  } catch (e) {
    return false; // never stops the extension
  }
}

// All tabs of this profile (serialised, the session memory is read and written once per look).
async function zmSweep() {
  if (zmRunning) return 0;
  zmRunning = true;
  let changed = 0;
  try {
    const cfg = await zmSettings();
    if (!cfg.on) return 0;
    const st = await chrome.storage.session.get(["zmSeen"]);
    const seen = st.zmSeen && typeof st.zmSeen === "object" ? st.zmSeen : {};
    const before = JSON.stringify(seen);
    const tabs = await chrome.tabs.query({ url: ["https://*.facebook.com/*", "https://*.messenger.com/*"] });
    const live = new Set();
    for (const t of tabs) {
      live.add(String(t.id));
      if (await zmTab(t, cfg, seen)) changed++;
    }
    for (const id of Object.keys(seen)) if (!live.has(id)) delete seen[id]; // closed tabs
    if (JSON.stringify(seen) !== before) await chrome.storage.session.set({ zmSeen: seen });
  } catch (e) {
    /* never stops the extension */
  } finally {
    zmRunning = false;
  }
  return changed;
}

// One tab that has just started to load or changed its address.
async function zmOne(tab) {
  try {
    if (!tab || tab.id === undefined || !zmIsFacebook(tab.url)) return;
    const cfg = await zmSettings();
    if (!cfg.on) return;
    const st = await chrome.storage.session.get(["zmSeen"]);
    const seen = st.zmSeen && typeof st.zmSeen === "object" ? st.zmSeen : {};
    const was = seen[tab.id];
    await zmTab(tab, cfg, seen);
    if (seen[tab.id] !== was) await chrome.storage.session.set({ zmSeen: seen });
  } catch (e) {
    /* never stops the extension */
  }
}

try {
  // Chrome has just been opened: the old tabs come back a little late, so look a few times.
  chrome.runtime.onStartup.addListener(() => {
    setTimeout(() => zmSweep().catch(() => {}), 3000);
    setTimeout(() => zmSweep().catch(() => {}), 15000);
    setTimeout(() => zmSweep().catch(() => {}), 40000);
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    try {
      if (!change || (change.status !== "loading" && change.url === undefined)) return;
      zmOne(tab).catch(() => {});
    } catch (e) {
      /* never stops the extension */
    }
  });
  chrome.tabs.onRemoved.addListener(() => {});
} catch (e) {
  /* no events: the minute look still works */
}
// The extension was loaded / reloaded / updated (the session memory is empty then): every open tab gets the size once.
(async () => {
  try {
    const s = await chrome.storage.session.get(["zmBoot"]);
    if (s.zmBoot) return;
    await chrome.storage.session.set({ zmBoot: Date.now() });
    setTimeout(() => zmSweep().catch(() => {}), 2500);
    setTimeout(() => zmSweep().catch(() => {}), 12000);
  } catch (e) {
    /* the minute look still works */
  }
})();
