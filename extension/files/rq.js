// One refresh queue (6.5.0).
// Every refresh of a Facebook tab made by this extension goes through here: the refresh of hidden quiet tabs (background.js),
// the repair of dead pages (heal.js) and the refresh after an extension update (update.js). Nothing else reloads a tab.
//  - ONE tab at a time: the page is reloaded, this waits until it has finished loading, and only then the next tab is taken.
//  - Every 5 minutes per tab (not every 3), and the first refresh of a tab is spread by laptop number, so 25 laptops do not
//    refresh on the same minute.
//  - Several Chrome profiles of one laptop do not refresh together either: before each tab the extension asks the Laptop Assistant
//    for a turn (127.0.0.1:3791/ext/turn). Without the Assistant (or an older one) it keeps its own, longer pauses.
//  - Slow pages slow it down: when a page needs more than 20 seconds to load, the cycle becomes 10, 15 or 20 minutes by itself
//    and comes back when pages load quickly again. The Assistant can say "slow" for the whole laptop too.
// Before every reload the tab is looked at again (mmTabSafeToReload in guard.js): never an ad page, never typed text,
// never a tab somebody is looking at or used a moment ago.
//
// 6.6.0 SMART REFRESH (on by default; switch on the status page or by the Laptop Assistant; off = exactly the 5-minute behaviour above):
//  - a tab is NOT reloaded just because 5 minutes passed. It is asked every minute "are you there?" (a local message inside Chrome:
//    no internet is used). A tab that stays silent for 3 minutes (frozen / put to sleep by Chrome) or that Chrome has unloaded is
//    refreshed once, then left alone for 10 minutes (the pause doubles up to 60 minutes while it stays dead).
//  - one safety refresh every 20 minutes per tab (the owner's number; setting 5-120), for a page that looks alive but whose live connection
//    to Facebook died (VPN drop, sleep). It is spread over the whole 20 minutes by laptop number and profile, so the office never
//    refreshes in the same minute; slow pages stretch it to 40 and 60 minutes.
//  - everything still goes through this queue: one tab at a time, turns from the Laptop Assistant, safety look right before the reload.
const RQ_HELPER = "http://127.0.0.1:3791";
const RQ_CYCLE_MS = 5 * 60 * 1000; // one refresh of the same tab every 5 minutes
const RQ_FIRST_MS = 90 * 1000; // a tab that has just been seen is refreshed for the first time after this (plus the laptop's own share)
const RQ_OWN_GAP_MS = 15 * 1000; // pause between two refreshes when the Assistant cannot give turns
const RQ_LOAD_MAX_MS = 45 * 1000; // a page that has not loaded after this counts as "very slow"
const RQ_TURN_MAX_MS = 4 * 60 * 1000; // the longest one job waits for its turn (then it is tried again at the next minute)
const RQ_SLOW_MS = 20 * 1000; // pages slower than this on average = slow
const RQ_FORGET_MS = 30 * 60 * 1000; // the slow-down is forgotten when nothing was refreshed for this long
const RQ_STALE_MS = 30 * 60 * 1000; // a job that waited this long is dropped (the next look puts it back if it is still due)
// ---- smart refresh (6.6.0) ----
const RQ_SAFETY_DEFAULT_MIN = 20; // safety refresh every 20 minutes
const RQ_SAFETY_LOW_MIN = 5;
const RQ_SAFETY_HIGH_MIN = 120;
const RQ_SAFETY_CAP_MS = 60 * 60 * 1000; // never stretched beyond one hour by slow pages
const RQ_SMART_FIRST_MS = 2 * 60 * 1000; // the earliest first safety refresh of a tab that has just been seen
const SMART_DEAD_N = 3; // a tab that did not answer 3 looks in a row ...
const SMART_DEAD_MS = 3 * 60 * 1000; // ... over at least 3 minutes is asleep
const SMART_COOL_MS = 10 * 60 * 1000; // after waking a tab it is left alone for this long (doubles while it stays dead, up to 60 minutes)
const SMART_COOL_MAX_MS = 60 * 60 * 1000;
const SMART_WAKES_MAX = 6; // all wake-ups of one Chrome profile: at most 6 in 30 minutes (a tab that Chrome unloads gets a new number each time)
const SMART_WAKES_MS = 30 * 60 * 1000;
const RQ_CENTRAL_EVERY_MS = 10 * 60 * 1000; // the Laptop Assistant is asked for the settings at most this often

let rqList = null; // [{ id, src, selling, dead, at, nb }] the jobs, in order
let rqRunning = false;
let rqTimer = 0;
let rqLastAt = 0;
let rqCurrent = -1; // the tab that is being refreshed right now

function rqSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function rqEnsure() {
  if (rqList) return rqList;
  let q = [];
  try {
    const s = await chrome.storage.local.get(["mmRq"]);
    q = Array.isArray(s.mmRq) ? s.mmRq.filter((j) => j && typeof j.id === "number" && Date.now() - (j.at || 0) < RQ_STALE_MS) : [];
  } catch (e) {
    q = [];
  }
  const seen = new Set();
  q = q.filter((j) => (seen.has(j.id) ? false : (seen.add(j.id), true))); // one job per tab
  if (!rqList) rqList = q;
  return rqList;
}

function rqSave() {
  try {
    chrome.storage.local.set({ mmRq: rqList || [] }).catch(() => {});
  } catch (e) {
    /* optional */
  }
}

// Puts a tab into the queue (once: a tab that is already waiting is not added again).
//  src "sleep" (hidden quiet tab, due), "heal" (page dead for 10 minutes), "update" (after an extension update).
//  opt.selling: the Selling page counts as an ad page too. opt.dead: a page that does not answer may be reloaded. opt.delayMs: not before.
async function rqEnqueue(tabId, src, opt) {
  opt = opt || {};
  const q = await rqEnsure();
  const now = Date.now();
  const j = q.find((x) => x.id === tabId);
  if (j) {
    j.selling = j.selling || !!opt.selling;
    j.dead = j.dead || !!opt.dead;
  } else {
    q.push({ id: tabId, src: src, selling: !!opt.selling, dead: !!opt.dead, at: now, nb: opt.delayMs ? now + opt.delayMs : 0 });
  }
  rqSave();
  rqKick();
}

function rqHas(tabId) {
  return rqCurrent === tabId || (!!rqList && rqList.some((x) => x.id === tabId));
}
function rqHasSrc(src) {
  return !!rqList && rqList.some((x) => x.src === src);
}

function rqKick() {
  rqRun().catch(() => {});
}

// ---------- the pace: slow pages make the cycle longer ----------
async function rqPaceGet() {
  let p = { ema: 0, n: 0, at: 0, slowAt: 0 };
  try {
    const s = await chrome.storage.local.get(["mmRqPace"]);
    if (s.mmRqPace) p = Object.assign(p, s.mmRqPace);
  } catch (e) {
    /* standard pace */
  }
  const now = Date.now();
  if (p.n && now - p.at > RQ_FORGET_MS) p = { ema: 0, n: 0, at: 0, slowAt: p.slowAt || 0 };
  p.mult = rqMultOf(p, now);
  return p;
}
function rqMultOf(p, now) {
  let m = 1;
  if (p.n) {
    if (p.ema >= 50000) m = 4;
    else if (p.ema >= 35000) m = 3;
    else if (p.ema >= RQ_SLOW_MS) m = 2;
  }
  if (p.slowAt && now - p.slowAt < 10 * 60 * 1000) m = Math.max(m, 2); // the Assistant said "slow" a moment ago
  return m;
}
async function rqPaceSample(ms, ok, slowFlag) {
  const p = await rqPaceGet();
  const v = ok ? Math.min(ms, 120000) : RQ_LOAD_MAX_MS + 5000;
  p.ema = p.n ? p.ema * 0.7 + v * 0.3 : v;
  p.n = (p.n || 0) + 1;
  p.at = Date.now();
  if (slowFlag) p.slowAt = p.at;
  try {
    await chrome.storage.local.set({ mmRqPace: { ema: Math.round(p.ema), n: Math.min(p.n, 1000), at: p.at, slowAt: p.slowAt || 0 } });
  } catch (e) {
    /* optional */
  }
}
// 6.6.18: the only routine refresh is ONE safety refresh per tab per HOUR, laid out so that the office never loads together: the hour is cut into
// 25 places by the profile and, inside each place, every laptop has its own moment (laptop 01 first, then 02, 03 ... 25), see rqPhase.
// A tab that stops giving data (asleep, unloaded, dead helper) is still woken at once, and after an update it is refreshed once.
// There is no 5-minute refresh any more and the Assistant cannot make the hour shorter (smaller numbers from it or from the status page are lifted to 60).
// "legacyRefresh" is a stored value that nothing in the program sets: it brings back the old rules (5 / 20 minutes) and exists only so the older tests still run.
const RQ_ROUTINE_MIN_MIN = 60;
async function rqLegacy() {
  try {
    return (await chrome.storage.local.get("legacyRefresh")).legacyRefresh === true;
  } catch (e) {
    return false;
  }
}
async function rqRoutineOn() {
  try {
    return (await chrome.storage.local.get("routineRefresh")).routineRefresh !== false;
  } catch (e) {
    return true;
  }
}
// ---------- settings: smart refresh on/off and the safety minutes ----------
// Order: set by the Laptop Assistant (mmCentral) > set on this profile's status page > default (smart refresh on, 20 minutes).
async function rqSettings() {
  let s = {};
  try {
    s = await chrome.storage.local.get(["smartRefresh", "safetyMin", "mmCentral", "legacyRefresh"]);
  } catch (e) {
    s = {};
  }
  const c = s.mmCentral || {};
  const legacy = s.legacyRefresh === true;
  // 6.6.18: smart refresh is always on (the 5-minute "every tab" mode is gone) and the safety refresh is once an hour at most
  const smart = legacy ? (typeof c.smartRefresh === "boolean" ? c.smartRefresh : s.smartRefresh !== false) : true;
  let min = Number(c.safetyMin) > 0 ? Number(c.safetyMin) : Number(s.safetyMin) > 0 ? Number(s.safetyMin) : RQ_SAFETY_DEFAULT_MIN;
  min = Math.max(legacy ? RQ_SAFETY_LOW_MIN : RQ_ROUTINE_MIN_MIN, Math.min(RQ_SAFETY_HIGH_MIN, Math.round(min)));
  return { smart: smart, safetyMin: min, central: typeof c.smartRefresh === "boolean" || Number(c.safetyMin) > 0 };
}

let rqCentralAt = 0;
// The Laptop Assistant may say "smart refresh on/off" and "safety minutes" for the whole laptop (GET /ext/settings).
// Optional: an Assistant without it (404), a stopped Assistant or a slow answer changes nothing.
async function rqCentralPoll(force) {
  const now = Date.now();
  if (!force && now - rqCentralAt < RQ_CENTRAL_EVERY_MS) return;
  rqCentralAt = now;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1500);
  try {
    const r = await fetch(RQ_HELPER + "/ext/settings", { cache: "no-store", signal: ctl.signal });
    if (!r.ok) return;
    const j = await r.json();
    if (!j || j.ok !== true) return;
    const c = {};
    if (typeof j.smartRefresh === "boolean") c.smartRefresh = j.smartRefresh;
    if (typeof j.quietVideo === "boolean") c.quietVideo = j.quietVideo; // 6.6.6: videos in hidden tabs are paused (the page script reads it from here)
    const m = Number(j.safetyRefreshMin);
    if (m > 0) c.safetyMin = Math.max(RQ_SAFETY_LOW_MIN, Math.min(RQ_SAFETY_HIGH_MIN, Math.round(m)));
    if (Object.keys(c).length) await chrome.storage.local.set({ mmCentral: Object.assign(c, { at: now }) });
    else await chrome.storage.local.remove("mmCentral"); // the Assistant leaves it to the profile again
  } catch (e) {
    /* no Assistant: nothing changes */
  } finally {
    clearTimeout(timer);
  }
}

// Time between two refreshes of the same tab right now.
// Smart: the safety refresh (20 minutes; 40 / 60 when pages load slowly, never more than an hour). Not smart: 5 minutes (longer when slow).
async function rqCycleMs(sm) {
  const p = await rqPaceGet();
  sm = sm || (await rqSettings());
  if (sm.smart) return Math.min(RQ_SAFETY_CAP_MS, Math.max(sm.safetyMin * 60000, 1) * p.mult);
  return RQ_CYCLE_MS * p.mult;
}

// Where this profile sits inside the cycle, 0 (start) to 1 (6.6.2: by the laptop's number and the profile's ID number, not by chance).
// The office has 25 laptops with up to 50 profiles each (6.9.9). The cycle is cut into 25 places by the profile (its ID number, or - while none is set -
// a fixed place from its install id), and inside each place every laptop has its own moment, laptop 01 first ... laptop 25 last:
//   phase = (profile place + (laptop number - 1) / 25) / 25     (ID 26 - 50: half a place later)
// So two laptops are never refreshing at the same moment (about 2 seconds apart in a 20 minute cycle), and the profiles of one laptop are
// a 25th of the cycle apart (48 seconds in 20 minutes) - nothing lands together, and the Assistant's turns keep one laptop to one tab at a time.
// A name without a number (a laptop that is not "Laptop NN") is spread by a hash of its name, as in 6.6.0.
const RQ_OFFICE_LAPTOPS = 25;
function rqHash01(s) {
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}
async function rqPhase() {
  try {
    const c = await getConfig();
    const n = mmLapNo(c.laptopName);
    if (n < 1) return rqHash01(String(c.laptopName || "") + "|" + String(c.installId || ""));
    let id = 0;
    try {
      const s = await chrome.storage.local.get("mmLib");
      id = Number(s.mmLib && s.mmLib.settings && s.mmLib.settings.idNo) || 0; // this profile's ID number (1..25), set in the Listing Helper
    } catch (e) {
      id = 0;
    }
    const K = RQ_OFFICE_LAPTOPS;
    const place = id >= 1 ? (Math.floor(id) - 1) % K : Math.min(K - 1, Math.floor(rqHash01(String(c.installId || "")) * K));
    // 6.9.9: ID 26 - 50 of a laptop come half a place later than ID 1 - 25: between the moments of two other laptops, and far from the laptop's own other profiles
    const late = id >= 1 && Math.floor((Math.floor(id) - 1) / K) % 2 ? 0.5 : 0;
    // 6.9.10: the male office a quarter of a step beside the ladies office: never the same moment
    const side = mmOffice(c.laptopName) === "male" ? 0.25 / K : 0;
    return ((place + ((n - 1) % K) / K + side + late) / K) % 1;
  } catch (e) {
    return 0;
  }
}

// When the first safety refresh of a tab that has just been seen is due, in ms from now: the next time this profile's own place comes round on the
// clock (the same moment in every cycle, whenever Chrome was started), but not sooner than RQ_SMART_FIRST_MS.
async function rqSmartFirstMs(cycle, now) {
  const slotAt = (await rqPhase()) * cycle;
  let d = (((slotAt - (now % cycle)) % cycle) + cycle) % cycle;
  if (d < RQ_SMART_FIRST_MS) d += cycle;
  return d;
}

// Counts the refreshes of today by kind (shown on the status page, so the owner can see how few there are).
async function rqCount(src) {
  try {
    const d = new Date().toISOString().slice(0, 10);
    const s = await chrome.storage.local.get(["mmRefStats"]);
    let st = s.mmRefStats && s.mmRefStats.d === d ? s.mmRefStats : { d: d };
    st[src] = (st[src] || 0) + 1;
    st.last = Date.now();
    st.lastSrc = src;
    await chrome.storage.local.set({ mmRefStats: st });
  } catch (e) {
    /* optional */
  }
}

// 6.6.6: "did the safety refresh catch something?" Before a safety refresh (or a wake-up) of a tab the unread number of the tab is written down.
// If within the next 100 seconds the tab shows MORE unread than that, the reload found messages that the live page had not shown: counted once
// (mmRefStats.caught, shown on the status page and reported to the Assistant). A count by the tab title, so a message that simply arrived in
// those seconds is counted too: it is a guide, not an exact number.
const RQ_CATCH_MS = 100 * 1000;
async function rqCatchArm(tabId, src) {
  if (src !== "sleep" && src !== "asleep") return;
  try {
    await serial(async () => {
      const st = await tabState();
      const rec = st[tabId];
      if (!rec) return;
      rec.catchPre = rec.count || 0;
      rec.catchUntil = Date.now() + RQ_CATCH_MS;
      st[tabId] = rec;
      await saveTabState(st);
    });
  } catch (e) {
    /* optional */
  }
}
async function rqCaught() {
  try {
    const d = new Date().toISOString().slice(0, 10);
    const s = await chrome.storage.local.get(["mmRefStats"]);
    let st = s.mmRefStats && s.mmRefStats.d === d ? s.mmRefStats : { d: d };
    st.caught = (st.caught || 0) + 1;
    await chrome.storage.local.set({ mmRefStats: st });
  } catch (e) {
    /* optional */
  }
}

// This laptop's share of the first refresh: laptop 01 = 0 s, laptop 02 = 11 s, ... laptop 25 = 264 s, plus up to 10 s of its own per profile.
async function rqFirstOffsetMs() {
  try {
    const c = await getConfig();
    const n = mmLapNo(c.laptopName) || 1;
    let h = 0;
    for (const ch of String(c.installId || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return ((n - 1) % 30) * 11000 + (h % 10000);
  } catch (e) {
    return 0;
  }
}

// ---------- the Assistant: turns ----------
async function rqCall(body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1500);
  try {
    const r = await fetch(RQ_HELPER + "/ext/turn", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal, cache: "no-store" });
    if (!r.ok) return null; // an older Assistant has no turns (404)
    const j = await r.json();
    return j && j.ok === true ? j : null;
  } catch (e) {
    return null; // the Assistant is not running
  } finally {
    clearTimeout(timer);
  }
}

// Waits for this profile's turn. mode "turn": go (the Assistant gives turns); "own": no Assistant, keep own pauses; "wait": gave up.
async function rqTurn(instId) {
  const t0 = Date.now();
  let guard = 0;
  while (Date.now() - t0 < RQ_TURN_MAX_MS && guard++ < 2000) {
    const r = await rqCall({ i: instId, a: "ask" });
    if (!r) return { mode: "own", slow: false };
    if (r.go) return { mode: "turn", slow: !!r.slow };
    await rqSleep(Math.max(300, Math.min(6000, Number(r.waitMs) || 1500)));
  }
  return { mode: "wait", slow: false };
}

// Own pauses when there is no Assistant to give turns: at least 15 seconds (longer when pages are slow) after the last refresh of this profile.
async function rqOwnWait(mult) {
  const gap = RQ_OWN_GAP_MS * mult + Math.floor(Math.random() * 5000);
  const left = rqLastAt ? rqLastAt + gap - Date.now() : 0;
  if (left > 0) await rqSleep(left);
}

// ---------- the worker ----------
// After the reload, wait until the page has finished loading. Returns { ms, ok } (ok=false: it did not finish in 45 seconds).
async function rqWaitLoaded(tabId) {
  const t0 = Date.now();
  let seenLoading = false;
  let guard = 0;
  while (Date.now() - t0 < RQ_LOAD_MAX_MS && guard++ < 400) {
    await rqSleep(400);
    let t;
    try {
      t = await chrome.tabs.get(tabId);
    } catch (e) {
      return { ms: Date.now() - t0, ok: true }; // the tab was closed meanwhile
    }
    if (t.status === "loading") seenLoading = true;
    else if (t.status === "complete" && (seenLoading || Date.now() - t0 > 3000)) return { ms: Date.now() - t0, ok: true };
  }
  return { ms: RQ_LOAD_MAX_MS, ok: false };
}

async function rqNoteReload(tabId) {
  try {
    await serial(async () => {
      const st = await tabState();
      const rec = st[tabId] || { count: 0, at: Date.now(), seenAt: Date.now() };
      rec.reloadAt = Date.now();
      rec.sAt = rec.sAt || rec.reloadAt; // smart refresh has seen this tab
      rec.rAt = rec.reloadAt; // real reload (reloadAt can be a virtual time for a tab seen for the first time)
      st[tabId] = rec;
      await saveTabState(st);
    });
  } catch (e) {
    /* optional */
  }
}

// Resolves when nothing is being refreshed (for the tests and for "refresh now" buttons).
async function rqIdle(maxMs) {
  const t0 = Date.now();
  let guard = 0;
  while ((rqRunning || (rqList && rqList.some((j) => !j.nb || j.nb <= Date.now()) && guard < 5)) && guard++ < 4000 && Date.now() - t0 < (maxMs || 3600000)) await rqSleep(20);
}

async function rqRun() {
  if (rqRunning) return;
  rqRunning = true;
  try {
    const q = await rqEnsure();
    const ids = await ensureIds();
    let guard = 0;
    while (q.length && guard++ < 600) {
      const now = Date.now();
      for (let i = q.length - 1; i >= 0; i--) if (now - (q[i].at || 0) > RQ_STALE_MS) q.splice(i, 1);
      const job = q.find((j) => !j.nb || j.nb <= now);
      if (!job) {
        const next = Math.min.apply(null, q.map((j) => j.nb || 0));
        clearTimeout(rqTimer);
        if (q.length) rqTimer = setTimeout(rqKick, Math.max(1000, Math.min(next - now, 60000)));
        break;
      }
      const turn = await rqTurn(ids.installId);
      if (turn.mode === "wait") break; // tried again at the next minute
      const pace = await rqPaceGet();
      if (turn.mode === "own") await rqOwnWait(pace.mult);
      const at = q.indexOf(job);
      let res = { ms: 0, ok: true };
      let did = false;
      if (at >= 0) {
        q.splice(at, 1);
        rqSave();
        try {
          const t = await chrome.tabs.get(job.id).catch(() => null);
          // looked at again right now: the list may be minutes old
          // a tab that Chrome has unloaded is woken up only by smart refresh ("asleep"); every other job leaves it alone (it loads fresh when opened)
          if (t && (!t.discarded || job.src === "asleep") && !(typeof waBusy !== "undefined" && waBusy.size) && (await mmTabSafeToReload(job.id, job.selling, job.dead))) {
            rqCurrent = job.id;
            await rqCatchArm(job.id, job.src); // 6.6.6: remembers the unread number, to see afterwards whether the reload found a missed message
            await chrome.tabs.reload(job.id);
            did = true;
            rqCount(job.src);
            res = await rqWaitLoaded(job.id);
            rqLastAt = Date.now(); // own pauses count from the moment the page has loaded
          }
        } catch (e) {
          res = { ms: 0, ok: true };
        }
      }
      rqCurrent = -1;
      if (turn.mode === "turn") await rqCall({ i: ids.installId, a: "done", ms: did ? Math.round(res.ms) : 0, ok: did ? res.ok : true });
      if (did) {
        await rqNoteReload(job.id);
        await rqPaceSample(res.ms, res.ok, turn.slow);
      }
    }
  } catch (e) {
    /* the next look starts again */
  } finally {
    rqCurrent = -1;
    rqRunning = false;
  }
}
