// 6.6.8 - 6.6.16: a new tab opens the Marketplace Selling dashboard by itself.
// 6.6.13 - 6.6.15 tried the Inbox as the start page; it did not open for the owner, so 6.6.16 is back on the Selling dashboard.
// The extension looks at a tab the moment YOU open it (Ctrl+T, the + button, a new window) and, if it is Chrome's empty
// new-tab page, sends it to the start page. At the start of Chrome, and when a new window opens, the same is done for a window
// whose ONLY tab is empty (the new-tab page, or a plain about:blank page when Chrome is set to start with one).
// Nothing else is touched: not the tabs this extension opens itself (they have an address from the start), not tabs that
// Chrome restores, not a tab where an address was already typed, not incognito, not small pop-up windows.
// 6.6.12: when a Chrome profile starts (or a window opens) and NO Facebook / Messenger tab exists in the profile, the start page is
// opened whatever the first page is (a launcher page, a start page of any kind): it replaces an empty page that is alone in its
// window, or comes as a tab of its own (in front unless the first page is an ordinary website, e.g. a link from another program).
// Switch: "New tab" on the status page (default on). Imported by background.js (service worker).
const NT_DEFAULT_URL = "https://www.facebook.com/marketplace/you/dashboard";
const NT_BLANK_RE = /^(chrome:\/\/(newtab|new-tab-page|new-tab-page-third-party)(\/|\?|#|$)|chrome-search:\/\/(local-ntp|most-visited)\/|chrome-untrusted:\/\/new-tab-page)/i;
const NT_FRESH_MS = 4000; // a tab that was created this moment may still be empty and become the new-tab page a moment later
const ntFresh = new Map(); // tabId -> when it was created
const ntBusy = new Set(); // tabs being looked at right now (the two events of one tab must not both act)

function ntIsBlank(url) {
  return NT_BLANK_RE.test(String(url || ""));
}
// a plain empty page: only ever sent on when it is the one and only tab of a window (see ntEmpty)
function ntIsBare(url) {
  return /^about:blank\/?$/i.test(String(url || "").trim());
}
// the page of ANOTHER extension (a new-tab page that a speed-dial extension puts in place of Chrome's own): same rule as about:blank
function ntIsOtherExt(url) {
  const m = /^chrome-extension:\/\/([a-p]{32})\//i.exec(String(url || ""));
  let me = "";
  try {
    me = String(chrome.runtime.id || "").toLowerCase();
  } catch (e) {
    me = "";
  }
  return !!m && m[1].toLowerCase() !== me;
}

// The address to open: the one typed on the status page when it is a Facebook address, else the Selling page.
function ntAddress(typed) {
  try {
    const u = new URL(String(typed || "").trim());
    if (u.protocol === "https:" && /^(www\.|web\.)?facebook\.com$/i.test(u.hostname)) return u.href;
  } catch (e) {
    /* not an address */
  }
  return NT_DEFAULT_URL;
}

async function ntCount() {
  try {
    const d = new Date().toISOString().slice(0, 10);
    const s = await chrome.storage.local.get(["ntStats"]);
    const st = s.ntStats && s.ntStats.d === d ? s.ntStats : { d: d, n: 0 };
    st.n = Math.min(1000000, (st.n || 0) + 1);
    await chrome.storage.local.set({ ntStats: st });
  } catch (e) {
    /* a counter only */
  }
}

// What the last look found, for the status page: only the kind of page (never an address that was typed) and what was done.
async function ntNote(what, result) {
  try {
    const e1 = { at: Date.now(), what: String(what || "").slice(0, 40), result: String(result || "").slice(0, 60) };
    const s = await chrome.storage.local.get(["ntLog"]);
    let log = Array.isArray(s.ntLog) ? s.ntLog.slice(-8) : [];
    log = log.filter((x) => !(x && x.what === e1.what && x.result === e1.result)); // the same look again: only the time moves on
    log.push(e1);
    while (log.length > 8) log.shift();
    await chrome.storage.local.set({ ntLast: e1, ntLog: log }); // ntLog: the last 8 looks, for the status page
  } catch (e) {
    /* only a note */
  }
}
function ntKind(t) {
  const u = String((t && (t.pendingUrl || t.url)) || "");
  if (ntIsBlank(u)) return "new-tab page";
  if (ntIsBare(u)) return "about:blank";
  if (ntIsOtherExt(u)) return "another extension's page";
  try {
    const x = new URL(u);
    return "page at " + (/^https?:$/.test(x.protocol) ? x.host : x.protocol + "//" + x.host);
  } catch (e) {
    return "a page with an address";
  }
}
// a note about a page that was left alone: not when the start page was opened in the last minute (that note is the important one)
async function ntNoteSoft(what, result) {
  try {
    const s = await chrome.storage.local.get(["ntLast"]);
    if (s.ntLast && Date.now() - s.ntLast.at < 60000 && /start page/.test(String(s.ntLast.result))) return;
  } catch (e) {
    /* go on */
  }
  await ntNote(what, result);
}

// Is this tab an empty page that may be sent on? sole: it is the only tab of its window (the caller has seen that).
function ntEmpty(t, sole) {
  if (!t) return false;
  if (t.pendingUrl && !ntIsBlank(t.pendingUrl)) return false; // an address is already on its way
  if (ntIsBlank(t.url) || ntIsBlank(t.pendingUrl)) return true;
  return !!sole && (ntIsBare(t.url) || ntIsOtherExt(t.url)) && !t.pendingUrl && !t.openerTabId; // about:blank or another extension's start page: only alone in its window and not made by a page
}

// tab: what Chrome told us about the tab. opts.sole: it is the only tab of its window.
// Sends it to the start page when it really is an empty page.
async function ntHandle(tab, opts) {
  if (!tab || tab.id === undefined || ntBusy.has(tab.id)) return false;
  ntBusy.add(tab.id);
  try {
    return await ntHandleOne(tab, opts || {});
  } finally {
    ntBusy.delete(tab.id);
  }
}
async function ntHandleOne(tab, opts) {
  try {
    if (tab.incognito) return false;
    if (!ntEmpty(tab, opts.sole)) return false;
    if (tab.active === false) return false; // restored or opened in the background: not a tab you just opened
    const s = await chrome.storage.local.get(["newTabDash", "ntUrl"]);
    if (s.newTabDash === false) {
      await ntNote(ntKind(tab), "switch is off");
      return false;
    }
    let w = null;
    try {
      w = await chrome.windows.get(tab.windowId);
    } catch (e) {
      return false;
    }
    if (w && w.type && w.type !== "normal") return false; // pop-ups and apps keep their own page
    // once more, right now: an address typed and entered in the last moment must not be pushed aside
    const t = await chrome.tabs.get(tab.id);
    if (!t || t.incognito || !ntEmpty(t, opts.sole)) return false;
    await chrome.tabs.update(tab.id, { url: ntAddress(s.ntUrl) });
    ntFresh.delete(tab.id);
    await ntCount();
    await ntNote(ntKind(tab), "sent to the start page");
    return true;
  } catch (e) {
    await ntNote(ntKind(tab), "not done: " + String((e && e.message) || e).slice(0, 40));
    return false; // the tab was closed or Chrome said no: the normal page stays
  }
}

// Looks at the tab in front of one window (the list comes from windows.getAll / windows.get with populate).
async function ntLook(w, diag) {
  let any = false;
  try {
    if (!w || (w.type && w.type !== "normal")) return false;
    const tabs = w.tabs || [];
    for (const t of tabs) {
      if (!t || !t.active) continue;
      const done = await ntHandle(t, { sole: tabs.length === 1 });
      if (done) any = true;
      if (!done && diag && !t.incognito) await ntNoteSoft("start: " + ntKind(t), tabs.length === 1 ? "left alone" : "left alone (" + tabs.length + " tabs)");
    }
  } catch (e) {
    /* the normal page stays */
  }
  return any;
}

// ---- 6.6.12: the profile has no Facebook tab at all ----
let ntOpenedMem = 0;
function ntIsFbTab(t) {
  return /^https:\/\/([a-z0-9-]+\.)?(facebook\.com|messenger\.com)(\/|$|\?|#)/i.test(String((t && (t.url || t.pendingUrl)) || ""));
}
// "web": an ordinary website (a link from another program, a start page like google.com): never pushed aside. "start": anything else
// (empty, Chrome's own pages, a launcher file, another extension's page).
function ntFrontKind(t) {
  const u = String((t && (t.pendingUrl || t.url)) || "");
  return /^https?:\/\//i.test(u) && !ntIsBlank(u) ? "web" : "start";
}
async function ntRecentlyOpened() {
  if (ntOpenedMem && Date.now() - ntOpenedMem < 90000) return true;
  try {
    const s = await chrome.storage.session.get(["ntOpenedAt"]);
    return !!s.ntOpenedAt && Date.now() - s.ntOpenedAt < 90000;
  } catch (e) {
    return false;
  }
}
async function ntAllTabs() {
  const wins = (await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] })) || [];
  const tabs = [];
  for (const w of wins) for (const t of w.tabs || []) if (t && !t.incognito) tabs.push(t);
  return { wins: wins, tabs: tabs };
}
// targetId: the window that has just opened (null = look at all). allowCreate: a tab may be made (not in the very first look: Chrome
// may still be restoring the old tabs). noWeb: a window that shows an ordinary website is left alone.
// 6.6.26: two start-up timers (the browser-start event and the first-run check of this script) fire at the same moment and used to make TWO start-page tabs: both looked,
// both saw "no Facebook tab", both opened one. The looks now run one after the other, so the second one sees the tab the first one has opened.
let ntEnsureChain = Promise.resolve();
function ntEnsure(targetId, allowCreate, noWeb) {
  const run = () => ntEnsureOne(targetId, allowCreate, noWeb);
  const p = ntEnsureChain.then(run, run);
  ntEnsureChain = p.catch(() => {});
  return p;
}
async function ntEnsureOne(targetId, allowCreate, noWeb) {
  try {
    const cur = await ntAllTabs();
    let sent = false;
    for (const w of cur.wins) {
      if (targetId !== null && targetId !== undefined && w.id !== targetId) continue;
      if (await ntLook(w, true)) sent = true;
    }
    if (sent) return true; // an empty page went to the start page
    const s = await chrome.storage.local.get(["newTabDash", "ntUrl"]);
    if (s.newTabDash === false) return false;
    if (cur.tabs.some(ntIsFbTab)) {
      await ntNoteSoft("start", "Facebook is already open");
      return false;
    }
    if (!allowCreate || !cur.tabs.length) return false;
    if (await ntRecentlyOpened()) return false;
    let w = null;
    if (targetId !== null && targetId !== undefined) w = cur.wins.find((x) => x.id === targetId) || null;
    if (!w) w = cur.wins.find((x) => x.focused && (x.tabs || []).length) || cur.wins.find((x) => (x.tabs || []).length) || null;
    if (!w) return false;
    const front = (w.tabs || []).find((t) => t.active) || (w.tabs || [])[0];
    const kind = ntFrontKind(front);
    if (noWeb && kind === "web") {
      await ntNoteSoft("window: " + ntKind(front), "an ordinary website: left alone");
      return false;
    }
    // once more, right now: Chrome may have brought the old Facebook tabs back in the meantime
    if ((await ntAllTabs()).tabs.some(ntIsFbTab)) return false;
    ntOpenedMem = Date.now();
    try {
      await chrome.storage.session.set({ ntOpenedAt: ntOpenedMem });
    } catch (e) {
      /* the memory copy is enough */
    }
    await chrome.tabs.create({ url: ntAddress(s.ntUrl), active: kind !== "web", windowId: w.id });
    await ntCount();
    await ntNote("start: " + ntKind(front), "no Facebook tab: start page opened" + (kind === "web" ? " behind it" : ""));
    return true;
  } catch (e) {
    await ntNote("start", "not done: " + String((e && e.message) || e).slice(0, 40));
    return false;
  }
}
async function ntSweep(allowCreate) {
  await ntEnsure(null, !!allowCreate, false);
}
async function ntWindow(id, allowCreate) {
  await ntEnsure(id, !!allowCreate, true);
}

// Chrome has just started: its first tab was made before this extension was running, so no event was seen for it.
// Four short looks after the start, the first one within 2 seconds (a window can open a little late).
try {
  chrome.runtime.onStartup.addListener(() => {
    ntNote("profile start", "seen by the extension");
    setTimeout(() => ntSweep(false), 1500); // the first look only sends an empty page on; it makes no tab (old tabs may still be coming back)
    setTimeout(() => ntSweep(true), 4000);
    setTimeout(() => ntSweep(true), 10000);
    setTimeout(() => ntSweep(true), 25000);
  });
} catch (e) {
  /* no start event */
}
// A second way to notice the start of a profile, in case the start event does not come: the first time this script runs in a
// browser session (the session memory is empty then; it is also empty after the extension was reloaded by an update).
async function ntBoot() {
  try {
    const s = await chrome.storage.session.get(["ntBoot"]);
    if (s.ntBoot) return false;
    await chrome.storage.session.set({ ntBoot: Date.now() });
    await ntNote("extension started", "seen by the extension");
    setTimeout(() => ntSweep(false), 1500);
    setTimeout(() => ntSweep(true), 4000);
    setTimeout(() => ntSweep(true), 10000);
    return true;
  } catch (e) {
    return false;
  }
}
ntBoot();
// A new window (Chrome opened again from the shortcut while it was still running in the background, or Ctrl+N).
try {
  chrome.windows.onCreated.addListener((w) => {
    try {
      if (!w || w.id === undefined) return;
      ntNoteSoft("window opened", "seen by the extension");
      setTimeout(() => ntWindow(w.id, false), 1500);
      setTimeout(() => ntWindow(w.id, true), 6000);
    } catch (e) {
      /* never stops the extension */
    }
  });
} catch (e) {
  /* no window events */
}

try {
  chrome.tabs.onCreated.addListener((tab) => {
    try {
      if (!tab || tab.id === undefined) return;
      const now = Date.now();
      ntFresh.set(tab.id, now);
      for (const [id, at] of ntFresh) if (now - at > 60000) ntFresh.delete(id);
      if (ntIsBlank(tab.url) || ntIsBlank(tab.pendingUrl)) ntHandle(tab);
    } catch (e) {
      /* never stops the extension */
    }
  });
  // a tab created with no address at all becomes the new-tab page a moment later
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    try {
      if (!change || change.url === undefined || !ntIsBlank(change.url)) return;
      const at = ntFresh.get(tabId);
      if (at === undefined || Date.now() - at > NT_FRESH_MS) return;
      ntHandle(tab);
    } catch (e) {
      /* never stops the extension */
    }
  });
  chrome.tabs.onRemoved.addListener((tabId) => ntFresh.delete(tabId));
} catch (e) {
  /* no tabs events: the normal page stays */
}
