// Share the Ads Library with every Chrome profile on this laptop - no main laptop needed.
// All profiles load the extension from the same folder, so a file saved there is seen by all of them.
const SHARE_INFO = "shared-info.json";
const SHARE_FILE = "shared-ads.json";
const SHARE_WRONG = "Choose the folder this extension is installed from (C:\\Marketplace Monitor\\Extension).";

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
  if (!folderPulling) folderPulling = pullFolderNow(force).finally(() => (folderPulling = null));
  return folderPulling;
}
async function pullFolderNow(force) {
  const info = await shareRead(SHARE_INFO);
  if (!info || !info.at) return { ok: false, none: true, error: "Nothing has been shared on this laptop yet." };
  const s = await chrome.storage.local.get(["libSyncAt", "libAutoSync"]);
  if (s.libAutoSync === false && !force) return { ok: true, off: true };
  if (info.at <= (s.libSyncAt || 0)) return { ok: true, upToDate: true };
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
