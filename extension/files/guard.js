// Careful refresh (6.4.4).
// Pages where somebody is posting or editing an ad are never refreshed by this extension, and nothing is
// reloaded over text that somebody has typed or on a tab that was used a moment ago. The page side answers
// "mmPing" with how long ago it was touched and whether it holds typed text (healpage.js).
const MM_QUIET_MS = 10 * 60 * 1000; // a tab used in the last 10 minutes is left alone (hidden-tab refresh, refresh after an update)
const MM_AD_STALE_MS = 5 * 60 * 1000; // an ad tab that was used or opened in the last 5 minutes holds an update back for a moment (6.5.1: was 2 hours)
const MM_AD_WAIT_MS = 20 * 60 * 1000; // the longest an update waits for ad work to end (6.5.1: was 12 hours - half of the profiles were never updated)

// Address of a page where an ad is made or changed (Create listing, edit an ad). withSelling: also the Selling page.
// Works with or without a closing slash, a ?query or a #part.
function mmIsAdUrl(url, withSelling) {
  let p = "";
  try {
    p = new URL(String(url || "")).pathname;
  } catch (e) {
    p = String(url || "").split(/[?#]/)[0];
  }
  p = p.toLowerCase();
  if (/\/marketplace\/(create|edit)(\/|$)/.test(p)) return true;
  if (/\/marketplace\/item\/[^/]+\/edit(\/|$)/.test(p)) return true;
  return !!withSelling && /\/marketplace\/you(\/|$)/.test(p);
}

// Asks the page how it is used. known=false: the page does not answer (no helper script in it, or still loading).
// idleMs = how long ago somebody really used the page (typed, clicked, scrolled); a page that was only loaded and
// reloaded by this extension is not "used". loadedMs = how long ago the page was loaded.
// idleMs=null: an answer from an older helper script that cannot tell (6.4.3 and before).
async function mmTabUse(tabId) {
  try {
    const r = await waWithin(2500, chrome.tabs.sendMessage(tabId, { type: "mmPing" }), null);
    if (r && r.ok) return { known: true, idleMs: typeof r.idleMs === "number" ? r.idleMs : null, loadedMs: typeof r.loadedMs === "number" ? r.loadedMs : null, draft: !!r.draft };
  } catch (e) {
    /* no answer */
  }
  return { known: false, idleMs: null, loadedMs: null, draft: false };
}

// Looks at the tab right now (not at an old list) and says whether it may be reloaded:
// not the page somebody is looking at, not an ad page, no typed text, not used in the last 10 minutes.
// A page that does not answer (its helper died when the extension was reloaded) cannot be asked about typed text from
// here. Such a page looks after itself (healpage.js refreshes it when it is quiet and holds no typed text), so it is
// reloaded from outside only when deadToo is set (heal.js: a page that stayed dead for 10 minutes).
async function mmTabSafeToReload(tabId, withSelling, deadToo) {
  let t;
  try {
    t = await chrome.tabs.get(tabId);
  } catch (e) {
    return false; // closed
  }
  if (!t || mmIsAdUrl(t.url, withSelling)) return false;
  try {
    const w = await chrome.windows.get(t.windowId);
    if (t.active && w.focused && w.state !== "minimized") return false;
  } catch (e) {
    /* window gone: nothing to protect */
  }
  const u = await mmTabUse(tabId);
  if (!u.known) return !!deadToo;
  if (u.draft) return false;
  if (u.idleMs !== null && u.idleMs < MM_QUIET_MS) return false;
  return true;
}

// true when somebody is working on an ad in this profile RIGHT NOW: an ad page that was touched or opened in the last
// 5 minutes, is still loading, or is from an older helper that cannot tell. Typed text that has been left alone for
// a while does not count (6.5.1): reloading the extension does not touch the page or its text, and the page is never
// refreshed over typed text (healpage.js). An ad page that does not answer at all (its helper died in an earlier
// reload) cannot be harmed by a reload any more and does not count.
async function mmAdWorkGoingOn() {
  const tabs = await chrome.tabs.query({ url: FB_URLS });
  for (const t of tabs) {
    if (!mmIsAdUrl(t.url, false)) continue;
    const u = await mmTabUse(t.id);
    if (!u.known) {
      if (t.status !== "complete") return true;
      continue;
    }
    if (u.idleMs === null) return true;
    if (Math.min(u.idleMs, u.loadedMs === null ? u.idleMs : u.loadedMs) < MM_AD_STALE_MS) return true; // used, or just opened, in the last 5 minutes
  }
  return false;
}
