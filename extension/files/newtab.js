// 6.6.8 - 6.6.11: a new tab opens the Marketplace dashboard by itself.
// The extension looks at a tab the moment YOU open it (Ctrl+T, the + button, a new window) and, if it is Chrome's empty
// new-tab page, sends it to the dashboard. At the start of Chrome, and when a new window opens, the same is done for a window
// whose ONLY tab is empty (the new-tab page, or a plain about:blank page when Chrome is set to start with one).
// Nothing else is touched: not the tabs this extension opens itself (they have an address from the start), not tabs that
// Chrome restores, not a tab where an address was already typed, not incognito, not small pop-up windows.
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
    await chrome.storage.local.set({ ntLast: { at: Date.now(), what: String(what || "").slice(0, 40), result: String(result || "").slice(0, 60) } });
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
// a note about a page that was left alone: only when nothing more important was noted in the last minute
async function ntNoteSoft(what, result) {
  try {
    const s = await chrome.storage.local.get(["ntLast"]);
    if (s.ntLast && Date.now() - s.ntLast.at < 60000) return;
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
// Sends it to the dashboard when it really is an empty page.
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
    await ntNote(ntKind(tab), "sent to the dashboard");
    return true;
  } catch (e) {
    await ntNote(ntKind(tab), "not done: " + String((e && e.message) || e).slice(0, 40));
    return false; // the tab was closed or Chrome said no: the normal page stays
  }
}

// Looks at the tab in front of one window (the list comes from windows.getAll / windows.get with populate).
async function ntLook(w, diag) {
  try {
    if (!w || (w.type && w.type !== "normal")) return;
    const tabs = w.tabs || [];
    for (const t of tabs) {
      if (!t || !t.active) continue;
      const done = await ntHandle(t, { sole: tabs.length === 1 });
      if (!done && diag && !t.incognito) await ntNoteSoft("start: " + ntKind(t), tabs.length === 1 ? "left alone" : "left alone (" + tabs.length + " tabs)");
    }
  } catch (e) {
    /* the normal page stays */
  }
}
async function ntSweep() {
  try {
    const wins = await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] });
    for (const w of wins || []) await ntLook(w, true);
  } catch (e) {
    /* the normal page stays */
  }
}
async function ntWindow(id) {
  try {
    await ntLook(await chrome.windows.get(id, { populate: true }));
  } catch (e) {
    /* window already closed */
  }
}

// Chrome has just started: its first tab was made before this extension was running, so no event was seen for it.
// Four short looks after the start, the first one within 2 seconds (a window can open a little late).
try {
  chrome.runtime.onStartup.addListener(() => {
    setTimeout(ntSweep, 1500);
    setTimeout(ntSweep, 4000);
    setTimeout(ntSweep, 10000);
    setTimeout(ntSweep, 25000);
  });
} catch (e) {
  /* no start event */
}
// A new window (Chrome opened again from the shortcut while it was still running in the background, or Ctrl+N).
try {
  chrome.windows.onCreated.addListener((w) => {
    try {
      if (!w || w.id === undefined) return;
      setTimeout(() => ntWindow(w.id), 1500);
      setTimeout(() => ntWindow(w.id), 6000);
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
