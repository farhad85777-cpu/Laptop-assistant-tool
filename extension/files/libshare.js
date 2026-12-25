// Share the Ads Library with every Chrome profile on this laptop - no main laptop needed.
// 6.9.13: one click. The Laptop Assistant (1.8.3+, 127.0.0.1 of this laptop, no internet) takes the ads and hands them to the other profiles.
// Without it the older way is used: all profiles load the extension from the same folder, so a file saved there is seen by all of them.
const SHARE_INFO = "shared-info.json";
const SHARE_FILE = "shared-ads.json";
const SHARE_WRONG = "Not shared: that is not the folder this extension is installed from. Start the Laptop Assistant and press the button again - then no folder is needed.";
const SHARE_URL = "http://127.0.0.1:3791/ext/share";
const SHARE_MAX = 60 * 1024 * 1024;

// a question to the Assistant. { code: 0 } = not there
async function shareAsk(q, body, ms, url) {
  try {
    const r = await fetch((url || SHARE_URL) + q, { method: "POST", headers: { "Content-Type": "application/json" }, body: body || "", cache: "no-store", signal: AbortSignal.timeout(ms || 4000) });
    return { code: r.status, data: r.ok ? await r.json() : null };
  } catch (e) {
    return { code: 0, data: null };
  }
}
// "busy" = other profiles are taking the ads at this moment: asked again a few seconds later
async function shareAskAgain(q, body, ms) {
  let r = null;
  for (let i = 0; i < 6; i++) {
    r = await shareAsk(q, body, ms);
    if (r.code !== 503) return r;
    await new Promise((res) => setTimeout(res, 1500 + Math.random() * 3000));
  }
  return r;
}
async function shareInfo() {
  const r = await shareAsk("?a=info");
  return r.data && r.data.ok ? r.data : null;
}
// The ads of this profile are not exchanged under somebody's hands: an ad is being posted, or an ad list is open for editing. They come a minute later.
async function shareHold() {
  try {
    if (typeof mmAdWorkGoingOn === "function" && (await mmAdWorkGoingOn())) return true;
  } catch (e) {
    /* tabs not readable */
  }
  try {
    return (await chrome.runtime.sendMessage({ type: "libBusy" })) === true;
  } catch (e) {
    return false; // no Library page is open
  }
}
async function pullAssistant(force) {
  const info = await shareInfo();
  if (!info) return { ok: false, none: true, gone: true, error: "The Laptop Assistant does not answer." };
  if (!info.rev) return { ok: false, none: true, error: "Nothing has been shared on this laptop yet." };
  const s = await chrome.storage.local.get(["libShareRev", "libAutoSync", "installId", "libSyncAt"]);
  if (s.libAutoSync === false && !force) return { ok: true, off: true };
  if (info.rev === s.libShareRev) return { ok: true, upToDate: true };
  if (info.id && info.id === s.installId) {
    await chrome.storage.local.set({ libShareRev: info.rev }); // its own ads
    return { ok: true, upToDate: true };
  }
  if (!force && (await shareHold())) return { ok: true, later: true };
  const got = await shareAskAgain("?a=get&rev=" + info.rev, "", 120000);
  const file = got.data;
  if (!file) return { ok: false, error: "The ads could not be taken from the Laptop Assistant. It is tried again in a minute." };
  const r = await libAction({ op: "import", file: file });
  if (!r.ok) return r;
  const by = String(file.sharedBy || "").slice(0, 60);
  await chrome.storage.local.set({ libShareRev: info.rev, libSyncAt: Math.max(s.libSyncAt || 0, Number(file.sharedAt) || 0), libSyncFrom: by, libSyncInfo: { at: Date.now(), by: by, ads: r.batches, which: "laptop" } });
  return { ok: true, imported: true, ads: r.batches, by: by };
}
// The button: one click. Returns { ok, at, ads } or { ok: false, error }
async function shareToAll() {
  const ex = await libAction({ op: "export" });
  if (!ex.file.batches.length && !ex.file.ads.length) return { ok: false, error: "There are no ads in this profile to share." }; // an empty list would only delete the ads of the others
  if (!(await shareInfo())) {
    const f = await shareToFolder();
    return f.ok ? f : Object.assign({}, f, { error: f.error + (f.error === SHARE_WRONG ? "" : " Start the Laptop Assistant and press the button again - then no folder is needed.") });
  }
  const who = await chrome.storage.local.get(["profileName", "detectedName", "installId", "libSyncAt"]);
  const at = Date.now();
  const body = JSON.stringify(Object.assign(ex.file, { sharedAt: at, sharedBy: who.profileName || who.detectedName || "" }));
  const bytes = new Blob([body]);
  if (bytes.size > SHARE_MAX) return { ok: false, error: "Not shared: too many photos at once (" + Math.round(bytes.size / 1048576) + " MB). Delete old ad lists first." };
  const r = await shareAskAgain("?a=put&i=" + encodeURIComponent(who.installId || "") + "&ads=" + ex.file.batches.length, bytes, 120000);
  if (!r.data || !r.data.ok) return { ok: false, error: "Not shared: the Laptop Assistant could not take the ads. Please press the button again." };
  await chrome.storage.local.set({ libShareRev: r.data.rev, libSyncAt: Math.max(who.libSyncAt || 0, at) }); // this profile already has them
  return { ok: true, at: at, ads: ex.file.batches.length };
}

async function shareRead(name) {
  try {
    const r = await fetch(chrome.runtime.getURL(name) + "?t=" + Date.now(), { cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch (e) {
    return null; // nothing shared yet
  }
}

// ----- taking what another profile shared (once a minute, and when asked) -----
let folderPulling = null;
function pullFolder(force) {
  if (!folderPulling) folderPulling = pullBoth(force).finally(() => (folderPulling = null));
  return folderPulling;
}
// ---------- 6.9.14: the settings of the Ads Library for all profiles of this laptop (Laptop Assistant 1.8.4+) ----------
// Only the settings and the default description: ads, ID number, places and posted list of the other profiles stay as they are.
const SETS_URL = "http://127.0.0.1:3791/ext/shareset";
const SETS_KEYS = ["idTotal", "perDay", "breakMin", "dupDays"];
async function settingsToAll() {
  const st = await libLoad();
  const who = await chrome.storage.local.get(["profileName", "detectedName", "installId"]);
  const settings = {};
  SETS_KEYS.forEach((k) => (settings[k] = st.settings[k]));
  const at = Date.now();
  const body = JSON.stringify({ format: "marketplace-monitor-settings", settings: settings, template: st.template, sharedAt: at, sharedBy: who.profileName || who.detectedName || "" });
  const r = await shareAsk("?a=put&i=" + encodeURIComponent(who.installId || "") + "&ads=0", body, 8000, SETS_URL);
  if (!r.data || !r.data.ok) return { ok: false, error: r.code === 404 ? "Saved here only: the Laptop Assistant of this laptop needs its update (1.8.4) first." : "Saved here only: the Laptop Assistant does not answer. Start it and press the button again." };
  await chrome.storage.local.set({ libSetRev: r.data.rev, libSetAt: at });
  return { ok: true };
}
async function pullSettings() {
  const info = (await shareAsk("?a=info", "", 4000, SETS_URL)).data;
  if (!info || !info.ok || !info.rev) return false;
  const s = await chrome.storage.local.get(["libSetRev", "installId"]);
  if (info.rev === s.libSetRev) return false;
  const f = (await shareAsk("?a=get&rev=" + info.rev, "", 8000, SETS_URL)).data;
  if (!f || f.format !== "marketplace-monitor-settings" || !f.settings) return false;
  const settings = {};
  SETS_KEYS.forEach((k) => f.settings[k] !== undefined && (settings[k] = f.settings[k]));
  const r = await libAction({ op: "saveSettings", settings: settings, template: typeof f.template === "string" ? f.template : undefined });
  if (!r.ok) return false;
  await chrome.storage.local.set({ libSetRev: info.rev, libSetAt: Number(f.sharedAt) || 0, libSetInfo: { at: Date.now(), by: String(f.sharedBy || "").slice(0, 60) } });
  return true;
}
async function pullBoth(force) {
  const a = await pullAssistant(force);
  if (a.imported) {
    // ads that were shared BEFORE the settings were saved for all bring older settings with them: the newer settings are put back
    const s = await chrome.storage.local.get(["libSetAt", "libSyncAt"]);
    if (s.libSetAt && s.libSetAt > (s.libSyncAt || 0)) await chrome.storage.local.remove("libSetRev");
  }
  await pullSettings().catch(() => false);
  if (a.imported || a.later || (!a.ok && !a.none)) return a;
  const f = await pullFolderNow(force); // something saved in the folder after that
  if (f.imported || (!f.ok && !f.none)) return f;
  return a.none ? f : a;
}
async function pullFolderNow(force) {
  const info = await shareRead(SHARE_INFO);
  if (!info || !info.at) return { ok: false, none: true, error: "Nothing has been shared on this laptop yet." };
  const s = await chrome.storage.local.get(["libSyncAt", "libAutoSync"]);
  if (s.libAutoSync === false && !force) return { ok: true, off: true };
  if (info.at <= (s.libSyncAt || 0)) return { ok: true, upToDate: true };
  if (!force && (await shareHold())) return { ok: true, later: true };
  const file = await shareRead(SHARE_FILE);
  if (!file || file.sharedAt !== info.at) return { ok: false, error: "The shared file is not complete yet." };
  const r = await libAction({ op: "import", file: file });
  if (!r.ok) return r;
  await chrome.storage.local.set({ libSyncAt: info.at, libSyncFrom: info.by || "", libSyncInfo: { at: info.at, by: info.by || "", ads: r.batches, which: "laptop" } });
  return { ok: true, imported: true, ads: r.batches, by: info.by || "" };
}

// ----- sharing (Library page only: needs the person's click) -----
function shareDb(mode, run) {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open("mmShare", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("h");
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        try {
          const tx = open.result.transaction("h", mode);
          const req = run(tx.objectStore("h"));
          tx.oncomplete = () => resolve(req.result || null);
          tx.onabort = tx.onerror = () => resolve(null);
        } catch (e) {
          resolve(null);
        }
      };
    } catch (e) {
      resolve(null);
    }
  });
}
const forgetFolder = () => shareDb("readwrite", (s) => s.delete("dir"));
async function shareWrite(dir, name, data) {
  const h = await dir.getFileHandle(name, { create: true });
  const w = await h.createWritable();
  await w.write(data);
  await w.close();
}
async function isOurFolder(dir) {
  try {
    const f = await (await dir.getFileHandle("manifest.json")).getFile();
    return JSON.parse(await f.text()).name === chrome.runtime.getManifest().name;
  } catch (e) {
    return false;
  }
}
async function shareToFolder() {
  if (!window.showDirectoryPicker) return { ok: false, error: "Not shared: please update Chrome." };
  try {
    // the folder is asked for once, then remembered
    let dir = await shareDb("readonly", (s) => s.get("dir"));
    if (dir && (await dir.requestPermission({ mode: "readwrite" })) !== "granted") return { ok: false, error: "Not shared: saving was not allowed." };
    if (!dir) dir = await window.showDirectoryPicker({ mode: "readwrite", id: "mm-extension" });
    if (!(await isOurFolder(dir))) {
      await forgetFolder();
      return { ok: false, error: SHARE_WRONG };
    }
    const ex = await libAction({ op: "export" });
    const who = await chrome.storage.local.get(["profileName", "detectedName"]);
    const at = Date.now();
    await shareWrite(dir, SHARE_FILE, JSON.stringify(Object.assign(ex.file, { sharedAt: at })));
    await shareWrite(dir, SHARE_INFO, JSON.stringify({ at: at, by: who.profileName || who.detectedName || "", ads: ex.file.batches.length }));
    // is it really the folder Chrome runs this extension from?
    const seen = await shareRead(SHARE_INFO);
    if (!seen || seen.at !== at) {
      await forgetFolder();
      return { ok: false, error: SHARE_WRONG };
    }
    await shareDb("readwrite", (s) => s.put(dir, "dir"));
    await chrome.storage.local.set({ libSyncAt: at }); // this profile already has it
    return { ok: true, at: at, ads: ex.file.batches.length };
  } catch (e) {
    if (e && e.name === "AbortError") return { ok: false, error: "Not shared: no folder was chosen." };
    await forgetFolder();
    return { ok: false, error: "Not shared: " + ((e && e.message) || e) };
  }
}
