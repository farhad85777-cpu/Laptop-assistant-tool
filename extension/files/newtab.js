// 6.6.8 (start of Chrome: 6.6.9): a new tab opens the Marketplace dashboard (the Selling page) by itself.
// The extension looks at a tab the moment YOU open it (Ctrl+T, the + button, a new window) and, if it is Chrome's empty
// new-tab page, sends it to the dashboard. Nothing else is touched: not the tabs this extension opens itself (they have an
// address from the start), not tabs that Chrome restores, not a tab where an address was already typed, not incognito,
// not small pop-up windows. Switch: "New tab" on the status page (default on). Imported by background.js (service worker).
const NT_DEFAULT_URL = "https://www.facebook.com/marketplace/you/selling";
const NT_BLANK_RE = /^(chrome:\/\/(newtab|new-tab-page|new-tab-page-third-party)(\/|\?|#|$)|chrome-search:\/\/(local-ntp|most-visited)\/|chrome-untrusted:\/\/new-tab-page)/i;
const NT_FRESH_MS = 4000; // a tab that was created this moment may still be empty and become the new-tab page a moment later
const ntFresh = new Map(); // tabId -> when it was created
const ntBusy = new Set(); // tabs being looked at right now (the two events of one tab must not both act)

function ntIsBlank(url) {
  return NT_BLANK_RE.test(String(url || ""));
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

// tab: what Chrome told us about the new tab. Sends it to the dashboard when it really is the empty new-tab page.
async function ntHandle(tab) {
  if (!tab || tab.id === undefined || ntBusy.has(tab.id)) return false;
  ntBusy.add(tab.id);
  try {
    return await ntHandleOne(tab);
  } finally {
    ntBusy.delete(tab.id);
  }
}
async function ntHandleOne(tab) {
  try {
    if (tab.incognito) return false;
    if (!ntIsBlank(tab.url) && !ntIsBlank(tab.pendingUrl)) return false;
    if (tab.pendingUrl && !ntIsBlank(tab.pendingUrl)) return false; // an address is already on its way
    if (tab.active === false) return false; // restored or opened in the background: not a tab you just opened
    const s = await chrome.storage.local.get(["newTabDash", "ntUrl"]);
    if (s.newTabDash === false) return false;
    let w = null;
    try {
      w = await chrome.windows.get(tab.windowId);
    } catch (e) {
      return false;
    }
    if (w && w.type && w.type !== "normal") return false; // pop-ups and apps keep their own page
    // once more, right now: an address typed and entered in the last moment must not be pushed aside
    const t = await chrome.tabs.get(tab.id);
    if (!t || t.incognito || (!ntIsBlank(t.url) && !ntIsBlank(t.pendingUrl))) return false;
    if (t.pendingUrl && !ntIsBlank(t.pendingUrl)) return false;
    await chrome.tabs.update(tab.id, { url: ntAddress(s.ntUrl) });
    ntFresh.delete(tab.id);
    await ntCount();
    return true;
  } catch (e) {
    return false; // the tab was closed or Chrome said no: the normal new-tab page stays
  }
}

// Chrome has just started: its first tab is the empty new-tab page, made before this extension was running, so no event was
// seen for it. Two short looks after the start (the second one for a window that opens a little late) send such a tab to the
// dashboard. Only the tab in front, only normal windows, and ntHandle checks everything else again.
async function ntSweep() {
  try {
    const wins = await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] });
    for (const w of wins || []) {
      for (const t of w.tabs || []) {
        if (t && t.active && (ntIsBlank(t.url) || ntIsBlank(t.pendingUrl))) await ntHandle(t);
      }
    }
  } catch (e) {
    /* the normal new-tab page stays */
  }
}
try {
  chrome.runtime.onStartup.addListener(() => {
    setTimeout(ntSweep, 3000);
    setTimeout(ntSweep, 15000);
  });
} catch (e) {
  /* no start event */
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
  /* no tabs events: the normal new-tab page stays */
}
