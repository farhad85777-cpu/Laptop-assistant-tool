// Auto-update, extension side (6.4.0; careful with ad work and typed text since 6.4.4; short waits since 6.5.1).
// The Laptop Assistant (a Windows program) downloads the signed files into this folder. This part only
//  - notices that the version on the disk changed,
//  - reloads the extension at a quiet moment: it waits at most 20 minutes for ad work and 15 minutes for a reply that is going out, then reloads
//    anyway (6.5.1; before, it waited up to 12 hours and about half of the profiles never got the update). A reload does not touch the open pages or typed text,
//  - tells the Assistant which profiles still wait and why (hello "wait"),
//  - refreshes the Facebook tabs afterwards (their old scripts stop working after a reload) through the one refresh queue (rq.js, 6.5.0), but never an ad page,
//    never a tab that holds typed text or was used a moment ago. A tab that was open during the reload cannot be asked any more:
//    it refreshes itself when it is quiet and holds no typed text (healpage.js), heal.js steps in after 10 minutes,
//  - 6.6.25: when the owner presses "Check now" in the Laptop Assistant (1.8.0+), a profile that is still on the old version reloads at once (once per click), busy or not,
//  - tells the Assistant on this laptop "I started fine" (127.0.0.1:3791), so it can roll back a broken update.
const UPD_HELPER = "http://127.0.0.1:3791";
const UPD_MIN_SEEN_MS = 60 * 1000; // the new version must be on the disk for a minute (files are still being copied before that)
const UPD_MAX_WAIT_MS = 15 * 60 * 1000; // a profile that is busy with a reply waits at most 15 minutes, then reloads anyway (6.5.1: was 4 hours)
// (a profile where somebody works on an ad waits at most MM_AD_WAIT_MS = 20 minutes, see guard.js)
const UPD_SLOT_FRESH_MS = 10 * 60 * 1000; // ad tabs opened by "Open all in tabs" in the last 10 minutes may still be filled in (6.5.1: was 2 hours)
const UPD_FORCE_SEEN_MS = 15 * 1000; // after "Check now" (6.6.25) the new version must be on the disk for 15 seconds (the manifest is written last, so the files are complete)
const UPD_FORCE_WINDOW_MS = 30 * 60 * 1000; // a "Check now" click counts for 30 minutes
let updBusy = false;

async function updHelper(method, path, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 2000);
  try {
    const r = await fetch(UPD_HELPER + path, {
      method: method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
      cache: "no-store"
    });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null; // the Assistant is not running: nothing else changes
  } finally {
    clearTimeout(timer);
  }
}

// The manifest.json that is on the disk right now (not the one this running copy started with).
async function updDiskVersion() {
  try {
    const r = await fetch(chrome.runtime.getURL("manifest.json") + "?t=" + Date.now(), { cache: "no-store" });
    const m = await r.json();
    return String(m.version || "");
  } catch (e) {
    return "";
  }
}

// Quiet = nothing is half done in this profile. "" = quiet, "ad" = somebody is working on an ad,
// "busy" = a reply is going out (or something could not be looked at).
async function updIdle() {
  let why = "";
  try {
    if (typeof waBusy !== "undefined" && waBusy.size) why = "busy"; // a WhatsApp reply is being typed or read
    const s = await chrome.storage.local.get(["waOutbox"]);
    if ((s.waOutbox || []).length) why = "busy"; // a reply is waiting to go out
    const slots = await tabSlots();
    if (Object.keys(slots).some((k) => Date.now() - ((slots[k] && slots[k].at) || 0) < UPD_SLOT_FRESH_MS)) why = "ad"; // ad tabs opened by "Open all in tabs" in the last 10 minutes may still be filled in
    if (await mmAdWorkGoingOn()) why = "ad"; // an ad page used or opened in the last 5 minutes
  } catch (e) {
    return "busy";
  }
  return why;
}

// 6.6.6: three numbers for the Settings line of the Assistant: Facebook tabs that are not ad pages, refreshes today, how many of them caught a missed message.
async function updCounters() {
  const o = {};
  try {
    const tabs = await chrome.tabs.query({ url: FB_URLS });
    o.fbTabs = tabs.filter((t) => !mmIsAdUrl(t.url, true)).length;
  } catch (e) {
    /* not reported */
  }
  try {
    const s = await chrome.storage.local.get(["mmRefStats"]);
    const st = s.mmRefStats && s.mmRefStats.d === new Date().toISOString().slice(0, 10) ? s.mmRefStats : {};
    o.rfToday = (st.sleep || 0) + (st.asleep || 0);
    o.caught = st.caught || 0;
  } catch (e) {
    /* not reported */
  }
  return o;
}

async function updHello(kind, extra) {
  const id = await identity();
  const st = await libLoad();
  const s = await chrome.storage.local.get(["mmUpdSeen", "mmUpdWait"]);
  const pend = s.mmUpdSeen && s.mmUpdSeen.v !== VERSION;
  const body = Object.assign(
    { kind: kind, v: VERSION, installId: id.installId, laptop: id.laptop, profile: id.profile, idNo: st.settings.idNo || 0, pending: pend ? s.mmUpdSeen.v : "", wait: pend ? s.mmUpdWait || "" : "", at: Date.now() },
    extra || {}
  );
  Object.assign(body, await updCounters());
  await chrome.storage.local.set({ mmHelloAt: Date.now() });
  return updHelper("POST", "/ext/hello", body);
}

// 6.6.25: has the owner pressed "Check now" in the Laptop Assistant in the last 30 minutes, and has this profile not served that click yet?
// Returns the time of the click (the number is remembered after the reload is started) or 0. An Assistant older than 1.8.0 sends no "force": 0.
async function updForce() {
  try {
    const h = await updHelper("GET", "/ext/update-status");
    const t = h && h.ok && typeof h.force === "number" ? h.force : 0;
    if (!t || t > Date.now() + 60 * 1000 || Date.now() - t > UPD_FORCE_WINDOW_MS) return 0;
    const s = await chrome.storage.local.get(["mmUpdForce"]);
    return (s.mmUpdForce || 0) >= t ? 0 : t;
  } catch (e) {
    return 0;
  }
}

// Called once a minute.
async function updTick() {
  if (updBusy) return;
  updBusy = true;
  try {
    await updRefreshStep();
    const s = await chrome.storage.local.get(["mmUpdSeen", "mmUpdTried", "mmHelloAt"]);
    if (Date.now() - (s.mmHelloAt || 0) > 5 * 60 * 1000) updHello("beat").catch(() => {});
    const disk = await updDiskVersion();
    if (!disk || disk === VERSION) {
      if (s.mmUpdSeen) await chrome.storage.local.remove("mmUpdSeen");
      return;
    }
    // a different version is on the disk
    let seen = s.mmUpdSeen;
    if (!seen || seen.v !== disk) {
      seen = { v: disk, at: Date.now() };
      await chrome.storage.local.set({ mmUpdSeen: seen });
    }
    // (loop guard further down: this very version was already tried less than 6 hours ago and the old one is still running)
    // 6.6.25: the owner pressed "Check now" in the Laptop Assistant (1.8.0 or newer): a profile that is still on the old version reloads at once,
    // without waiting for ad work or a reply, and without the 6 hour loop guard - but only ONCE for each click (mmUpdForce remembers which click it has served).
    const force = await updForce();
    if (!force) {
      const tr = s.mmUpdTried;
      if (tr && tr.v === disk && tr.from === VERSION && Date.now() - tr.at < 6 * 3600 * 1000) return;
    }
    const waited = Date.now() - seen.at;
    if (waited < (force ? UPD_FORCE_SEEN_MS : UPD_MIN_SEEN_MS)) return;
    const why = force ? "" : await updIdle();
    if (why && waited < (why === "ad" ? MM_AD_WAIT_MS : UPD_MAX_WAIT_MS)) {
      await chrome.storage.local.set({ mmUpdWait: why }); // the pop-up says what it is waiting for
      return; // try again next minute
    }
    await chrome.storage.local.remove("mmUpdWait");
    if (force) await chrome.storage.local.set({ mmUpdForce: force });
    await chrome.storage.local.set({ mmUpdTried: { v: disk, from: VERSION, at: Date.now() }, mmUpdated: { from: VERSION, to: disk, at: Date.now(), refresh: true } });
    await updHello("reloading", { target: disk }).catch(() => {});
    chrome.runtime.reload();
  } finally {
    updBusy = false;
  }
}

// After a reload: the Facebook tabs that were open get refreshed a few at a time (their old scripts are dead).
async function updStart() {
  const s = await chrome.storage.local.get(["mmUpdated"]);
  const u = s.mmUpdated;
  if (u && u.to === VERSION && u.refresh) {
    const tabs = await chrome.tabs.query({ url: FB_URLS });
    const ids = [];
    for (const t of tabs) {
      if (mmIsAdUrl(t.url, false)) continue; // never an ad that is being made or changed
      let front = false;
      try {
        front = t.active && (await chrome.windows.get(t.windowId)).focused; // the tab somebody is looking at is left alone
      } catch (e) {}
      if (!front) ids.push(t.id);
    }
    await chrome.storage.local.set({ mmUpdated: Object.assign({}, u, { refresh: false, doneAt: Date.now() }), mmUpdQueue: ids });
  }
  updHello("start").catch(() => {});
}
async function updRefreshStep() {
  const s = await chrome.storage.local.get(["mmUpdQueue"]);
  const q = s.mmUpdQueue || [];
  if (!q.length) return;
  await chrome.storage.local.set({ mmUpdQueue: [] });
  // The tabs go into the one refresh queue (rq.js): one tab at a time, the Assistant gives the turns between the Chrome profiles,
  // and every tab is looked at again right before it is reloaded (an ad page, typed text or a tab used a moment ago is left alone).
  // Each laptop starts after its own share (laptop 01 = at once, 02 = 4 s later ... 25 = 96 s later), as all laptops update in the same minutes.
  const delay = ((await rqFirstOffsetMs()) / 11000) * 4000;
  for (const id of q) await rqEnqueue(id, "update", { delayMs: Math.round(delay) });
}

// For the pop-up.
async function updInfo() {
  const s = await chrome.storage.local.get(["mmUpdSeen", "mmUpdated", "mmUpdWait"]);
  const helper = await updHelper("GET", "/ext/update-status");
  return {
    version: VERSION,
    pending: s.mmUpdSeen && s.mmUpdSeen.v !== VERSION ? s.mmUpdSeen.v : "",
    waiting: s.mmUpdSeen && s.mmUpdSeen.v !== VERSION ? s.mmUpdWait || "" : "",
    updated: s.mmUpdated && s.mmUpdated.to === VERSION ? { from: s.mmUpdated.from, to: s.mmUpdated.to, at: s.mmUpdated.at } : null,
    helper: helper && helper.ok ? helper : null
  };
}
