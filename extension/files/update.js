// Auto-update, extension side (6.4.0; careful with ad work and typed text since 6.4.4).
// The Laptop Assistant (a Windows program) downloads the signed files into this folder. This part only
//  - notices that the version on the disk changed,
//  - reloads the extension at a quiet moment (never while an ad is being made or a reply is going out),
//  - refreshes the Facebook tabs afterwards (their old scripts stop working after a reload) through the one refresh queue (rq.js, 6.5.0), but never an ad page,
//    never a tab that holds typed text or was used a moment ago. A tab that was open during the reload cannot be asked any more:
//    it refreshes itself when it is quiet and holds no typed text (healpage.js), heal.js steps in after 10 minutes,
//  - tells the Assistant on this laptop "I started fine" (127.0.0.1:3791), so it can roll back a broken update.
const UPD_HELPER = "http://127.0.0.1:3791";
const UPD_MIN_SEEN_MS = 60 * 1000; // the new version must be on the disk for a minute (files are still being copied before that)
const UPD_MAX_WAIT_MS = 4 * 3600 * 1000; // a profile that is busy with a reply waits at most 4 hours, then reloads anyway
// (a profile where somebody works on an ad waits longer: MM_AD_WAIT_MS in guard.js)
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
    if (Object.keys(slots).some((k) => Date.now() - ((slots[k] && slots[k].at) || 0) < MM_AD_STALE_MS)) why = "ad"; // ad tabs opened by "Open all in tabs" in the last 2 hours are still open
    if (await mmAdWorkGoingOn()) why = "ad"; // an ad page with typed text or used in the last 2 hours
  } catch (e) {
    return "busy";
  }
  return why;
}

async function updHello(kind, extra) {
  const id = await identity();
  const st = await libLoad();
  const s = await chrome.storage.local.get(["mmUpdSeen"]);
  const body = Object.assign(
    { kind: kind, v: VERSION, installId: id.installId, laptop: id.laptop, profile: id.profile, idNo: st.settings.idNo || 0, pending: s.mmUpdSeen && s.mmUpdSeen.v !== VERSION ? s.mmUpdSeen.v : "", at: Date.now() },
    extra || {}
  );
  await chrome.storage.local.set({ mmHelloAt: Date.now() });
  return updHelper("POST", "/ext/hello", body);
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
    // loop guard: this very version was already tried less than 6 hours ago and the old one is still running
    const tr = s.mmUpdTried;
    if (tr && tr.v === disk && tr.from === VERSION && Date.now() - tr.at < 6 * 3600 * 1000) return;
    const waited = Date.now() - seen.at;
    if (waited < UPD_MIN_SEEN_MS) return;
    const why = await updIdle();
    if (why && waited < (why === "ad" ? MM_AD_WAIT_MS : UPD_MAX_WAIT_MS)) {
      await chrome.storage.local.set({ mmUpdWait: why }); // the pop-up says what it is waiting for
      return; // try again next minute
    }
    await chrome.storage.local.remove("mmUpdWait");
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
