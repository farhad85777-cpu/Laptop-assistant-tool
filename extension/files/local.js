// Listing Helper data, kept inside this Chrome profile (no server needed for ads).
// Ads, batches, locations and the posting log live in chrome.storage.local; photos are stored one per key.
// Shared with the background service worker (importScripts) and the Library page (<script>).

const LIB_KEY = "mmLib";
const PHOTO_PREFIX = "mmPh:";
const OLD_DEFAULT_TEMPLATE =
  "Brand new generator, boxed, with warranty.\nPrice: \u00a3{price}\nLocation: {location}\nDoor drop-off available. Message me for more details.";
// Hamid's own description, used in every ad unless changed in Settings.
const DEFAULT_TEMPLATE = "⚡ BRAND NEW GENERATORS ⚡\nPowerful • Reliable • Fuel-Efficient\n\n━━━━━━━━━━━━━━\n🔋 SIZES AVAILABLE\n\n🔹 2.5 kVA – Petrol\n🔹 3.5 kVA – Petrol\n🔹 5 kVA – Petrol\n🔹 8.5 kVA – Petrol\n🔹 26 kVA – Heavy-Duty Diesel\n\n━━━━━━━━━━━━━━\n⚙️ FEATURES\n\n✅ Powerful 4-Stroke Engine\n✅ Electric / Push Start\n✅ Copper Winding Alternator\n✅ Low Fuel Use • Long Runtime\n✅ Stable Voltage • Low Noise\n✅ Wheels & Handle\n✅ Quality Tested\n\n🏠 Perfect for Homes, Offices, Shops & Sites\n\n━━━━━━━━━━━━━━\n⭐ OUR PROMISE ⭐\n\n🛡️ 12-MONTH GUARANTEE\n🔍 INSPECT BEFORE YOU PAY\n💵 CASH ON DELIVERY\n🚚 FAST DELIVERY • 📍 COLLECTION\n🔧 After-Sales Support\n\n━━━━━━━━━━━━━━\n💦 Pressure Washers also available\n\n📞 CALL or 💬 WHATSAPP\n👉 +44 7828 779676\nMessage us for price & stock!";

function libClean(s, n) {
  return String(s === undefined || s === null ? "" : s)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n || 200);
}
function libText(s, n) {
  return String(s || "")
    .replace(/\r/g, "")
    .slice(0, n || 3000);
}
function libInt(v, lo, hi, def) {
  const n = Math.round(Number(v));
  return isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def;
}
function isPhotoId(p) {
  return /^[a-f0-9]{16}\.(jpg|png|webp)$/.test(String(p || ""));
}
function newPhotoId(ext) {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("") + "." + (ext || "jpg");
}

async function defaultLocations() {
  try {
    const t = await (await fetch(chrome.runtime.getURL("uk-locations.txt"))).text();
    return t.split(/\r?\n/).map((l) => libClean(l, 120)).filter(Boolean);
  } catch (e) {
    return [];
  }
}

// 6.9.10: two offices. A laptop called "Male Laptop 07" belongs to the male office, every other one ("Laptop 07") to the ladies office.
const mmOffice = (name) => (/^\s*male(?![a-z])/i.test(String(name || "")) ? "male" : "ladies");
// the laptop's number for everything that spreads places and times: the male office counts from 51 (Male Laptop 01 = 51), so no two laptops of the two offices share one.
// Only a number for the order: the name, and the number on the screen, stay as they are.
function mmLapNo(name) {
  const n = Number((/\d+/.exec(String(name || "")) || [])[0]) || 0;
  return n > 0 && mmOffice(name) === "male" ? n + 50 : n;
}
// 6.9.12: the Laptop Assistant keeps the numbers of this laptop (see idno.js). A question to 127.0.0.1, no internet. null = no Assistant (or an older one)
async function noAsk(q) {
  const s = await chrome.storage.local.get(["installId", "profileName", "detectedName", "fallbackId"]);
  if (!s.installId) return null;
  try {
    const r = await fetch("http://127.0.0.1:3791/ext/number", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ i: s.installId, name: s.profileName || s.detectedName || "Profile " + (s.fallbackId || "") }, q)),
      cache: "no-store",
      signal: AbortSignal.timeout(3000)
    });
    return r.ok ? await r.json() : null;
  } catch (e) {
    return null;
  }
}
// state: "ok" = the Assistant gives the number, "wait" = it is giving the first ones, "off" = its tick is off, "full" = more than 100, "" = by hand
function noState(old, r, now) {
  if (!r) {
    // not running for a moment: nothing changes. Not there for a day: the number is typed by hand again
    const keep = old.state === "ok" && now - (old.okAt || 0) < 24 * 3600e3;
    return keep ? Object.assign({}, old, { at: now }) : { at: now, state: "" };
  }
  if (r.off) return { at: now, state: "off" };
  if (r.wait > 0) return { at: now, state: "wait", until: now + r.wait * 1000 };
  if (r.no > 0) return { at: now, okAt: now, state: "ok", no: r.no };
  return { at: now, state: r.full ? "full" : "" };
}
// Somebody types a number: is it free? -> "" = take it, else the reason in words
async function noClaim(no) {
  const old = (await chrome.storage.local.get("mmNo")).mmNo || {};
  const r = await noAsk(no > 0 ? { a: "set", no: no } : { a: "get" });
  if (!r) return old.state === "ok" ? "The Laptop Assistant does not answer. It keeps the numbers of this laptop: start it and try again." : "";
  if (r.off || r.full) return "";
  if (r.wait > 0) return "This laptop is giving every profile its number by itself. Ready in about " + Math.ceil(r.wait / 60) + " min.";
  if (r.taken) return "ID " + no + " belongs to " + r.taken + "." + (r.free ? " The next free number is " + r.free + "." : "");
  if (!r.ok) return "This number cannot be used.";
  await chrome.storage.local.set({ mmNo: { at: Date.now(), okAt: Date.now(), state: "ok", no: r.no } });
  return no > 0 ? "" : "The number comes by itself on this laptop: ID " + r.no + ".";
}
// 6.9.14: one change of the Ads Library at a time, in the whole profile (background, Library page, pop-up). Everything here reads the library, changes it and writes it back;
// two changes in the same moment (settings coming in while somebody saves an ad list) could otherwise undo each other. The browser frees the lock by itself when a page is closed.
let libQueue = Promise.resolve();
function libLock(fn) {
  if (typeof navigator !== "undefined" && navigator.locks && navigator.locks.request) return navigator.locks.request("mmLib", fn);
  const p = libQueue.then(fn, fn);
  libQueue = p.catch(() => {});
  return p;
}
async function libLoad() {
  const s = await chrome.storage.local.get([LIB_KEY]);
  let st = s[LIB_KEY];
  if (!st || typeof st !== "object") {
    st = { v: 1, nextId: 1, ads: [], batches: [], locations: await defaultLocations(), template: DEFAULT_TEMPLATE, settings: {}, posts: [], run: null, renews: [], renewable: 0, renewableAt: 0 };
    await chrome.storage.local.set({ [LIB_KEY]: st });
  }
  ["ads", "batches", "locations", "posts", "renews"].forEach((k) => {
    if (!Array.isArray(st[k])) st[k] = [];
  });
  st.settings = Object.assign({ idNo: 0, idTotal: 30, perDay: 6, breakMin: 30, dupDays: 14 }, st.settings || {});
  if (!st.settings.tot30) {
    // 6.9.14: a laptop now holds 30 IDs (it was 25, then 50). Done once: a number chosen in Settings afterwards stays
    if (st.settings.idTotal === 25 || st.settings.idTotal === 50) st.settings.idTotal = 30;
    st.settings.tot30 = 1;
  }
  if (st.settings.idNo > st.settings.idTotal) st.settings.idTotal = st.settings.idNo <= 50 ? 50 : 100; // a laptop that really has more IDs
  const who = await chrome.storage.local.get("laptopName");
  st.lap = mmLapNo(who.laptopName || (typeof DEFAULT_CONFIG !== "undefined" ? DEFAULT_CONFIG.laptopName : "")) || 1;
  if (!st.settings.seed) {
    st.settings.seed = 1 + Math.floor(Math.random() * 1e6); // where this profile starts until its ID number is set
    await chrome.storage.local.set({ [LIB_KEY]: st });
  }
  // v5.8: 6 ads per ID per day (the old default was 5)
  if (!st.settings.v58) {
    if (st.settings.perDay === 5) st.settings.perDay = 6;
    st.settings.v58 = true;
  }
  if (typeof st.template !== "string" || st.template === OLD_DEFAULT_TEMPLATE) st.template = DEFAULT_TEMPLATE;
  if (!st.nextId) st.nextId = 1;
  return st;
}
async function libSave(st) {
  if (st.posts.length > 5000) st.posts.length = 5000;
  if (st.renews.length > 5000) st.renews.length = 5000;
  await chrome.storage.local.set({ [LIB_KEY]: st });
}

// ---------- photos ----------
async function photoGet(id) {
  if (!isPhotoId(id)) return "";
  const s = await chrome.storage.local.get([PHOTO_PREFIX + id]);
  return s[PHOTO_PREFIX + id] || "";
}
async function photoPut(dataUrl) {
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,/.exec(String(dataUrl || ""));
  if (!m) throw new Error("Not a picture");
  const id = newPhotoId(m[1] === "png" ? "png" : m[1] === "webp" ? "webp" : "jpg");
  await chrome.storage.local.set({ [PHOTO_PREFIX + id]: dataUrl });
  return id;
}
// Remove pictures no ad or batch uses any more.
async function photoCleanup(st) {
  const used = new Set();
  st.ads.forEach((a) => (a.photos || []).forEach((p) => used.add(p)));
  st.batches.forEach((b) => (b.slots || []).forEach((s) => s.photo && used.add(s.photo)));
  const all = await chrome.storage.local.get(null);
  const gone = Object.keys(all).filter((k) => k.indexOf(PHOTO_PREFIX) === 0 && !used.has(k.slice(PHOTO_PREFIX.length)));
  if (gone.length) await chrome.storage.local.remove(gone);
}

// ---------- cleaning what the Library page saves ----------
function cleanAdIn(a, st) {
  const old = a.id ? st.ads.find((x) => x.id === Number(a.id)) : null;
  const versions = (Array.isArray(a.versions) ? a.versions : [])
    .slice(0, 5)
    .map((v) => ({ title: libClean(v && v.title, 150), description: libText(v && v.description) }))
    .filter((v) => v.title);
  return {
    id: old ? old.id : st.nextId++,
    name: libClean(a.name, 80) || (versions[0] ? versions[0].title.slice(0, 80) : ""),
    brand: "",
    kva: "",
    fuel: "",
    warranty: "",
    price: Math.max(0, Math.min(1e7, Math.round((Number(a.price) || 0) * 100) / 100)),
    category: libClean(a.category, 60) || "Tools",
    condition: libClean(a.condition, 30) || "New",
    versions: versions,
    photos: (Array.isArray(a.photos) ? a.photos : []).filter(isPhotoId).slice(0, 10),
    locations: [],
    meetup: {
      publicMeetup: !!(a.meetup && a.meetup.publicMeetup),
      doorPickup: !!(a.meetup && a.meetup.doorPickup),
      doorDropoff: !(a.meetup && a.meetup.doorDropoff === false)
    },
    sold: !!a.sold,
    created: old ? old.created : Date.now(),
    updated: Date.now()
  };
}
function cleanBatchIn(b, st) {
  const old = b.id ? st.batches.find((x) => x.id === Number(b.id)) : null;
  const slots = (Array.isArray(b.slots) ? b.slots : [])
    .slice(0, 10)
    .map((s) => ({
      title: libClean(s && s.title, 150),
      description: libText(s && s.description),
      price: Math.max(0, Math.min(1e7, Math.round((Number(s && s.price) || 0) * 100) / 100)),
      photo: isPhotoId(s && s.photo) ? s.photo : ""
    }))
    .filter((s) => s.title);
  return {
    id: old ? old.id : st.nextId++,
    name: libClean(b.name, 80),
    condition: libClean(b.condition, 30) || "New",
    category: libClean(b.category, 60) || "Tools",
    meetup: {
      publicMeetup: !!(b.meetup && b.meetup.publicMeetup),
      doorPickup: !!(b.meetup && b.meetup.doorPickup),
      doorDropoff: !(b.meetup && b.meetup.doorDropoff === false)
    },
    descriptionTemplate: libText(b.descriptionTemplate),
    slots: slots,
    created: old ? old.created : Date.now(),
    updated: Date.now()
  };
}

// ---------- locations: every ID goes through the WHOLE list ----------
// No place comes again until all the others have been used. Each laptop has its own shuffled order, and the
// IDs of one laptop start far apart in it, so they do not post in the same places at the same time.
function shuffled(list, seed) {
  let a = seed >>> 0 || 1;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
function myLocations(st) {
  const L = shuffled(st.locations, 7919 * (st.lap || 1));
  if (!L.length) return [];
  const n = st.settings.idNo;
  const total = st.settings.idTotal || 30;
  // 6.9.9: with 50 IDs the places of ID 1 - 25 stay where they were, 26 - 50 start half way between them
  const p = total === 50 && n ? (n <= 25 ? (n - 1) * 2 : (n - 26) * 2 + 1) : n - 1;
  const at = n ? Math.floor((p * L.length) / total) % L.length : (st.settings.seed || 0) % L.length;
  return L.slice(at).concat(L.slice(0, at));
}
// 6.9.14: every day each ID has a part of the list for itself (223 places, 30 IDs: 7 or 8 places), and the next day the part after it. So two IDs of a laptop never
// have the same place on one day, however many ads each of them posts, and all parts are worked through: no place is forgotten. (The profiles need not talk to each other.)
function myPart(st, now) {
  const n = st.settings.idNo;
  const L = shuffled(st.locations, 7919 * (st.lap || 1));
  const total = Math.max(st.settings.idTotal || 30, n || 0);
  if (!n || L.length < total) return [];
  const day = Math.floor((now + 5 * 3600e3) / 864e5); // a day of Pakistan time
  const w = (n - 1 + day) % total;
  const part = L.slice(Math.floor((w * L.length) / total), Math.floor(((w + 1) * L.length) / total));
  let step = Math.floor(part.length / 2) + 1; // with this step every place of the part gets its turn as the first one
  while (step < part.length && [2, 3, 5, 7].some((q) => step % q === 0 && part.length % q === 0)) step++;
  const turn = day * step + Math.floor((day + n) / total); // every day it begins with another place, so the last ones of a part get their turn at once
  return part.map((x, i) => part[(i + turn) % part.length]);
}
function nextLocations(st, count, at) {
  const now = at || Date.now();
  const mine = myLocations(st);
  if (!mine.length) return Array.from({ length: count }, () => "");
  const lastUse = Object.assign({}, st.used); // filled into a form
  st.posts.forEach((e) => {
    if (e.location && !(lastUse[e.location] >= e.ts)) lastUse[e.location] = e.ts;
  });
  // places waiting in a running batch come last, so a single ad never takes them
  const reserved = new Set();
  if (st.run) (st.run.locations || []).forEach((l, i) => !st.run.results[i] && reserved.add(l));
  const rank = (l) => (reserved.has(l) ? 1 : 0);
  // never used first (in this ID's own order), then the one used longest ago
  const today = myPart(st, now).filter((l) => rank(l) === 0 && !(lastUse[l] && now - lastUse[l] < 20 * 3600e3));
  const first = today.map((l, i) => [l, i]).sort((a, b) => (lastUse[a[0]] || 0) - (lastUse[b[0]] || 0) || a[1] - b[1]).map((x) => x[0]);
  const has = new Set(first);
  const rest = mine.filter((l) => !has.has(l)).map((l, i) => [l, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || (lastUse[a[0]] || 0) - (lastUse[b[0]] || 0) || a[1] - b[1]).map((x) => x[0]);
  const order = first.concat(rest);
  const out = [];
  for (let i = 0; i < count; i++) out.push(order[i % order.length]);
  return out;
}

function dayStart() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function dayKeyOf(ts) {
  const d = new Date(ts);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
// Today's limit for this ID: a new ID (marked on the dashboard) gets 1 a day for its first days.
// "rule" comes from the dashboard; without it the Library's own number is used.
async function idLimitInfo(st) {
  const s = await chrome.storage.local.get(["idRule", "mpLimit"]);
  const r = s.idRule || null;
  const out = { limit: st.settings.perDay, newDay: 0, newDays: 0, fbLimit: s.mpLimit === dayKeyOf(Date.now()) };
  if (r && r.newDay > 0 && r.limit > 0) {
    out.limit = r.limit;
    out.newDay = r.newDay;
    out.newDays = r.newDays || 9;
  }
  return out;
}
// What the dashboard's IDs page shows for this profile (sent with the heartbeat).
function listingSummary(st) {
  const since = Date.now() - 40 * 864e5;
  const days = {};
  let last = 0;
  st.posts.forEach((e) => {
    if (e.ts > last) last = e.ts;
    if (e.ts >= since) {
      const k = dayKeyOf(e.ts);
      days[k] = (days[k] || 0) + 1;
    }
  });
  return {
    days: days,
    active: st.posts.filter((e) => e.status === "active").length,
    renewable: st.renewable || 0,
    renewableAt: st.renewableAt || 0,
    lastPostAt: last,
    idNo: st.settings.idNo || 0
  };
}
function todayPosts(st) {
  const t0 = dayStart();
  return st.posts.filter((e) => e.ts >= t0);
}
function isDup(st, title) {
  if (!title) return false;
  const since = Date.now() - (st.settings.dupDays || 14) * 864e5;
  const t = title.trim().toLowerCase();
  return st.posts.some((e) => e.ts >= since && e.status !== "removed" && String(e.title || "").trim().toLowerCase() === t);
}
function recordPost(st, f) {
  const e = {
    id: st.nextId++,
    adId: f.adId || null,
    adName: f.adName || "",
    title: f.title || "",
    version: f.version || 0,
    price: Number(f.price) || 0,
    photo: f.photo || "",
    batchId: f.batchId || null,
    slot: f.slot === undefined ? null : f.slot,
    location: libClean(f.location, 120),
    status: "active",
    renews: [],
    soldTask: false,
    ts: Date.now()
  };
  st.posts.unshift(e);
  return e;
}
// ---------- prices: every ad and every ID its own (6.9.13) ----------
// The first price is the start; the price of an ad lies between it and £80 more, in steps of £5 (17 prices), mixed up.
// In one ID no two ads of a list have the same price, and one ad has a different price in the IDs 1 - 17; the IDs 18 - 34, 35 - 51 ... are mixed in another way again.
// The same ID always gets the same prices, so nothing changes between filling the form and answering the customer.
const PRICE_STEP = 5;
const PRICE_SPREAD = 80;
function pricesFrom(base, count, listId, idNo) {
  const steps = PRICE_SPREAD / PRICE_STEP + 1; // 17, a prime number: that is why no price comes twice
  const mix = shuffled(Array.from({ length: steps }, (_, i) => i * PRICE_STEP), 104729 + 31 * (Number(listId) || 0));
  const n = Math.max(1, Number(idNo) || 1) - 1;
  const k = 1 + (Math.floor(n / steps) % (steps - 1));
  return Array.from({ length: count }, (_, i) => (base > 0 ? base + mix[(n + k * i) % steps] : 0));
}
const batchPrices = (b, st) => pricesFrom(Number((b.slots[0] || {}).price) || 0, b.slots.length, b.id, st.settings.idNo);

function runView(st) {
  const run = st.run;
  if (!run) return null;
  const b = st.batches.find((x) => x.id === run.batchId);
  if (!b) return null;
  const slots = b.slots.map((s, i) => Object.assign({}, s, { index: i, price: run.prices ? run.prices[i] || s.price : s.price, location: run.locations[i] || "", result: run.results[i] || null, duplicate: !run.results[i] && isDup(st, s.title) }));
  return Object.assign({}, run, { batch: Object.assign({}, b, { slots: slots }) });
}

// ---------- the same answers the dashboard used to give, now from this profile ----------
const localExt = (method, path, body, cfg) => libLock(() => localExtNow(method, path, body, cfg));
async function localExtNow(method, path, body, cfg) {
  const st = await libLoad();
  body = body || {};
  const ok = (o) => Object.assign({ ok: true }, o || {});
  const idLabel = st.settings.idNo ? "ID " + st.settings.idNo : cfg.profileName || "this ID";

  if (path === "/api/ext/ads") {
    const live = st.ads.filter((a) => !a.sold);
    const next = nextLocations(st, live.length); // a different place for every ad
    const ads = live
      .map((a, n) => Object.assign({}, a, { suggestedLocation: next[n] || "", duplicateVersions: a.versions.map((v, i) => (isDup(st, v.title) ? i : -1)).filter((i) => i >= 0) }));
    const lim = await idLimitInfo(st);
    return ok({ ads: ads, breakMin: st.settings.breakMin, dupDays: st.settings.dupDays, locations: st.locations, myLocations: myLocations(st), template: st.template, todayForMe: todayPosts(st).length, limit: lim.limit, newDay: lim.newDay, newDays: lim.newDays, fbLimit: lim.fbLimit, idNo: st.settings.idNo });
  }
  if (path === "/api/ext/batch" && method === "GET") {
    return ok({ template: st.template, run: runView(st), idNo: st.settings.idNo, batches: st.batches.map((b) => ({ id: b.id, name: b.name, count: b.slots.length, photo: (b.slots[0] || {}).photo || "" })) });
  }
  if (path === "/api/ext/batch/start") {
    const b = st.batches.find((x) => x.id === Number(body.batchId));
    if (!b) return { ok: false, error: "Batch not found" };
    st.run = null; // a new start never keeps the places of an old run reserved
    st.run = { batchId: b.id, batchName: b.name, total: b.slots.length, index: 0, results: [], locations: nextLocations(st, b.slots.length), prices: batchPrices(b, st), startedAt: Date.now(), mode: body.mode === "tabs" ? "tabs" : "one" };
    await libSave(st);
    return ok({ run: runView(st) });
  }
  if (path === "/api/ext/batch/step") {
    const run = st.run;
    if (!run) return { ok: false, error: "No batch is running" };
    const b = st.batches.find((x) => x.id === run.batchId);
    if (!b) {
      st.run = null;
      await libSave(st);
      return { ok: false, error: "Batch was deleted" };
    }
    const slot = libInt(body.slot, 0, b.slots.length - 1, run.index);
    if (run.results[slot]) return ok({ done: run.index >= b.slots.length, run: runView(st), todayForMe: todayPosts(st).length });
    const s = b.slots[slot];
    const loc = libClean(body.location, 120) || run.locations[slot] || "";
    if (body.action === "posted") {
      recordPost(st, { title: s.title, price: (run.prices && run.prices[slot]) || s.price, photo: s.photo, batchId: b.id, slot: slot, location: loc, adName: b.name });
      run.results[slot] = { status: "posted", location: loc, ts: Date.now() };
    } else run.results[slot] = { status: "skipped", location: "", ts: Date.now() };
    let next = slot + 1;
    while (next < b.slots.length && run.results[next]) next++;
    run.index = next;
    if (next >= b.slots.length) run.finishedAt = Date.now();
    await libSave(st);
    return ok({ done: next >= b.slots.length, run: runView(st), todayForMe: todayPosts(st).length });
  }
  if (path === "/api/ext/batch/stop") {
    st.run = null;
    await libSave(st);
    return ok();
  }
  if (path === "/api/ext/useloc") {
    const l = libClean(body.location, 120);
    if (l) {
      st.used = st.used || {};
      st.used[l] = Date.now();
      await libSave(st);
    }
    return ok();
  }
  if (path === "/api/ext/today") {
    const lim = await idLimitInfo(st);
    const mine = todayPosts(st).reverse();
    const last = mine.length ? mine[mine.length - 1].ts : 0;
    return ok({ profile: { name: idLabel + (cfg.profileName && st.settings.idNo ? " - " + cfg.profileName : ""), laptop: cfg.laptopName, laptopName: cfg.laptopName }, mine: mine, laptop: null, nextBetterAt: last ? last + (st.settings.breakMin || 30) * 60000 : 0, limit: lim.limit, newDay: lim.newDay, newDays: lim.newDays, fbLimit: lim.fbLimit, todayForMe: mine.length });
  }
  if (path === "/api/ext/renewed") {
    const title = libClean(body.title, 150).toLowerCase();
    let post = null;
    if (title) post = st.posts.find((e) => e.status === "active" && String(e.title).toLowerCase() === title) || st.posts.find((e) => String(e.title).toLowerCase().indexOf(title) === 0 || title.indexOf(String(e.title).toLowerCase()) === 0);
    if (post) (post.renews = post.renews || []).push(Date.now());
    st.renews.unshift({ ts: Date.now(), title: libClean(body.title, 150), postId: post ? post.id : null });
    await libSave(st);
    return ok({ renews: post ? post.renews.length : null });
  }
  if (path === "/api/ext/stats") {
    st.renewable = libInt(body.renewable, 0, 1000, 0);
    st.renewableAt = Date.now();
    await libSave(st);
    return ok();
  }
  if (path === "/api/ext/tasks") {
    return ok({ renewable: st.renewable || 0, renewableAt: st.renewableAt || 0, soldTasks: st.posts.filter((e) => e.soldTask).map((e) => ({ postId: e.id, title: e.title })) });
  }
  if (path === "/api/ext/soldtask/done") {
    const p = st.posts.find((e) => e.id === Number(body.postId));
    if (p) {
      p.soldTask = false;
      p.status = "sold";
      p.soldAt = Date.now();
      await libSave(st);
    }
    return ok();
  }
  if (path === "/api/ext/posted") {
    const ad = st.ads.find((a) => a.id === Number(body.adId));
    if (!ad) return { ok: false, error: "Ad not found" };
    const vi = libInt(body.version, 0, 4, 0);
    const v = ad.versions[vi] || ad.versions[0] || { title: "" };
    if (isDup(st, v.title) && !body.force) return { ok: false, duplicate: true, error: "This ID already posted this title in the last " + st.settings.dupDays + " days." };
    recordPost(st, { adId: ad.id, adName: ad.name, title: v.title, version: vi, price: ad.price, photo: ad.photos[0] || "", location: body.location });
    await libSave(st);
    return ok({ todayForMe: todayPosts(st).length });
  }
  return { ok: false, error: "Unknown request" };
}

// ---------- Library page actions ----------
const libAction = (a, cfg) => libLock(() => libActionNow(a, cfg));
async function libActionNow(a, cfg) {
  const st = await libLoad();
  const ok = (o) => Object.assign({ ok: true }, o || {});
  switch (a.op) {
    case "get":
      return ok({ lib: st, myLocations: myLocations(st), profileName: cfg ? cfg.profileName : "" });
    case "saveAd": {
      const ad = cleanAdIn(a.ad || {}, st);
      if (!ad.versions.length) return { ok: false, error: "Add at least one title." };
      if (!ad.price) return { ok: false, error: "Enter the price." };
      const i = st.ads.findIndex((x) => x.id === ad.id);
      if (i >= 0) st.ads[i] = ad;
      else st.ads.unshift(ad);
      await libSave(st);
      await photoCleanup(st);
      return ok({ ad: ad });
    }
    case "deleteAd":
      st.ads = st.ads.filter((x) => x.id !== Number(a.id));
      await libSave(st);
      await photoCleanup(st);
      return ok();
    case "saveBatch": {
      const b = cleanBatchIn(a.batch || {}, st);
      if (!b.name) return { ok: false, error: "Give the batch a name." };
      if (!b.slots.length) return { ok: false, error: "Add at least one ad (title) to the batch." };
      const i = st.batches.findIndex((x) => x.id === b.id);
      if (i >= 0) st.batches[i] = b;
      else st.batches.unshift(b);
      await libSave(st);
      await photoCleanup(st);
      return ok({ batch: b });
    }
    case "deleteBatch":
      st.batches = st.batches.filter((x) => x.id !== Number(a.id));
      if (st.run && st.run.batchId === Number(a.id)) st.run = null;
      await libSave(st);
      await photoCleanup(st);
      return ok();
    case "saveLocations":
      st.locations = Array.from(new Set((a.locations || []).map((l) => libClean(l, 120)).filter(Boolean))).slice(0, 2000);
      await libSave(st);
      return ok({ myLocations: myLocations(st) });
    case "resetLocations":
      st.locations = await defaultLocations();
      await libSave(st);
      return ok({ locations: st.locations });
    case "saveSettings": {
      const s = a.settings || {};
      if (s.idNo !== undefined && Number(s.idNo) !== st.settings.idNo) {
        const no = await noClaim(Number(s.idNo) || 0);
        if (no) return { ok: false, error: no };
      }
      st.settings.idTotal = libInt(s.idTotal, 1, 100, st.settings.idTotal);
      st.settings.idNo = libInt(s.idNo, 0, st.settings.idTotal, st.settings.idNo);
      st.settings.perDay = libInt(s.perDay, 1, 100, st.settings.perDay);
      st.settings.breakMin = libInt(s.breakMin, 0, 600, st.settings.breakMin);
      st.settings.dupDays = libInt(s.dupDays, 0, 90, st.settings.dupDays);
      if (typeof a.template === "string") st.template = libText(a.template);
      await libSave(st);
      return ok({ settings: st.settings, myLocations: myLocations(st) });
    }
    case "postStatus": {
      const p = st.posts.find((e) => e.id === Number(a.id));
      if (!p) return { ok: false, error: "Not found" };
      if (a.status === "delete") st.posts = st.posts.filter((e) => e !== p);
      else {
        p.status = a.status === "sold" || a.status === "removed" ? a.status : "active";
        p.soldTask = p.status === "sold";
      }
      await libSave(st);
      return ok();
    }
    case "photoPut":
      try {
        return ok({ id: await photoPut(a.dataUrl) });
      } catch (e) {
        return { ok: false, error: e.message };
      }
    case "photoGet":
      return ok({ dataUrl: await photoGet(a.id) });
    case "export": {
      const ids = new Set();
      st.ads.forEach((x) => x.photos.forEach((p) => ids.add(p)));
      st.batches.forEach((x) => x.slots.forEach((s) => s.photo && ids.add(s.photo)));
      const photos = {};
      for (const id of ids) {
        const d = await photoGet(id);
        if (d) photos[id] = d;
      }
      const settings = Object.assign({}, st.settings);
      delete settings.idNo; // every profile keeps its own ID number
      return ok({ file: { format: "marketplace-monitor-library", version: 1, exported: new Date().toISOString(), ads: st.ads, batches: st.batches, locations: st.locations, template: st.template, settings: settings, photos: photos } });
    }
    case "import": {
      const f = a.file || {};
      if (f.format !== "marketplace-monitor-library") return { ok: false, error: "This is not a Library file. Choose the file made with Export." };
      const photos = f.photos && typeof f.photos === "object" ? f.photos : {};
      const put = {};
      Object.keys(photos).forEach((id) => {
        if (isPhotoId(id) && /^data:image\//.test(String(photos[id]))) put[PHOTO_PREFIX + id] = photos[id];
      });
      if (Object.keys(put).length) await chrome.storage.local.set(put);
      let maxId = st.nextId;
      st.ads = (Array.isArray(f.ads) ? f.ads : []).map((x) => {
        const c = cleanAdIn(Object.assign({}, x, { id: 0 }), st);
        c.id = Number(x.id) || c.id;
        c.created = x.created || c.created;
        maxId = Math.max(maxId, c.id + 1);
        return c;
      });
      st.batches = (Array.isArray(f.batches) ? f.batches : []).map((x) => {
        const c = cleanBatchIn(Object.assign({}, x, { id: 0 }), st);
        c.id = Number(x.id) || c.id;
        maxId = Math.max(maxId, c.id + 1);
        return c;
      });
      st.nextId = Math.max(maxId, st.nextId) + 1;
      if (Array.isArray(f.locations) && f.locations.length) st.locations = f.locations.map((l) => libClean(l, 120)).filter(Boolean);
      if (typeof f.template === "string") st.template = libText(f.template);
      if (f.settings) {
        if (!f.settings.tot30 && (f.settings.idTotal === 25 || f.settings.idTotal === 50)) f.settings.idTotal = 30; // a file of an older version
        ["idTotal", "perDay", "breakMin", "dupDays"].forEach((k) => {
          if (f.settings[k] !== undefined) st.settings[k] = libInt(f.settings[k], k === "breakMin" || k === "dupDays" ? 0 : 1, k === "breakMin" ? 600 : 100, st.settings[k]);
        });
      }
      if (st.run && !st.batches.find((b) => b.id === st.run.batchId)) st.run = null;
      await libSave(st);
      await photoCleanup(st);
      return ok({ ads: st.ads.length, batches: st.batches.length, locations: st.locations.length });
    }
  }
  return { ok: false, error: "Unknown action" };
}
