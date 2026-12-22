// Self-repair, background side (6.4.0; 6.4.5: waits 10 minutes before it steps in).
// Every 2 minutes: look at the Facebook pages. A page whose helper scripts do not answer (the extension was reloaded,
// the page was open before the extension started, or the page shows a "no internet" / "Aw, Snap" error) normally
// refreshes itself (healpage.js: only when quiet and with no typed text). Only a page that has stayed dead for
// 10 minutes in a row is refreshed from here, because from here typed text cannot be seen.
// Never a page where an ad is being posted or edited, never the page somebody is looking at, never while a WhatsApp reply goes out,
// at most once in 10 minutes for the same page. The page is looked at once more right before it is reloaded.
const HEAL_URLS = ["https://www.facebook.com/*", "https://web.facebook.com/*", "https://www.messenger.com/*"];
const HEAL_EVERY_MS = 2 * 60 * 1000;
const HEAL_RETRY_MS = 10 * 60 * 1000;
const HEAL_DEAD_MS = 10 * 60 * 1000; // a dead page is left to heal itself for this long
let healBusy = false;
let healLast = 0;

async function healTick() {
  if (healBusy || Date.now() - healLast < HEAL_EVERY_MS - 5000) return;
  // 6.6.0: with smart refresh on, the once-a-minute look in background.js (smartLook) finds sleeping and dead pages sooner
  // (3 minutes) and wakes each one with a longer and longer pause: one way of doing it, not two
  if ((await rqSettings()).smart) return;
  healBusy = true;
  healLast = Date.now();
  try {
    if (typeof waBusy !== "undefined" && waBusy.size) return;
    const s = await chrome.storage.local.get(["waOutbox", "mmUpdQueue", "mmHeal"]);
    if ((s.waOutbox || []).length) return;
    if ((s.mmUpdQueue || []).length || (await rqEnsure()).some((j) => j.src === "update")) return; // an update refresh is going on already
    const rec = s.mmHeal || { tabs: {}, total: 0, last: 0 };
    const tabs = await chrome.tabs.query({ url: HEAL_URLS });
    const now = Date.now();
    const ids = {};
    const fix = [];
    for (const t of tabs) {
      ids[t.id] = 1;
      if (t.discarded || t.status !== "complete") continue; // a sleeping page loads fresh when it is opened
      if (mmIsAdUrl(t.url, false)) continue; // an ad is being made or changed there
      let ok = false;
      try {
        const r = await waWithin(8000, chrome.tabs.sendMessage(t.id, { type: "mmPing" }), null);
        ok = !!(r && r.ok);
      } catch (e) {
        ok = false;
      }
      const r0 = rec.tabs[t.id] || { fails: 0, fixedAt: 0, deadSince: 0 };
      if (ok) {
        rec.tabs[t.id] = { fails: 0, fixedAt: r0.fixedAt, deadSince: 0 };
        continue;
      }
      r0.fails += 1; // seen dead twice in a row = really dead (a page that is still starting answers next time)
      if (!r0.deadSince) r0.deadSince = now;
      rec.tabs[t.id] = r0;
      if (r0.fails < 2 || now - r0.deadSince < HEAL_DEAD_MS || now - r0.fixedAt < HEAL_RETRY_MS) continue;
      let front = false;
      try {
        front = t.active && (await chrome.windows.get(t.windowId)).focused; // the page somebody is looking at is left alone
      } catch (e) {}
      if (!front) fix.push(t.id);
    }
    for (const id of Object.keys(rec.tabs)) if (!ids[id]) delete rec.tabs[id];
    const todo = fix.slice(0, 3);
    for (const id of todo) rec.tabs[id] = { fails: 0, fixedAt: now, deadSince: 0 };
    if (todo.length) {
      rec.total = (rec.total || 0) + todo.length;
      rec.last = now;
    }
    await chrome.storage.local.set({ mmHeal: rec });
    // the refresh itself is done by the one refresh queue (rq.js): one page at a time, with the Assistant's turns, and the page is looked at
    // again right before (an ad page, the page somebody is looking at and typed text are left alone)
    for (const id of todo) await rqEnqueue(id, "heal", { dead: true });
  } finally {
    healBusy = false;
  }
}
