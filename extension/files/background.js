// Marketplace Monitor 6.9.15 - this first line changes with every version on purpose: if this file is byte-for-byte the same, Chrome keeps its old copies of the files loaded below.
importScripts("config.js", "local.js", "libshare.js", "wa.js", "guard.js", "rq.js", "update.js", "heal.js", "newtab.js", "zoom.js", "idno.js");

const VERSION = chrome.runtime.getManifest().version;
const FB_URLS = ["https://www.facebook.com/*", "https://web.facebook.com/*", "https://m.facebook.com/*", "https://www.messenger.com/*"];

// ---------- identity and settings ----------
// Everything has a sensible default, so nothing has to be typed in:
//   laptop name / server address / key  -> typed override, else company policy (managed), else config.js
//   profile name                        -> typed override, else the Facebook account name, else "Profile xxxx"
function rnd(n) {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  let out = "";
  for (const b of bytes) out += chars[b % chars.length];
  return out;
}

let idsPromise = null;
function ensureIds() {
  if (!idsPromise) {
    idsPromise = (async () => {
      const s = await chrome.storage.local.get(["installId", "fallbackId"]);
      const upd = {};
      if (!s.installId) upd.installId = rnd(12);
      if (!s.fallbackId) upd.fallbackId = rnd(4);
      if (Object.keys(upd).length) await chrome.storage.local.set(upd);
      return Object.assign({}, s, upd);
    })();
  }
  return idsPromise;
}

async function getManaged() {
  try {
    return (await chrome.storage.managed.get(null)) || {};
  } catch (e) {
    return {};
  }
}

async function getConfig() {
  const ids = await ensureIds();
  const s = await chrome.storage.local.get(["serverUrl", "apiKey", "laptopName", "profileName", "detectedName", "detectedId", "lastGoodUrl", "foundUrl"]);
  const m = await getManaged();
  return {
    serverUrl: s.serverUrl || m.serverUrl || DEFAULT_CONFIG.serverUrl,
    apiKey: s.apiKey || m.apiKey || DEFAULT_CONFIG.apiKey,
    laptopName: s.laptopName || m.laptopName || DEFAULT_CONFIG.laptopName,
    profileName: s.profileName || s.detectedName || "Profile " + ids.fallbackId,
    profileSource: s.profileName ? "manual" : s.detectedName ? "auto" : "none",
    accountId: s.detectedId || "",
    installId: ids.installId,
    managed: !!(m.serverUrl || m.apiKey || m.laptopName),
    lastGoodUrl: s.lastGoodUrl || "",
    foundUrl: s.foundUrl || ""
  };
}

// The server address field may hold several addresses (separated by space, comma or ;). They are tried in order.
function urlList(cfg) {
  let list = String(cfg.serverUrl || "")
    .split(/[\s,;]+/)
    .map((u) => u.trim().replace(/\/+$/, ""))
    .filter(Boolean)
    .map((u) => (/^https?:\/\//i.test(u) ? u : "http://" + u));
  // the address found by the automatic search (when the main laptop got a new IP) is tried first
  if (cfg.foundUrl) list = [cfg.foundUrl].concat(list.filter((u) => u !== cfg.foundUrl));
  if (cfg.lastGoodUrl && list.indexOf(cfg.lastGoodUrl) > 0) {
    list = [cfg.lastGoodUrl].concat(list.filter((u) => u !== cfg.lastGoodUrl));
  }
  return list;
}

// ---------- talking to the dashboard ----------
async function noteStatus(ok, error, kind) {
  const patch = ok ? { status: { lastOk: Date.now(), lastErr: "", lastErrKind: "", lastErrAt: 0 } } : null;
  if (ok) {
    await chrome.storage.local.set(patch);
  } else {
    const s = await chrome.storage.local.get("status");
    const old = s.status || {};
    await chrome.storage.local.set({ status: { lastOk: old.lastOk || 0, lastErr: error, lastErrKind: kind || "", lastErrAt: Date.now() } });
  }
}

// ---------- finding the dashboard by itself ----------
// If the main laptop gets a new address from the WiFi router (e.g. 192.168.1.40 -> 192.168.1.38),
// the extension looks through the office network for the dashboard that has OUR key, remembers it, and carries on.
let scanning = null;
async function probe(base, key) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1500);
  try {
    const r = await fetch(base + "/api/ping", { headers: { "X-API-Key": key }, signal: ctrl.signal, cache: "no-store" });
    if (!r.ok) return false;
    const j = await r.json();
    return !!(j && j.ok);
  } catch (e) {
    return false;
  } finally {
    clearTimeout(t);
  }
}
async function findDashboard(cfg, force) {
  if (scanning) return scanning;
  const st = await chrome.storage.local.get(["lastScanAt"]);
  if (!force && st.lastScanAt && Date.now() - st.lastScanAt < 30 * 60 * 1000) return null; // at most every 30 minutes
  scanning = (async () => {
    await chrome.storage.local.set({ lastScanAt: Date.now() });
    const known = urlList(Object.assign({}, cfg, { foundUrl: "", lastGoodUrl: "" }));
    const ports = [];
    const nets = [];
    known.forEach((u) => {
      const m = /^https?:\/\/(\d+)\.(\d+)\.(\d+)\.(\d+)(?::(\d+))?/i.exec(u);
      const port = (m && m[5]) || ((/:(\d+)/.exec(u.replace(/^https?:\/\//, "")) || [])[1]) || "3000";
      if (ports.indexOf(port) === -1) ports.push(port);
      if (m && nets.indexOf(m[1] + "." + m[2] + "." + m[3]) === -1) nets.push(m[1] + "." + m[2] + "." + m[3]);
    });
    if (!ports.length) ports.push("3000");
    ["192.168.1", "192.168.0"].forEach((n) => nets.indexOf(n) === -1 && nets.push(n));
    const list = [];
    ports.forEach((p) => list.push("http://localhost:" + p)); // this laptop is the main laptop
    nets.forEach((n) => ports.forEach((p) => {
      for (let i = 1; i < 255; i++) list.push("http://" + n + "." + i + ":" + p);
    }));
    let found = null;
    let next = 0;
    const worker = async () => {
      while (!found && next < list.length) {
        const base = list[next++];
        if (known.indexOf(base) !== -1) continue; // already tried by the normal call
        if (await probe(base, cfg.apiKey)) found = found || base;
      }
    };
    await Promise.all(Array.from({ length: 48 }, worker));
    if (found) await chrome.storage.local.set({ foundUrl: found, foundAt: Date.now() });
    return found;
  })();
  try {
    return await scanning;
  } finally {
    scanning = null;
  }
}

async function call(path, method, makeBody, timeoutMs, noScan) {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.apiKey || cfg.apiKey === "PASTE-API-KEY-HERE") {
    const error = "Server address or API key is missing (Options > Advanced).";
    await noteStatus(false, error, "config");
    return { ok: false, kind: "config", error: error };
  }
  const urls = urlList(cfg);
  let last = { ok: false, kind: "network", error: "No server address." };
  for (const base of urls) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || 8000);
    try {
      const init = { method: method, headers: { "X-API-Key": cfg.apiKey }, signal: ctrl.signal, cache: "no-store" };
      if (makeBody) {
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(makeBody(cfg));
      }
      const res = await fetch(base + path, init);
      clearTimeout(timer);
      if (res.status === 402) {
        last = { ok: false, kind: "license", error: "The dashboard license has ended. Contact Hamid 0312-6293929." };
        continue;
      }
      if (res.status === 401) {
        last = { ok: false, kind: "key", error: "Wrong API key." };
        continue;
      }
      if (!res.ok) {
        last = { ok: false, kind: "http", error: "Server replied " + res.status + "." };
        continue;
      }
      if (cfg.lastGoodUrl !== base) chrome.storage.local.set({ lastGoodUrl: base });
      await noteStatus(true, "");
      try {
        const j = await res.clone().json();
        if (typeof j.refreshMin === "number") chrome.storage.local.set({ refreshMin: j.refreshMin });
        if (j && "idRule" in j) chrome.storage.local.set({ idRule: j.idRule || null });
      } catch (e) {
        /* not JSON */
      }
      return { ok: true, base: base };
    } catch (e) {
      clearTimeout(timer);
      last = {
        ok: false,
        kind: "network",
        error: "Cannot reach the dashboard at " + base + ". If it works with the VPN off but not with the VPN on, the VPN is blocking the local network."
      };
    }
  }
  if (last.kind === "network" && !noScan && cfg.apiKey) {
    const found = await findDashboard(cfg, false);
    if (found) return call(path, method, makeBody, timeoutMs, true);
  }
  await noteStatus(false, last.error, last.kind);
  return last;
}

// ---------- Ads Library: send from one profile, the other profiles pick it up ----------
async function serverFetch(path, init, timeoutMs) {
  const cfg = await getConfig();
  let lastErr = "Cannot reach the dashboard.";
  for (const base of urlList(cfg)) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
    try {
      const res = await fetch(base + path, Object.assign({ cache: "no-store", signal: ctrl.signal }, init || {}, { headers: Object.assign({ "X-API-Key": cfg.apiKey }, (init && init.headers) || {}) }));
      clearTimeout(timer);
      if (res.status === 401) return { ok: false, error: "Wrong API key." };
      return { ok: true, res: res, cfg: cfg };
    } catch (e) {
      clearTimeout(timer);
      lastErr = "Cannot reach the dashboard at " + base + ".";
    }
  }
  const found = await findDashboard(cfg, false);
  if (found) return serverFetch(path, init, timeoutMs);
  return { ok: false, error: lastErr + " The main laptop must be on." };
}
async function identity() {
  const c = await getConfig();
  return { laptop: c.laptopName, profile: c.profileName, accountId: c.accountId, installId: c.installId, extVersion: VERSION };
}

// ---------- Listing Helper ----------
async function extFetch(path, init) {
  const cfg = await getConfig();
  let lastErr = "Cannot reach the dashboard.";
  for (const base of urlList(cfg)) {
    try {
      const res = await fetch(base + path + (path.indexOf("?") === -1 ? "?" : "&") + "i=" + encodeURIComponent(cfg.installId), Object.assign({ cache: "no-store", signal: AbortSignal.timeout(60000) }, init || {}, { headers: Object.assign({ "X-API-Key": cfg.apiKey }, (init && init.headers) || {}) }));
      if (res.status === 402) return { res: null, error: "The dashboard license has ended. Contact Hamid 0312-6293929." };
      if (res.status === 401) return { res: null, error: "Wrong API key." };
      return { res: res };
    } catch (e) {
      lastErr = "Cannot reach the dashboard at " + base + ".";
    }
  }
  return { res: null, error: lastErr };
}
async function extGet(path) {
  const r = await extFetch(path);
  if (!r.res) return { ok: false, error: r.error };
  if (!r.res.ok) return { ok: false, error: "Server replied " + r.res.status };
  return Object.assign({ ok: true }, await r.res.json());
}
async function extCall(method, path, body) {
  if (!/^\/api\/ext\//.test(String(path))) return { ok: false, error: "bad path" };
  const r = await extFetch(path, method === "POST" ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) } : undefined);
  if (!r.res) return { ok: false, error: r.error };
  let j = {};
  try {
    j = await r.res.json();
  } catch (e) {
    j = {};
  }
  if (!r.res.ok) return Object.assign({ ok: false, error: j.error || "Server replied " + r.res.status }, j);
  return Object.assign({ ok: true }, j);
}
const photoCache = new Map();
async function adPhoto(id) {
  if (!/^[a-f0-9]{16}\.(jpg|png|webp)$/.test(String(id))) return { ok: false };
  if (photoCache.has(id)) return { ok: true, dataUrl: photoCache.get(id) };
  const r = await extFetch("/api/ext/photo/" + id);
  if (!r.res || !r.res.ok) return { ok: false, error: r.error || "Photo not found" };
  const buf = new Uint8Array(await r.res.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  const dataUrl = "data:" + (r.res.headers.get("content-type") || "image/jpeg") + ";base64," + btoa(bin);
  if (photoCache.size > 30) photoCache.clear();
  photoCache.set(id, dataUrl);
  return { ok: true, dataUrl: dataUrl };
}
async function adPosted(msg) {
  const cfg = await getConfig();
  const r = await extFetch("/api/ext/posted", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ installId: cfg.installId, adId: msg.adId, version: msg.version, location: msg.location })
  });
  if (!r.res) return { ok: false, error: r.error };
  return r.res.json();
}

async function handleCount(msg) {
  // a new unread message from a customer we were waiting for: no follow-up reminder for him
  if (Number(msg.count) > 0) (msg.chats || []).forEach((c) => c && !c.you && !c.grp && c.name && !waIsIgnored(c.name) && serial(() => fuCustomerSpoke(c.name)).catch(() => {}));
  if (msg.accountName) {
    const s = await chrome.storage.local.get(["detectedName", "detectedId"]);
    const id = msg.accountId || "";
    if (s.detectedName !== msg.accountName || (s.detectedId || "") !== id) {
      await chrome.storage.local.set({ detectedName: msg.accountName, detectedId: id });
      if (id && s.detectedId && s.detectedId !== id) await chrome.storage.local.remove(["mpState", "mpLimit"]); // 6.9.12: another ID is logged in here: what Facebook said about the old one is over
    }
  }
  if (msg.fbState) {
    // logged in / logged out / checkpoint, for the owner's "ids" question
    const o = await chrome.storage.local.get(["fbState", "fbStateAt", "fbSince"]);
    if (o.fbState !== msg.fbState || Date.now() - (o.fbStateAt || 0) > 60000) await chrome.storage.local.set({ fbState: msg.fbState, fbStateAt: Date.now(), ...(o.fbState !== msg.fbState || !o.fbSince ? { fbSince: Date.now() } : {}) });
  }
  waNote(msg).catch(() => {});
}

// 6.6.27: do all the Facebook tabs that show a number say (their top bar) that there is no message? A tab that does not answer (asleep, loading) counts as "cannot tell".
// 6.6.28: also gives the number on the Messenger icon (null = could not be read on every tab) and lets the remembered icon number follow the messages that were read.
let WA_BAR_SCAN_MS = 3000; // a page that does not answer (frozen) must not hold the minute check back: all tabs are asked at the same time and wait at most this long
async function waBarScan(tabs) {
  const asked = tabs.filter((t) => titleCount(t.title) > 0);
  const got = await Promise.all(
    asked.map(async (t) => {
      let info = null;
      try {
        info = await waWithin(WA_BAR_SCAN_MS, chrome.tabs.sendMessage(t.id, { type: "collect" }), null);
      } catch (e) {
        info = null;
      }
      return { own: titleCount(t.title), info: info };
    })
  );
  let quiet = true;
  let msg = 0;
  let known = true;
  let silent = false; // a tab that gave no answer at all (its page script is gone or not there yet)
  for (const g of got) {
    if (!g.info) silent = true;
    const est = waBarMsg(g.info, g.own);
    if (est !== null) msg = Math.max(msg, est);
    else known = false;
    if (est !== 0) quiet = false;
  }
  const any = got.length > 0;
  const out = { quiet: any && quiet, msg: any && known ? msg : null, silent: silent };
  waBarSeen(out.msg);
  await waLookedLowerMsg(out.msg);
  return out;
}
// 6.6.30: the extension was updated a short time ago: the Facebook tabs that were open still have the old (dead) page script until they are refreshed (update.js does that a few at a time),
// so their top bar cannot be read yet; Messenger is not opened on a guess in that time
async function waJustUpdated() {
  try {
    const u = (await chrome.storage.local.get("mmUpdated")).mmUpdated;
    return !!(u && u.to === VERSION && Date.now() - (Number(u.at) || 0) < 20 * 60000);
  } catch (e) {
    return false;
  }
}
// Once a minute: "this Chrome profile is alive" plus how many Facebook tabs are open and whether Chrome put them to sleep.
async function beat() {
  let fbTabs;
  let discarded;
  try {
    const tabs = await chrome.tabs.query({ url: FB_URLS });
    fbTabs = tabs.length;
    discarded = tabs.filter((t) => t.discarded).length;
    for (const t of tabs) await onTabTitle(t);
    rqCentralPoll(false).catch(() => {}); // the Laptop Assistant may switch smart refresh on/off for the whole laptop (at most every 10 minutes)
    await serial(() => refreshSleeping(tabs)); // same queue as the title watcher (no lost updates)
    rqKick(); // a job that was left waiting (no turn, a restart) is taken up again
    // a number stays on a tab and no tab shows a chat list: look into Messenger now and then (at most every 20 minutes)
    try {
      const sw = await tabState();
      const top = Math.max.apply(null, Object.values(sw).map((x) => x.count || 0).concat([0]));
      // 6.6.26: a number that Messenger was already looked at for does not open Messenger again (it may only be notifications); a customer who waits for an answer still does
      // 6.6.27: when every Facebook tab that shows a number says (top bar) "no message", only the 12-hour safety look remains
      let worth = await waWorthLook(top);
      let risen = false; // 6.6.30: the number on the Messenger icon is above the one that was looked at
      // a tab that shows a number but is still loading has not drawn its top bar yet: wait for the next round (a minute) instead of opening Messenger on a guess
      // 6.6.30: ...and a number that is only the memory of a number that has just gone from the title (the blink filter keeps it for a while) is nothing to look at
      if (!tabs.some((t) => titleCount(t.title) > 0)) worth = false;
      else if (tabs.some((t) => titleCount(t.title) > 0 && t.status === "loading")) worth = false;
      else if (top > 0) {
        const sc = await waBarScan(tabs);
        worth = await waWorthLook(top, sc.quiet, sc.msg);
        risen = !sc.quiet && typeof sc.msg === "number" && sc.msg > 0 && sc.msg > (await waLookedGet()).msg;
        if (worth && sc.silent && (await waJustUpdated())) worth = false;
      }
      // 6.9.9: a Messenger tab whose Marketplace folder is shut shows no customer: it does not stand in the way of a look
      const list = tabs.filter((t) => /\/messages|messenger\.com|marketplace\/inbox/.test(t.url || ""));
      let shut = false;
      if (list.length && worth) {
        const inf = await Promise.all(list.map((t) => waWithin(WA_BAR_SCAN_MS, Promise.resolve(chrome.tabs.sendMessage(t.id, { type: "collect" })).catch(() => null), null)));
        shut = inf.every((x) => x && x.mk);
      }
      if (await waAgainDue()) waSweep(false).catch(() => {});
      else if ((worth || (await waPending())) && (!list.length || shut)) {
        // 6.6.30: a new message (the icon number went up) does not wait for the next look in 3 hours, but only when the last look worked (it set the next look hours away,
        // a look that failed: an hour at most, see waFailed): a look that keeps failing cannot repeat every minute
        let force = false;
        if (risen) {
          try {
            force = (Number((await chrome.storage.local.get("waSweepDueAt")).waSweepDueAt) || 0) - Date.now() > 90 * 60000;
          } catch (e) {
            force = false;
          }
        }
        if (force) waBarNote = " (Messenger icon " + (await waLookedGet()).msg + " -> up)";
        waSweep(force).catch(() => {});
      }
    } catch (e) {
      /* optional */
    }
    pullFolder().catch(() => {});
  } catch (e) {
    /* tab info is optional */
  }
  waPoll().catch(() => {});
  await sendAlive({ fbTabs: fbTabs, discarded: discarded });
}
// Ads posted per day, live ads, renews and the Marketplace state go to the dashboard's IDs page.
async function idExtras() {
  const out = {};
  try {
    out.listing = listingSummary(await libLoad());
  } catch (e) {
    /* the Ads Library is optional */
  }
  const s = await chrome.storage.local.get(["mpState", "mpAt", "mpLimit", "act"]);
  const act = JSON.parse(JSON.stringify(s.act || {}));
  // posting an ad is work too: its time goes into the attendance slots
  try {
    const st = await libLoad();
    const since = Date.now() - 62 * 864e5;
    st.posts.forEach((e) => {
      if (!e.ts || e.ts < since) return;
      const k = dayKeyBg(e.ts);
      markSlot(act[k] || (act[k] = { likes: 0, comments: 0, videoSec: 0, feedSec: 0 }), e.ts);
    });
  } catch (e) {
    /* no library */
  }
  if (Object.keys(act).length) out.activity = { days: act };
  // a "blocked" seen once stays until a Marketplace page loads normally again
  if (s.mpState) out.mpState = s.mpState;
  if (s.mpLimit) out.mpLimit = s.mpLimit;
  return out;
}
async function sendAlive(extra) {
  const id = await identity();
  const more = await idExtras();
  return call("/api/report", "POST", () => Object.assign({ kind: "alive" }, extra || {}, more, id));
}
// Likes, comments and minutes from the Facebook tabs, added up per day (40 days kept).
async function addActivity(m) {
  const s = await chrome.storage.local.get("act");
  const act = s.act && typeof s.act === "object" ? s.act : {};
  const d = new Date();
  const k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const x = act[k] || (act[k] = { likes: 0, comments: 0, videoSec: 0, feedSec: 0 });
  const n = (v, hi) => Math.max(0, Math.min(hi, Math.round(Number(v) || 0)));
  x.likes += n(m.likes, 200);
  x.comments += n(m.comments, 100);
  x.videoSec += n(m.videoSec, 600);
  x.feedSec += n(m.feedSec, 600);
  // when the employee worked (attendance): first, last and the 15-minute slot of now
  if (m.work || n(m.likes, 200) || n(m.comments, 100) || n(m.videoSec, 600) || n(m.feedSec, 600)) markSlot(x, Date.now());
  const keys = Object.keys(act).sort();
  while (keys.length > 62) delete act[keys.shift()];
  await chrome.storage.local.set({ act: act });
}
function markSlot(x, ts) {
  if (!x.first || ts < x.first) x.first = ts;
  if (ts > (x.last || 0)) x.last = ts;
  const d = new Date(ts);
  const i = Math.floor((d.getHours() * 60 + d.getMinutes()) / 15);
  const hex = /^[0-9a-f]{24}$/.test(x.slots || "") ? x.slots.split("") : "0".repeat(24).split("");
  hex[Math.floor(i / 4)] = (parseInt(hex[Math.floor(i / 4)], 16) | (8 >> i % 4)).toString(16);
  x.slots = hex.join("");
}
function dayKeyBg(ts) {
  const d = new Date(ts);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
// ---------- Reply helper ----------
// Texts come from the dashboard (Settings > Reply helper); the last good copy is kept for when it cannot be reached.
let rhCache = null;
async function rhData(force) {
  if (!force && rhCache && Date.now() - rhCache.at < 5 * 60000) return rhCache.data;
  const r = await extGet("/api/ext/replies");
  if (r.ok) {
    rhCache = { at: Date.now(), data: r };
    await chrome.storage.local.set({ rhSaved: r });
    return r;
  }
  const s = await chrome.storage.local.get("rhSaved");
  return s.rhSaved ? Object.assign({ offline: true }, s.rhSaved) : { ok: false, offline: true, error: r.error };
}
// Price of an ad from this profile's Ads Library, by its title (used when the chat shows no price).
async function rhLibPrice(title) {
  const t = String(title || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!t) return 0;
  const st = await libLoad();
  const same = (x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim() === t;
  const posted = st.posts.find((p) => same(p.title) && p.price > 0 && p.status !== "removed"); // 6.9.13: the price it was really posted with
  if (posted) return Number(posted.price);
  for (const b of st.batches) {
    const i = (b.slots || []).findIndex((sl) => same(sl.title));
    if (i >= 0 && b.slots[i].price) return batchPrices(b, st)[i];
  }
  for (const a of st.ads) for (const v of a.versions || []) if (String(v.title || "").toLowerCase().trim() === t && a.price) return Number(a.price) || 0;
  return 0;
}
// Follow-up: after the employee answers, wait for the customer; no answer in 5 minutes -> a reminder.
async function fuSent(m, tabId) {
  const name = String(m.name || "").trim();
  if (!name) return;
  const s = await chrome.storage.local.get("fuWait");
  const w = s.fuWait || {};
  const k = name.toLowerCase();
  if (m.followup) {
    delete w[k]; // the follow-up itself was sent: no second reminder
    extCall("POST", "/api/ext/followup", { what: "done" }).catch(() => {});
  } else {
    const min = (rhCache && rhCache.data && rhCache.data.followMin) || 5;
    w[k] = { name: name, at: Date.now(), url: String(m.url || ""), tabId: tabId || null, due: Date.now() + min * 60000 };
    chrome.alarms.create("fu-check", { when: Date.now() + min * 60000 + 2000 });
  }
  await chrome.storage.local.set({ fuWait: w });
}
async function fuCustomerSpoke(name) {
  const k = String(name || "").toLowerCase().trim();
  if (!k) return;
  const s = await chrome.storage.local.get(["fuWait", "fuWant"]);
  const w = s.fuWait || {};
  const want = s.fuWant || {};
  if (!w[k] && !want[k]) return;
  delete w[k];
  delete want[k];
  await chrome.storage.local.set({ fuWait: w, fuWant: want });
}
async function fuCheck() {
  const s = await chrome.storage.local.get(["fuWait", "fuWant"]);
  const w = s.fuWait || {};
  const want = s.fuWant || {};
  let next = 0;
  for (const k of Object.keys(w)) {
    const x = w[k];
    if (Date.now() - x.at > 6 * 3600e3) {
      delete w[k];
      continue;
    }
    if (Date.now() >= x.due) {
      want[k] = { name: x.name, url: x.url, tabId: x.tabId, at: Date.now() };
      delete w[k];
      extCall("POST", "/api/ext/followup", { what: "due" }).catch(() => {});
    } else if (!next || x.due < next) next = x.due;
  }
  await chrome.storage.local.set({ fuWait: w, fuWant: want });
  if (next) chrome.alarms.create("fu-check", { when: next + 2000 });
}
// The Facebook page saw Marketplace blocked / working, or "You've reached your limit".
async function onMarketplace(msg) {
  const s = await chrome.storage.local.get(["mpState", "mpLimit"]);
  const set = {};
  if (msg.state === "ok" || msg.state === "blocked") {
    set.mpState = msg.state;
    set.mpAt = Date.now();
  }
  const today = new Date();
  const dk = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-" + String(today.getDate()).padStart(2, "0");
  if (msg.limit) set.mpLimit = dk;
  await chrome.storage.local.set(set);
  const changed = (set.mpState && set.mpState !== s.mpState) || (set.mpLimit && set.mpLimit !== s.mpLimit);
  if (changed) await sendAlive({}); // the dashboard alerts at once, not after the next heartbeat
}

async function diagnose() {
  const cfg = await getConfig();
  const out = [];
  for (const base of urlList(cfg)) {
    const t0 = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const res = await fetch(base + "/api/ping", { headers: { "X-API-Key": cfg.apiKey }, signal: ctrl.signal, cache: "no-store" });
      clearTimeout(timer);
      out.push({ url: base, reachable: true, status: res.status, ms: Date.now() - t0 });
    } catch (e) {
      clearTimeout(timer);
      out.push({ url: base, reachable: false, error: e && e.name === "AbortError" ? "timeout" : "network", ms: Date.now() - t0 });
    }
  }
  if (!out.some((r) => r.reachable && r.status === 200) && cfg.apiKey) {
    const t0 = Date.now();
    const found = await findDashboard(cfg, true);
    if (found) out.push({ url: found, reachable: true, status: 200, ms: Date.now() - t0, found: true });
  }
  return out;
}

async function info() {
  const cfg = await getConfig();
  const s = await chrome.storage.local.get(["status", "pending"]);
  let fbTabs = null;
  let discarded = 0;
  try {
    const tabs = await chrome.tabs.query({ url: FB_URLS });
    fbTabs = tabs.length;
    discarded = tabs.filter((t) => t.discarded).length;
  } catch (e) {
    /* ignore */
  }
  return {
    laptop: cfg.laptopName,
    profile: cfg.profileName,
    profileSource: cfg.profileSource,
    managed: cfg.managed,
    version: VERSION,
    urls: urlList(cfg),
    status: s.status || {},
    pending: !!s.pending,
    fbTabs: fbTabs,
    discarded: discarded
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === "count") {
    if (sender && sender.tab && waBusy.has(sender.tab.id) && !waShared.has(sender.tab.id)) msg.ownTab = true;
    onPageCount(msg, sender).catch((e) => console.error(e));
  } else if (msg.type === "act") {
    serial(() => addActivity(msg)).catch(() => {});
  } else if (msg.type === "rh") {
    rhData(!!msg.force).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  } else if (msg.type === "rhLibPrice") {
    rhLibPrice(msg.title).then((p) => sendResponse({ ok: true, price: p }), () => sendResponse({ ok: false, price: 0 }));
    return true;
  } else if (msg.type === "rhStatus") {
    extCall("POST", "/api/ext/customer", { customer: msg.customer, status: msg.status }).then(sendResponse);
    return true;
  } else if (msg.type === "rhOrder") {
    extCall("POST", "/api/ext/order", msg.order || {}).then((r) => {
      if (r.ok) serial(() => addActivity({ work: true })).catch(() => {});
      sendResponse(r);
    });
    return true;
  } else if (msg.type === "rhSent") {
    serial(() => fuSent(msg, sender.tab && sender.tab.id)).catch(() => {});
    serial(() => addActivity({ work: true })).catch(() => {});
  } else if (msg.type === "rhSpoke") {
    serial(() => fuCustomerSpoke(msg.name)).catch(() => {});
  } else if (msg.type === "rhWant") {
    chrome.storage.local.get("fuWant").then((s) => sendResponse({ ok: true, want: s.fuWant || {} }));
    return true;
  } else if (msg.type === "myscore") {
    extGet("/api/ext/myscore").then(sendResponse);
    return true;
  } else if (msg.type === "mp") {
    onMarketplace(msg).catch(() => {});
  } else if (msg.type === "ext") {
    // Listing Helper: everything is kept in this Chrome profile (no server needed).
    getConfig()
      .then((cfg) => localExt(msg.method, msg.path, msg.body, cfg))
      .then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  } else if (msg.type === "ads") {
    getConfig()
      .then((cfg) => localExt("GET", "/api/ext/ads", {}, cfg))
      .then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  } else if (msg.type === "adPhoto") {
    photoGet(msg.id).then((d) => sendResponse(d ? { ok: true, dataUrl: d } : { ok: false, error: "Photo not found" }));
    return true;
  } else if (msg.type === "adPosted") {
    getConfig()
      .then((cfg) => localExt("POST", "/api/ext/posted", { adId: msg.adId, version: msg.version, location: msg.location }, cfg))
      .then(sendResponse);
    return true;
  } else if (msg.type === "lib") {
    getConfig()
      .then((cfg) => libAction(msg, cfg))
      .then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  } else if (msg.type === "openTabs") {
    openAdTabs(msg.batchId).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  } else if (msg.type === "mySlot") {
    tabSlots().then((m) => {
      const x = sender.tab && m[sender.tab.id];
      sendResponse({ ok: true, slot: x ? x.slot : null });
    });
    return true;
  } else if (msg.type === "slotDone") {
    if (sender.tab) forgetTab(sender.tab.id);
  } else if (msg.type === "pullLib") {
    pullFolder(true)
      .then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  } else if (msg.type === "openLibrary") {
    chrome.tabs.create({ url: chrome.runtime.getURL("library.html") + (msg.section ? "#" + msg.section : "") });
  } else if (msg.type === "poll") {
    waPoll().catch(() => {});
  } else if (msg.type === "noInfo") {
    // 6.9.12: is the number given by itself, and what is wrong (pop-up, Listing Helper)
    noInfo().then(sendResponse, () => sendResponse(null));
    return true;
  } else if (msg.type === "waInfo") {
    waInfo().then(sendResponse);
    return true;
  } else if (msg.type === "waPressing") {
    if (waWithdrawn.has(msg.id)) sendResponse({ ok: false }); // 6.9.3: this page was too slow and the reply already goes another way: Enter must not be pressed here
    else {
      waPressed.add(msg.id); // from here on the reply may have gone: it is never tried again
      sendResponse({ ok: true });
    }
  } else if (msg.type === "waSleep") {
    // 6.9.3: Chrome slows the clock of a tab that is long in the background to one tick a minute; the worker's clock is not slowed
    setTimeout(() => sendResponse({ ok: true }), Math.max(0, Math.min(5000, Number(msg.ms) || 0)));
    return true;
  } else if (msg.type === "test") {
    identity()
      .then((id) => call("/api/report", "POST", () => Object.assign({ test: true }, id)))
      .then(sendResponse);
    return true; // async response
  } else if (msg.type === "ping") {
    call("/api/ping", "GET").then(sendResponse);
    return true;
  } else if (msg.type === "diagnose") {
    diagnose().then(sendResponse);
    return true;
  } else if (msg.type === "info") {
    info().then(sendResponse);
    return true;
  } else if (msg.type === "mmQuietVideo") {
    // 6.6.6: a page paused videos in a hidden tab: only counted (for the status page)
    quietCount(Number(msg.n) || 0).catch(() => {});
  } else if (msg.type === "mmAlive") {
    ensureAlarm(); // a page says hello: the minute timer is put back if it was lost
    sendResponse({ ok: true, v: VERSION });
  } else if (msg.type === "updInfo") {
    updInfo().then(sendResponse, () => sendResponse(null));
    return true;
  } else if (msg.type === "updNow") {
    updTick().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
});

// ---------- "Open all in tabs": one Create listing tab per ad ----------
const CREATE_URL = "https://www.facebook.com/marketplace/create/item";
async function tabSlots() {
  const s = await (chrome.storage.session || chrome.storage.local).get(["mmTabSlots"]);
  return s.mmTabSlots || {};
}
async function saveTabSlots(m) {
  await (chrome.storage.session || chrome.storage.local).set({ mmTabSlots: m });
}
async function forgetTab(id) {
  const m = await tabSlots();
  if (m[id]) {
    delete m[id];
    await saveTabSlots(m);
  }
}
async function openAdTabs(batchId) {
  const cfg = await getConfig();
  const s = await localExt("POST", "/api/ext/batch/start", { batchId: batchId, mode: "tabs" }, cfg);
  if (!s.ok) return s;
  const slots = s.run.batch.slots.slice(0, 10);
  const map = {}; // tabs from an older run are forgotten
  for (let i = 0; i < slots.length; i++) {
    const t = await chrome.tabs.create({ url: CREATE_URL, active: i === 0 });
    map[t.id] = { slot: i, batchId: batchId, at: Date.now() };
    await saveTabSlots(map); // saved at once, so the new tab finds its ad even if it loads fast
    try {
      await chrome.tabs.update(t.id, { autoDiscardable: false });
    } catch (e) {}
  }
  return { ok: true, opened: slots.length };
}
chrome.tabs.onRemoved.addListener((id) => forgetTab(id).catch(() => {}));

// ---------- watching Facebook tabs from the background (never sleeps) ----------
// Chrome puts windows that are behind other windows to sleep, so the page itself may not notice new
// messages. The tab title, however, is visible here at once, and sleeping tabs are refreshed now and then.
const sess = chrome.storage.session || chrome.storage.local;
function isFbUrl(u) {
  return /^https:\/\/(www\.|web\.|m\.)?facebook\.com\/|^https:\/\/www\.messenger\.com\//.test(String(u || ""));
}
function titleCount(t) {
  const m = /^\((\d+)\+?\)/.exec(String(t || ""));
  return m ? parseInt(m[1], 10) : 0;
}
async function tabState() {
  const s = await sess.get(["mmTabs"]);
  return s.mmTabs || {};
}
async function saveTabState(st) {
  await sess.set({ mmTabs: st });
}
let lastTitleReport = 0;
// Facebook makes the title blink when a message arrives: "(1) Facebook" <-> "Ali sent you a message".
// A title without a number therefore does NOT mean "0 unread": the number only counts as 0 after
// 12 seconds without any number, and never while the page is (re)loading.
const BLINK_MS = 12000;
let tabQueue = Promise.resolve();
function serial(fn) {
  // one job that never ends must not hold up the next ones: after 3 minutes the queue moves on
  const run = () => Promise.race([Promise.resolve().then(fn), new Promise((r) => setTimeout(r, 180000))]);
  const p = tabQueue.then(run, run);
  tabQueue = p.catch(() => {});
  return p;
}
const recheckTimers = {};
function stableCount(rec, raw, loading, now) {
  rec = Object.assign({ count: 0, at: now }, rec || {});
  if (raw > 0) {
    rec.lastNumAt = now;
    rec.zeroSince = 0;
    if (rec.count !== raw) {
      rec.count = raw;
      rec.at = now;
    }
    return rec;
  }
  if (loading || !rec.count) return rec;
  if (!rec.zeroSince) rec.zeroSince = now;
  if (now - rec.zeroSince >= BLINK_MS && now - (rec.lastNumAt || 0) >= BLINK_MS) {
    rec.count = 0;
    rec.at = now;
    rec.zeroSince = 0;
  }
  return rec;
}
function scheduleRecheck(tabId) {
  clearTimeout(recheckTimers[tabId]);
  recheckTimers[tabId] = setTimeout(() => {
    delete recheckTimers[tabId];
    chrome.tabs.get(tabId).then((t) => onTabTitle(t), () => {});
  }, BLINK_MS + 800);
}
// raw = the number Facebook shows right now (0 = no number); returns {changed, total}
async function updateTab(tabId, raw, loading) {
  const st = await tabState();
  const old = st[tabId];
  const rec = stableCount(old, raw, loading, Date.now());
  if (rec.catchUntil) {
    // 6.6.6: this tab was just refreshed by the safety refresh: more unread than before = the reload found something the live page had missed
    if (Date.now() > rec.catchUntil) {
      delete rec.catchUntil;
      delete rec.catchPre;
    } else if (rec.count > (rec.catchPre || 0)) {
      delete rec.catchUntil;
      delete rec.catchPre;
      rqCaught().catch(() => {});
    }
  }
  st[tabId] = rec;
  await saveTabState(st);
  if (rec.count > 0 && raw === 0 && !loading) scheduleRecheck(tabId);
  const total = Math.max.apply(null, Object.values(st).map((x) => x.count || 0).concat([0]));
  // rose: a number appeared or went up (a number that goes down, or the same number again, brings no new message)
  return { changed: !old || old.count !== rec.count, rose: (!old && rec.count > 0) || (!!old && rec.count > (old.count || 0)), total: total };
}
function onTabTitle(tab) {
  if (!tab || !isFbUrl(tab.url)) return Promise.resolve();
  return serial(async () => {
    const u = await updateTab(tab.id, titleCount(tab.title), tab.status !== "complete");
    if (!u.changed) return;
    await waLookedLower(u.total); // notifications were cleared: the number that was looked at follows it down
    let info = null;
    try {
      info = await waWithin(15000, chrome.tabs.sendMessage(tab.id, { type: "collect" }), null); // a frozen page must never stop the others
    } catch (e) {
      info = null;
    }
    // the page shows a new number but no unread chat (home, Marketplace dashboard...): look into Messenger ourselves
    // 6.6.18: only when the number went UP (a new message or notification), not when it goes down or blinks
    // 6.6.26: ...and only when the number is above the one Messenger was already looked at for (the number also counts notifications)
    // 6.6.27: ...and not when the top bar of the page shows that the Messenger icon has no number and the bell explains the number in the title
    // 6.6.30: the title number is kept by the blink filter for a while after it has gone, so a new message can arrive as a number that is not "above" it: the number on the
    // Messenger icon above the one that was looked at counts as a new message on its own
    const est0 = waBarMsg(info, titleCount(tab.title));
    if (!u.rose && est0 > 0 && titleCount(tab.title) > 0 && !waBusy.has(tab.id) && (!info.list || info.mk) && !((info.chats) || []).some((c) => c && !c.you && c.src === "unread")) {
      waBarSeen(est0);
      if (est0 > (await waLookedGet()).msg) {
        waBarNote = waBarText(info);
        waSweep(true).catch(() => {});
      }
    }
    if (u.rose && u.total > 0 && !waBusy.has(tab.id) && info && (!info.list || info.mk) && !((info.chats) || []).some((c) => c && !c.you && c.src === "unread")) {
      const own = titleCount(tab.title);
      let quiet = waBarQuiet(info, own);
      for (let again = 0; again < 2 && !quiet && waBarLag(info, own); again++) {
        // the title may be a moment ahead of the icons, or the page is still drawing its top bar: read the page again before calling the number a message
        await new Promise((r) => setTimeout(r, WA_BAR_RETRY_MS));
        let next = null;
        try {
          next = await waWithin(15000, chrome.tabs.sendMessage(tab.id, { type: "collect" }), null);
        } catch (e) {
          next = null;
        }
        if (!next || !next.bar) break;
        info = Object.assign({}, info, { bar: next.bar });
        quiet = waBarQuiet(info, own);
      }
      const bmsg = waBarMsg(info, own);
      waBarSeen(bmsg);
      if (await waWorthLook(u.total, quiet, bmsg)) {
        waBarNote = waBarText(info);
        waSweep(true).catch(() => {});
      } else if (quiet && (await waWorthLook(u.total, false))) {
        await waDbg({}, "Facebook shows the number " + u.total + " but no message" + waBarText(info) + ": Messenger not opened");
      }
    }
    await waLookedLowerMsg(waBarMsg(info, titleCount(tab.title))); // messages that were read: the remembered icon number follows it down (an open Messenger panel hides the number: the title still counts it)
    const msg = Object.assign({ chats: [], rows: [], fbState: "" }, info || {}, { type: "count", ownTab: waBusy.has(tab.id) && !waShared.has(tab.id) });
    msg.count = u.total;
    lastTitleReport = Date.now();
    await handleCount(msg);
  });
}
// reports from the page itself go through the same blink filter
function onPageCount(msg, sender) {
  if (!sender || !sender.tab || sender.tab.id === undefined) return handleCount(msg);
  return serial(async () => {
    const u = await updateTab(sender.tab.id, Number(msg.count) || 0, false);
    msg.count = u.total;
    await handleCount(msg);
  });
}
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.title !== undefined || change.status === "complete") onTabTitle(tab).catch(() => {});
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const st = await tabState();
  if (st[tabId]) {
    delete st[tabId];
    await saveTabState(st);
  }
});

// Facebook tabs that are hidden and quiet are refreshed every 5 minutes, so their unread number is fresh (rq.js does the refreshing:
// one tab at a time, the pace slows down by itself when pages load slowly, the Assistant gives the turns between Chrome profiles).
// Here only the tabs that are due are put into that queue.
// Never the tab you are looking at, never while creating or editing a listing or on the Selling page, never a tab
// that holds typed text or was used in the last 10 minutes (6.4.4) - rq.js looks at the tab again right before it is reloaded.
async function refreshSleeping(tabs) {
  const sm = await rqSettings();
  const cycle = await rqCycleMs(sm);
  const st = await tabState();
  await rqEnsure();
  const now = Date.now();
  // 6.6.18: the only routine refresh is one safety refresh per tab per hour (rq.js), in the sequence laptop 01, 02 ... 25; a tab that stops giving
  // data (asleep / unloaded / its helper is dead) is woken at once. The 5-minute "refresh every tab" mode is gone.
  const routine = await rqRoutineOn();
  let first = null;
  let changed = false;
  for (const t of tabs) {
    try {
      chrome.tabs.update(t.id, { autoDiscardable: false }).catch(() => {});
    } catch (e) {
      /* older Chrome */
    }
    if (mmIsAdUrl(t.url, true)) continue; // an ad is made or changed (or the Selling page): never touched
    // Smart refresh: Chrome has unloaded the tab (it is not running at all): wake it, but not again and again
    if ((sm.smart || !routine) && t.discarded) {
      if (!isFbUrl(t.url) || waBusy.size || rqHas(t.id)) continue;
      // (a tab that is only seen here is not stored unless it is woken: when somebody opens it later it starts its own cycle)
      const old = st[t.id];
      const r = old || { count: 0, at: now, seenAt: now, sAt: now, reloadAt: now - cycle + RQ_SMART_FIRST_MS };
      if (await smartWake(t, r, now)) {
        st[t.id] = r;
        changed = true;
      }
      continue;
    }
    if (t.status !== "complete") continue;
    let focused = false;
    try {
      const w = await chrome.windows.get(t.windowId);
      focused = w.focused && w.state !== "minimized";
    } catch (e) {
      focused = false;
    }
    if ((focused && t.active) || waBusy.size) continue; // nothing is reloaded while a reply is going out
    let rec = st[t.id];
    if (sm.smart || !routine) {
      // A tab seen for the first time (Chrome started, or this extension was updated; the title watcher has usually made its record a
      // moment earlier): its first safety refresh is somewhere inside the cycle, by this laptop's number and this profile, so that
      // nothing refreshes together. No early refresh after 90 seconds or 5 minutes any more.
      if (!rec) rec = st[t.id] = { count: titleCount(t.title), at: now };
      if (!rec.sAt) {
        if (first === null) first = await rqSmartFirstMs(cycle, now);
        const virt = now - cycle + first;
        rec.sAt = now;
        rec.reloadAt = virt;
        rec.at = Math.min(rec.at || now, virt);
        changed = true;
      }
    } else if (!rec) {
      // a tab seen for the first time: its first refresh comes after 90 seconds plus this laptop's share (laptop 01 = 0 s ... laptop 25 = 264 s),
      // so the laptops of the office do not all refresh in the same minute
      if (first === null) first = RQ_FIRST_MS + (await rqFirstOffsetMs());
      const virt = now - cycle + first;
      rec = { count: titleCount(t.title), at: virt, seenAt: now, reloadAt: virt };
      st[t.id] = rec;
      changed = true;
    }
    if (rqHas(t.id)) continue; // already waiting for its turn
    if ((sm.smart || !routine) && smartPingable(t.url) && (await smartLook(t, rec, now))) changed = true; // asleep? (a local question to the page, no internet)
    if (rqHas(t.id)) continue;
    const last = Math.max(rec.at || 0, rec.reloadAt || 0);
    if (routine && now - last >= cycle) {
      // looked at again now: the tab may have become an ad page, may hold typed text or may just have been used (and once more right before the reload)
      if (!(await mmTabSafeToReload(t.id, true))) continue; // tried again at the next minute
      await rqEnqueue(t.id, "sleep", { selling: true });
    }
  }
  if (changed) await saveTabState(st);
}

// ---------- smart refresh (6.6.0): is this tab asleep? ----------
// Chrome can freeze a hidden tab (its page stops running: no answer to the extension, no new messages) or unload it.
// Once a minute every Facebook tab that nobody is looking at is asked "are you there?" - a local message inside Chrome,
// no internet. A tab that does not answer 3 times in a row over 3 minutes is asleep and is refreshed (through the one queue).
// After waking a tab it is left alone for 10 minutes; while it stays dead the pause doubles (10, 20, 40, 60 minutes).
// only pages that get the helper script can answer (not m.facebook.com): for the others "no answer" would not mean "asleep"
function smartPingable(u) {
  return /^https:\/\/(www\.|web\.)?facebook\.com\//.test(String(u || "")) || /^https:\/\/www\.messenger\.com\//.test(String(u || ""));
}
function smartCool(rec) {
  return Math.min(SMART_COOL_MAX_MS, SMART_COOL_MS * Math.pow(2, Math.min(3, rec.asleepN || 0)));
}
async function smartLook(t, rec, now) {
  const u = await mmTabUse(t.id);
  if (u.known) {
    const was = rec.deadN || rec.deadSince;
    rec.deadN = 0;
    rec.deadSince = 0;
    rec.okAt = now;
    rec.draft = !!u.draft; // remembered: a page that falls asleep while somebody is writing a reply is not reloaded over it
    rec.draftAt = now;
    // alive for a long time after the last wake-up: the pauses start from 10 minutes again
    if (rec.asleepN && now - (rec.asleepAt || 0) > 30 * 60 * 1000) rec.asleepN = 0;
    return !!was;
  }
  if (t.status !== "complete") return false;
  rec.deadN = (rec.deadN || 0) + 1;
  if (!rec.deadSince) rec.deadSince = now;
  if (rec.deadN < SMART_DEAD_N || now - rec.deadSince < SMART_DEAD_MS) return true;
  return await smartWake(t, rec, now);
}
// Puts a sleeping tab into the queue, unless it was woken (or refreshed) a moment ago.
async function smartWake(t, rec, now) {
  // the last time the page answered it held typed text (a half written reply): a frozen page cannot be asked again, so it is left alone
  // (for 2 hours at most; a page that answers again with no typed text is refreshed normally)
  if (rec.draft && now - (rec.draftAt || 0) < 2 * 3600 * 1000 && !t.discarded) return false;
  const cool = smartCool(rec);
  if (now - (rec.asleepAt || 0) < cool || now - (rec.rAt || 0) < SMART_COOL_MS) return false; // rAt = when this extension really reloaded it last
  // Chrome gives an unloaded tab a new number every time, so the pause above cannot follow it: a profile whose tabs keep falling asleep is
  // woken at most 6 times in 30 minutes in all
  let wakes = [];
  try {
    wakes = ((await chrome.storage.local.get("mmWakes")).mmWakes || []).filter((x) => now - x < SMART_WAKES_MS);
  } catch (e) {
    wakes = [];
  }
  if (wakes.length >= SMART_WAKES_MAX) return false;
  wakes.push(now);
  chrome.storage.local.set({ mmWakes: wakes }).catch(() => {});
  rec.asleepAt = now;
  rec.asleepN = (rec.asleepN || 0) + 1;
  rec.deadN = 0;
  rec.deadSince = 0;
  await rqEnqueue(t.id, "asleep", { dead: true });
  return true;
}

// 6.6.6: how many videos were paused in hidden tabs today (the page script sends it at most every 30 seconds)
async function quietCount(n) {
  if (!(n > 0)) return;
  await serial(async () => {
    const d = new Date().toISOString().slice(0, 10);
    const s = await chrome.storage.local.get(["mmQuietStats"]);
    const st = s.mmQuietStats && s.mmQuietStats.d === d ? s.mmQuietStats : { d: d, n: 0 };
    st.n = Math.min(1000000, (st.n || 0) + Math.min(n, 1000));
    await chrome.storage.local.set({ mmQuietStats: st });
  });
}

// ---------- heartbeat alarm ----------
function ensureAlarm() {
  chrome.alarms.get("beat", (a) => {
    if (!a) chrome.alarms.create("beat", { delayInMinutes: 0.3, periodInMinutes: 1 });
  });
  chrome.alarms.get("wapoll", (a) => {
    if (!a) chrome.alarms.create("wapoll", { delayInMinutes: 0.25, periodInMinutes: 0.5 });
  });
}
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "beat") beat().catch((e) => console.error(e));
  if (alarm.name === "beat") updTick().catch(() => {});
  if (alarm.name === "beat") noMinute().catch(() => {});
  if (alarm.name === "beat") healTick().catch(() => {});
  if (alarm.name === "beat") zmSweep().catch(() => {});
  if (alarm.name === "beat") waOwnClean().then(() => waSpareMessenger()).catch(() => {});
  if (alarm.name === "wapoll") waPoll().catch(() => {});
  if (alarm.name === "fu-check") serial(() => fuCheck()).catch(() => {});
});
ensureAlarm();
chrome.runtime.onStartup.addListener(ensureAlarm);
updStart().catch(() => {});
noMinute().catch(() => {}); // 6.9.12
// Clicking the extension icon opens the Ads Library (the status page is one click away from there).
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL("library.html") }));

// Right after "Load unpacked" the status page opens by itself (not when the company policy installed it).
chrome.runtime.onInstalled.addListener(async (details) => {
  ensureAlarm();
  if (details.reason === "install") {
    const cfg = await getConfig();
    if (!cfg.managed) chrome.runtime.openOptionsPage();
  }
});
