// WhatsApp reply: new customer messages go to the owner's WhatsApp (through the WhatsApp program on the
// main / backup laptop); the owner's answer comes back here, is typed into that chat and sent.
const WA_PORT = 3777;
const waBusy = new Set(); // tabs that are sending right now (never refreshed meanwhile)
let waQueue = Promise.resolve(); // storage changes one at a time
let waSending = Promise.resolve(); // one reply at a time in this profile
const waShared = new Set(); // 6.9.3: of these, the ones that belong to the PERSON (the open chat is used): their customers are still reported
const waWithdrawn = new Set(); // replies taken back from a page that did not answer in time: it may not press Enter any more
const waPressed = new Set(); // jobs for which Enter was pressed
const waLocked = (fn) => {
  const p = waQueue.then(fn, fn);
  waQueue = p.catch(() => {});
  return p;
};
const waGet = async (k, d) => {
  const s = await chrome.storage.local.get(k);
  return s[k] === undefined ? d : s[k];
};
// 6.4.1: nothing may wait for ever. The answer always comes within `ms`; the work itself may carry on.
const waWithin = (ms, p, fallback) =>
  new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    Promise.resolve(p).then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(fallback);
      }
    );
  });
// A reply that is ready to go asks the reading of customer chats to step aside (the reading is picked up again later).
let waYieldAt = 0;
const waYield = () => (waYieldAt = Date.now());
const waReadWithin = (ms, p, since) =>
  new Promise((resolve) => {
    const iv = setInterval(() => {
      if (waYieldAt > since || Date.now() - since > ms) {
        clearInterval(iv);
        resolve(null);
      }
    }, 400);
    Promise.resolve(p).then(
      (v) => {
        clearInterval(iv);
        resolve(v);
      },
      () => {
        clearInterval(iv);
        resolve(null);
      }
    );
  });
// What this profile did last, for the status page: a few facts (waDbg) and the latest events (waLog). No message texts.
function waDbg(patch, ev) {
  return waLocked(async () => {
    const s = await chrome.storage.local.get(["waDbg", "waLog"]);
    const out = { waDbg: Object.assign(s.waDbg || {}, patch || {}) };
    if (ev) out.waLog = (s.waLog || []).concat([{ at: Date.now(), t: String(ev).slice(0, 160) }]).slice(-40);
    await chrome.storage.local.set(out);
  }).catch(() => {});
}

// 6.4.6: group chats are not sent to WhatsApp (the tick in Advanced can switch this off; on when nothing was ever stored).
const waGroupSeen = new Map(); // name -> when it was last written in the details (at most once in 30 minutes)
async function waSkipGroups() {
  try {
    return (await chrome.storage.local.get("skipGroups")).skipGroups !== false;
  } catch (e) {
    return true;
  }
}
// 6.6.7: chats whose NAME is on the owner's list are never sent to WhatsApp (a group chat with a name of its own, like "Future in Ladies").
// The list is on the status page of the extension (one name per line). Until it was ever saved there the list is just the built-in one below, so every laptop has it
// after the update. A chat is on the list when its name holds the listed name as whole words ("Future in Ladies", "Future in Ladies Team"), or - when Facebook cut
// the name short with "..." - when the cut name is the beginning of a listed one. A Marketplace chat ("Customer \u00b7 Item") is NEVER on it: those always go.
const WA_IGNORE_DEFAULT = ["future in ladies", "future in office male"]; // 6.9.10: always on the list, whatever was saved
let waIgnoreList = WA_IGNORE_DEFAULT.slice(); // normalised; read again from the storage every 30 seconds
let waIgnoreAt = 0;
const waIgnoreSeen = new Map();
function waNorm(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
function waNormList(a) {
  const out = [];
  (Array.isArray(a) ? a : String(a || "").split(/[\r\n;]+/)).forEach((x) => {
    const n = waNorm(x);
    if (n.length >= 4 && out.indexOf(n) === -1) out.push(n); // a very short name would catch too much
  });
  return out.slice(0, 50);
}
async function waIgnoreLoad(force) {
  if (!force && Date.now() - waIgnoreAt < 30000) return waIgnoreList;
  waIgnoreAt = Date.now();
  try {
    const s = await chrome.storage.local.get("ignoreChats");
    waIgnoreList = waNormList(WA_IGNORE_DEFAULT.concat(Array.isArray(s.ignoreChats) ? s.ignoreChats : []));
  } catch (e) {
    /* the last list stays */
  }
  return waIgnoreList;
}
function waIsIgnored(name) {
  try {
    const raw = String(name || "").trim();
    if (!raw || /\s[\u00b7\u2022]\s/.test(raw)) return false; // a Marketplace chat is never ignored
    const n = waNorm(raw);
    if (!n) return false;
    const cut = /(\u2026|\.\.\.)$/.test(raw);
    const padded = " " + n + " ";
    return waIgnoreList.some((b) => padded.indexOf(" " + b + " ") >= 0 || (cut && n.length >= 6 && b.indexOf(n) === 0));
  } catch (e) {
    return false;
  }
}
// ---------- 6.6.23 ----------
// 1. Only Marketplace chats go to WhatsApp (tick "Only Marketplace chats", on): a chat that is not about a listing - a group, Pinterest, a Facebook
//    notification, a page - is not a customer. A Marketplace chat has an item ("Customer \u00b7 Item" in the list, or the ad next to the open chat).
// 2. The owner pressed Skip in the WhatsApp program: the program tells us (see waApplySkips) and that chat is not repeated any more.
// 3. The same words are the same message even when Facebook shows them a little differently (capitals, spaces, marks, a cut "...").
const waFlag = async (key) => {
  try {
    return (await chrome.storage.local.get(key))[key] !== false;
  } catch (e) {
    return true;
  }
};
const waSkipOn = () => waFlag("waSkipOn");
const waMpOnly = () => waFlag("waMpOnly");
const waKey = (c) => String((c && (c.name || c.url)) || "").trim().toLowerCase();
const waIsMp = (c) => !!(c && (c.mp === 1 || (c.item && String(c.item).trim()) || Number(c.price) > 0 || /\/marketplace\//i.test(String(c.url || ""))));
// 6.9.9: a chat is recognised by the conversation's own number on Facebook (it never changes); the name decides only when no number is known.
const waTid = (u) => {
  const m = /\/(e2ee\/)?t\/([^/?#]+)/.exec(String(u || ""));
  return m ? (m[1] ? "e:" : "") + m[2] : "";
};
const waSameKind = (a, b) => (a.slice(0, 2) === "e:") === (b.slice(0, 2) === "e:");
const waFirst = (n) => waAlnum(String(n || "").trim().split(/\s+/)[0]);
// the key under which this chat is remembered: usually the name; a second customer of the same name gets a key of his own
function waChatKey(known, c) {
  const base = String((c && (c.name || c.url)) || "").trim().toLowerCase();
  const id = waTid(c && c.url);
  if (!id) return base;
  // the same number under another name: the same chat only when the first name fits (an address read wrongly must never join two people)
  const byId = Object.keys(known).find((k) => known[k] && waTid(known[k].u) === id && (!c.name || waFirst(known[k].nm || k) === waFirst(c.name)));
  if (byId) return byId;
  const have = known[base] ? waTid(known[base].u) : "";
  return have && have !== id && waSameKind(have, id) ? base + "|" + id : base;
}
// 6.9.9: everything the customer wrote since our last answer (read in his chat): what was not sent to WhatsApp yet is sent too, each message on its own and in his order.
// x = the message already noted for this chat. Returns the extra messages for the outbox.
function waFillMissing(known, x, said, saidAt) {
  const pairs = (said || []).map((t, i) => ({ t: waStrip(String(t)).slice(0, 600) || String(t), w: String((saidAt || [])[i] || "") })).filter((p) => p.t);
  const list = pairs.map((p) => p.t);
  const whenOf = (t) => (pairs.filter((p) => p.t === t).pop() || {}).w || "";
  const k = x.chat;
  const e = known[k];
  let at = -1;
  list.forEach((t, i) => waSameText(t, x.text) && (at = i));
  if (at >= 0 && pairs[at].w) x.w = pairs[at].w; // 6.9.11: the time Facebook writes with this message
  if (!e || !e.rel || !list.length) return [];
  if (at < 0) return []; // the message we know is not among them: not sure, nothing is added
  const have = (e.snt || []).concat(e.msgs || [], e.t ? [e.t] : [], [x.text]);
  const fresh = (t) => {
    if (have.some((h) => waSameText(h, t))) return false;
    have.push(t);
    return true;
  };
  const early = list.slice(0, at).filter(fresh).slice(-6);
  const late = list.slice(at + 1).filter(fresh);
  if (!early.length && !late.length) return [];
  const mk = (t, when) => ({ name: x.name, text: t, item: x.item || "", price: x.price || 0, url: x.url || "", at: when, chat: k, looked: true, w: whenOf(t) });
  const out = early.map((t, i) => mk(t, x.at - (early.length - i))).concat(late.map((t, i) => mk(t, x.at + 1 + i)));
  const total = (Number(e.cnt) || 1) + out.length;
  const order = early.map((t, i) => out[i]).concat([x], out.slice(early.length));
  order.forEach((y, i) => (y.n = total - order.length + 1 + i));
  known[k] = Object.assign({}, e, {
    msgs: (e.msgs && e.msgs.length ? e.msgs.slice(0, -1) : []).concat(order.map((y) => y.text.slice(0, 300))).slice(-6),
    cnt: total, snt: have.map((t) => String(t).slice(0, 300)).slice(-14)
  }, late.length ? { t: waStrip(late[late.length - 1]) || late[late.length - 1] } : {});
  return out;
}
// ---------- 6.9.11: WHEN the customer sent his message ----------
// The time that Facebook writes with a message ("15:45", "Today at 3:45 PM", "Yesterday at 09:10", "Mon 21:05", "20 December 2026 at 3:45 PM", "20/12/2026, 15:45") -> the moment (ms).
// Facebook writes it in the time zone this laptop is set to; the moment itself is the same everywhere, and the program shows it in Pakistan time.
// now = the true time now. Not readable, in the future or far away = 0.
const WA_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const WA_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function waWhen(label, now, usDates) {
  let s = String(label || "").toLowerCase().replace(/[\u202f\u00a0\u2009\u200e\u200f]/g, " ").replace(/\s+/g, " ").trim();
  const m = /(?:^|[^\d:.\/-])(\d{1,2})[:.](\d{2})(?:[:.]\d{2})?\s*(?:([ap])\.?\s?m\b\.?)?(?!\.?\d|[:\/])/.exec(" " + s);
  if (!m) return 0;
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59 || h > 23 || (m[3] && (h < 1 || h > 12))) return 0;
  if (m[3]) h = (h % 12) + (m[3] === "p" ? 12 : 0);
  const rest = (" " + s).replace(m[0], " ").replace(/\bat\b|\bon\b|,/g, " ").replace(/\s+/g, " ").trim();
  const n = new Date(now);
  const LATE = now + 3 * 60000; // two clocks are never quite the same
  const at = (y, mo, d) => {
    const x = new Date(y, mo, d, h, min, 0, 0);
    return x.getMonth() === mo && x.getDate() === d ? x.getTime() : 0;
  };
  const back = (days) => at2(new Date(n.getFullYear(), n.getMonth(), n.getDate() - days));
  const at2 = (d) => at(d.getFullYear(), d.getMonth(), d.getDate());
  let t = 0;
  let q;
  if (!rest || rest === "today") {
    t = back(0);
    if (t > LATE) t = rest ? 0 : back(1); // "23:50" read just after midnight
  } else if (rest === "yesterday") t = back(1);
  else if (WA_DAYS.includes(rest.slice(0, 3)) && /^(sun|mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?)(day)?$/.test(rest)) {
    let d = (n.getDay() - WA_DAYS.indexOf(rest.slice(0, 3)) + 7) % 7;
    t = back(d);
    if (t > LATE) t = back(d + 7);
  } else {
    let y = 0;
    let list = [];
    const w = rest.replace(/^(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s+/, "");
    if ((q = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3,9})\.?(?: (\d{4}))?$/.exec(w))) (y = Number(q[3]) || 0), (list = [[WA_MONTHS.indexOf(q[2].slice(0, 3)), Number(q[1])]]);
    else if ((q = /^([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(w))) (y = Number(q[3]) || 0), (list = [[WA_MONTHS.indexOf(q[1].slice(0, 3)), Number(q[2])]]);
    else if ((q = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(w))) (y = Number(q[1])), (list = [[Number(q[2]) - 1, Number(q[3])]]);
    else if ((q = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4}|\d{2})$/.exec(w))) {
      y = Number(q[3]) < 100 ? 2000 + Number(q[3]) : Number(q[3]);
      const dm = [Number(q[2]) - 1, Number(q[1])];
      const md = [Number(q[1]) - 1, Number(q[2])];
      list = usDates ? [md, dm] : [dm, md];
    } else return 0;
    for (const [mo, d] of list) {
      if (mo < 0 || mo > 11 || t) continue;
      let x = at(y || n.getFullYear(), mo, d);
      if (x > LATE && !y) x = at(n.getFullYear() - 1, mo, d);
      if (x && x <= LATE) t = x;
    }
  }
  return t && t <= LATE && now - t < 400 * 864e5 ? Math.min(t, now) : 0;
}
// how wrong is this laptop's clock? (true time - laptop's time, in ms). Asked from Facebook's own answer header, a tiny question, only when a customer's message goes out
// and at most every 10 minutes. Not known = 0 (the laptop's clock is believed). Less than 90 seconds is no difference.
async function waClockOff() {
  const c = await waGet("waClock", null);
  const now = Date.now();
  if (c && now >= c.at && now - c.at < 10 * 60000) return c.off;
  try {
    const r = await fetch("https://www.facebook.com/robots.txt", { method: "HEAD", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(6000) });
    const t = Date.parse(r.headers.get("date") || "");
    const mid = (now + Date.now()) / 2;
    if (t > 1.7e12) {
      const off = Math.abs(t - mid) < 90000 ? 0 : Math.round(t - mid);
      await chrome.storage.local.set({ waClock: { at: Date.now(), off: off } });
      if (off) waDbg({}, "This laptop's clock is " + Math.round(Math.abs(off) / 60000) + " min " + (off > 0 ? "slow" : "fast") + ": message times are corrected");
      return off;
    }
  } catch (e) {
    /* no answer */
  }
  return c && now >= c.at && now - c.at < 24 * 3600e3 ? c.off : 0;
}
// -> { sent: the moment he sent it, sq: "exact" (Facebook's own time) / "about" (worked out from "3m") / "seen" (only known when we saw it) }
function waSentOf(x, off) {
  try {
    const seen = x.at + off; // the true moment we saw it
    const has = Number.isFinite(x.ago);
    let about = 0;
    if (has) {
      // with a wrong clock Facebook's "3m" may be counted from that clock or from the true time: the one that is possible, and nearest to now
      const two = [x.at - x.ago * 60000, seen - x.ago * 60000].filter((t) => t <= seen + 60000);
      about = two.length ? Math.max(...two) : 0;
    }
    let us = false;
    try {
      us = /^en-US$/i.test(chrome.i18n.getUILanguage());
    } catch (e) {
      /* day first */
    }
    let t = x.w ? waWhen(x.w, seen, us) : 0;
    if (t && about && !off && x.ago < 60) {
      // both are known and they are a whole number of (half) hours apart: Facebook writes in another time zone than the laptop's
      const d = about - t;
      const half = Math.round(d / 1800000);
      if (half && Math.abs(d - half * 1800000) < 150000) t += half * 1800000;
    }
    if (t) return { sent: t, sq: "exact" };
    if (about) return { sent: about, sq: "about" };
    return { sent: seen, sq: "seen" };
  } catch (e) {
    return { sent: x.at, sq: "seen" };
  }
}
const waAlnum = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
function waSameText(a, b) {
  try {
    if (a === b) return true;
    const x = waAlnum(a);
    const y = waAlnum(b);
    if (!x || !y) return false; // only marks / emoji: the words must be exactly the same
    if (x === y) return true;
    // Facebook cut the shorter one with "..." : it is the beginning of the longer one (only then: a message that merely starts like another one is a new message)
    const short = x.length <= y.length ? String(a) : String(b);
    const sx = x.length <= y.length ? x : y;
    const ly = x.length <= y.length ? y : x;
    return sx.length >= 12 && /(\u2026|\.\.\.)\s*$/.test(short.trim()) && ly.indexOf(sx) === 0;
  } catch (e) {
    return false;
  }
}
// 6.6.24: an OPEN chat window may not show the item (the chat list does). A customer who was seen once with an item (waMpNames) or whose message was
// already sent (known, mp:1) stays a Marketplace chat. Only a chat never seen with an item is "not Marketplace". Called inside waNote (no lock of its own).
async function waMpLearn(chats) {
  try {
    const add = (chats || []).filter((c) => c && waIsMp(c) && waKey(c));
    if (!add.length) return;
    const names = await waGet("waMpNames", {});
    const now = Date.now();
    let dirty = false;
    add.forEach((c) => {
      const k = waKey(c);
      if (!names[k] || now - names[k] > 24 * 3600e3) {
        names[k] = now;
        dirty = true;
      }
    });
    if (!dirty) return;
    const keys = Object.keys(names).sort((a, b) => names[a] - names[b]);
    keys.slice(0, Math.max(0, keys.length - 600)).forEach((k) => delete names[k]);
    await chrome.storage.local.set({ waMpNames: names });
  } catch (e) {
    /* a memory aid only */
  }
}
async function waMpKeys() {
  const s = new Set();
  try {
    Object.keys(await waGet("waMpNames", {})).forEach((k) => s.add(k));
    const known = await waGet("waKnown", {});
    Object.keys(known).forEach((k) => known[k] && known[k].mp === 1 && s.add(k));
  } catch (e) {
    /* none */
  }
  return s;
}
// takes the group chats (and the chats on the owner's list) out of a list; returns the customers only
async function waNoGroups(chats, mpKeys) {
  const list = chats || [];
  await waIgnoreLoad();
  const isMp = (c) => waIsMp(c) || !!(mpKeys && mpKeys.has(waKey(c)));
  const mpOnly = list.some((c) => c && !c.you && !isMp(c)) ? await waMpOnly() : false;
  const skip = list.some((c) => c && c.grp) ? await waSkipGroups() : false;
  const now = Date.now();
  const note = (c, text) => {
    if (!c || c.you) return;
    const k = text + String(c.name || "").toLowerCase();
    if (now - (waGroupSeen.get(k) || 0) < 30 * 60000) return;
    waGroupSeen.set(k, now);
    if (waGroupSeen.size > 100) waGroupSeen.clear();
    waDbg({}, text + String(c.name || "").slice(0, 40));
  };
  return list.filter((c) => {
    if (!c) return false;
    if (waIsIgnored(c.name)) {
      note(c, "Chat on the ignore list not sent to WhatsApp: ");
      return false;
    }
    if (skip && c.grp) {
      note(c, "Group chat not sent to WhatsApp: ");
      return false;
    }
    if (mpOnly && !c.you && !isMp(c)) {
      note(c, "Not a Marketplace chat, not sent to WhatsApp: ");
      return false;
    }
    return true;
  });
}

// ---------- finding the laptop that is in charge ----------
// 6.9.10: two offices, each with a program of its own. The program says which office it works for ("office" in its answer; an older one says nothing = ladies).
// A laptop only ever joins the program of its own office: every way to a program goes through waPing.
const waMineOffice = async () => mmOffice((await getConfig()).laptopName);
const waOfficeOf = (j) => (/^\s*male\s*$/i.test(String((j && j.office) || "")) ? "male" : "ladies");
async function waPing(base, key, ms) {
  const j = await waPingAny(base, key, ms);
  return j && waOfficeOf(j) === (await waMineOffice()) ? j : null;
}
async function waPingAny(base, key, ms) {
  try {
    const r = await fetch(base + "/wa/ping", { headers: { "X-API-Key": key }, cache: "no-store", signal: AbortSignal.timeout(ms || 1500) });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.app === "mm-wa" ? Object.assign(j, { base: base }) : null;
  } catch (e) {
    return null;
  }
}
// the remembered address: does the program there (still) work for this office? Asked once when the extension starts and then every 5 minutes (a tiny question inside the office).
// No answer is not a "no": then the usual way decides (the next request fails and the program is searched again).
let waMineAt = 0;
let waMineUrl = "";
async function waStillMine(base) {
  const cfg = await getConfig();
  const mark = base + "|" + mmOffice(cfg.laptopName);
  if (waMineUrl === mark && Date.now() - waMineAt < 5 * 60000) return true;
  const j = await waPingAny(base, cfg.apiKey);
  if (j && waOfficeOf(j) !== mmOffice(cfg.laptopName)) {
    waDbg({}, "The WhatsApp program at the remembered address belongs to the other office: not used");
    const seen = await waGet("waSeenHosts", []);
    const host = base.replace(/^http:\/\//, "").replace(/:\d+$/, "");
    await chrome.storage.local.set({ waSeenHosts: seen.filter((h) => h !== host) });
    await chrome.storage.local.remove("waUrl");
    waMineUrl = "";
    return false;
  }
  if (j) {
    waMineUrl = mark;
    waMineAt = Date.now();
  } else if (waMineUrl !== mark) return mmOffice(cfg.laptopName) === "ladies"; // the male office never trusts an address that was not confirmed
  return true;
}
let waFinding = null;
let waFindFailAt = 0;
async function waBase() {
  const known = await waGet("waUrl", "");
  if (known && (await waStillMine(known))) return known;
  // the program was not found a moment ago: do not search the network again every 5 seconds
  if (!waFinding && Date.now() - waFindFailAt < 15000) return "";
  if (!waFinding) {
    waFinding = waFind()
      .then((b) => {
        if (!b) waFindFailAt = Date.now();
        return b;
      })
      .finally(() => (waFinding = null));
  }
  return waFinding;
}
async function waFind() {
  const cfg = await getConfig();
  const seen = await waGet("waSeenHosts", []); // laptops where the program was found before
  const hosts = ["localhost"].concat(seen);
  const nets = [];
  urlList(cfg).forEach((u) => {
    const m = /^https?:\/\/(\d+\.\d+\.\d+)\.(\d+)/.exec(u);
    if (m) {
      hosts.push(m[1] + "." + m[2]);
      nets.push(m[1]);
    }
  });
  const use = async (p) => {
    if (!p) return "";
    const host = p.base.replace(/^http:\/\//, "").replace(/:\d+$/, "");
    if (host !== "localhost" && seen.indexOf(host) === -1) {
      seen.push(host);
      await chrome.storage.local.set({ waSeenHosts: seen.slice(-6) });
    }
    if (p.active) {
      await chrome.storage.local.set({ waUrl: p.base, waOkAt: Date.now() });
      return p.base;
    }
    if (p.activeUrl) {
      const a = await waPing(p.activeUrl, cfg.apiKey);
      if (a && a.active) {
        await chrome.storage.local.set({ waUrl: a.base, waOkAt: Date.now() });
        return a.base;
      }
    }
    return "";
  };
  for (const h of Array.from(new Set(hosts))) {
    const got = await use(await waPing("http://" + h + ":" + WA_PORT, cfg.apiKey));
    if (got) return got;
  }
  // look through the office network, at most every 2 minutes
  if (Date.now() - (await waGet("waScanAt", 0)) < 2 * 60000) return "";
  await chrome.storage.local.set({ waScanAt: Date.now() });
  const male = mmOffice(cfg.laptopName) === "male";
  // the network where the program was found before comes first (the laptop there may have got a new address). 6.9.15: in the ladies office too
  seen.forEach((h) => /^\d+\.\d+\.\d+\.\d+$/.test(h) && nets.push(h.replace(/\.\d+$/, "")));
  // 6.9.15: the ladies office has a new Huawei router (192.168.100.x): that network is looked through before all others
  if (!male) nets.unshift("192.168.100");
  ["192.168.1", "192.168.0"].forEach((n) => nets.push(n));
  const list = [];
  Array.from(new Set(nets)).forEach((n) => {
    for (let i = 1; i < 255; i++) list.push("http://" + n + "." + i + ":" + WA_PORT);
  });
  let next = 0;
  let result = "";
  await Promise.all(
    Array.from({ length: 48 }, async () => {
      while (!result && next < list.length) {
        const p = await waPing(list[next++], cfg.apiKey);
        if (p) {
          const got = await use(p);
          if (got) result = got;
        }
      }
    })
  );
  if (!result) waWide(cfg, use).catch(() => {}); // goes on quietly by itself; nothing waits for it
  return result;
}
// 6.9.10: an office may have a router with another network (192.168.100.x ...); 6.9.15: both offices look there, not only the male one. When the program is in none of the usual two networks:
//  1. the usual router addresses of the other common networks are asked once (some 40 tiny questions): the one that answers is this office's network, it is looked through first;
//  2. if none answers, ONE network per round is looked through, slowly (6 questions at a time), and the next round takes the next one.
// A round comes every 5 minutes, after a whole turn without success every 30 minutes. The address found is remembered (waUrl, waSeenHosts), then none of this runs any more.
const WA_WIDE_NETS = [
  "192.168.100", "192.168.10", "192.168.8", "192.168.2", "192.168.18", "192.168.3", "192.168.4", "192.168.5", "192.168.15", "192.168.16", "192.168.20", "192.168.43",
  "192.168.50", "192.168.68", "192.168.70", "192.168.88", "192.168.31", "192.168.29", "192.168.30", "192.168.123", "192.168.254", "192.168.11", "192.168.12", "192.168.101",
  "192.168.110", "192.168.137", "192.168.178", "192.168.200", "10.0.0", "10.0.1", "10.1.1", "10.10.10", "172.16.0", "172.16.1"
];
let waWideRun = false;
let WA_WIDE_JITTER_MS = 20000; // the profiles of one laptop do not all start in the same second
async function waKnock(url, ms) {
  const t0 = Date.now();
  try {
    await fetch(url, { method: "HEAD", mode: "no-cors", cache: "no-store", credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(ms) });
    return true;
  } catch (e) {
    return Date.now() - t0 < ms - 100 ? "no" : false; // refused at once: something may be there; silence: nothing there
  }
}
async function waWide(cfg, use) {
  if (waWideRun || Date.now() < (await waGet("waWideAt", 0))) return "";
  waWideRun = true;
  let found = "";
  try {
    await chrome.storage.local.set({ waWideAt: Date.now() + 5 * 60000 });
    await waWait(Math.random() * WA_WIDE_JITTER_MS);
    const look = async (net, par, ms) => {
      let i = 1;
      await Promise.all(
        Array.from({ length: par }, async () => {
          while (!found && i < 255) {
            const p = await waPing("http://" + net + "." + i++ + ":" + WA_PORT, cfg.apiKey, ms);
            if (p && !found) found = (await use(p)) || found;
          }
        })
      );
      return found;
    };
    const res = [];
    let k = 0;
    const doors = [].concat(...WA_WIDE_NETS.map((n) => [n + ".1", n + ".254"]));
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        while (k < doors.length) {
          const d = doors[k++];
          res.push({ net: d.replace(/\.\d+$/, ""), r: await waKnock("http://" + d + "/", 900) });
        }
      })
    );
    const yes = Array.from(new Set(res.filter((x) => x.r === true).map((x) => x.net)));
    const no = Array.from(new Set(res.filter((x) => x.r === "no").map((x) => x.net)));
    const likely = (yes.length <= 4 ? yes : []).concat(no.length <= 3 ? no : []); // everything "answers" = the VPN answers for all: then it says nothing
    for (const n of Array.from(new Set(likely))) if (!(await look(n, 12, 1000))) continue; else break;
    if (!found) {
      const at = (Number(await waGet("waWideNo", 0)) || 0) % WA_WIDE_NETS.length;
      await look(WA_WIDE_NETS[at], 6, 900);
      await chrome.storage.local.set({ waWideNo: at + 1, waWideAt: Date.now() + (at + 1 >= WA_WIDE_NETS.length ? 30 : 5) * 60000 });
    }
    if (found) {
      await chrome.storage.local.set({ waWideNo: 0 });
      waDbg({}, "The WhatsApp program was found in the network " + found.replace(/^http:\/\//, "").replace(/\.\d+:\d+$/, ".x"));
    }
  } finally {
    waWideRun = false;
  }
  return found;
}
// One request to the laptop in charge; if it went off or stepped back, find the new one.
let waNoBaseAt = 0;
async function waCall(path, body) {
  const cfg = await getConfig();
  for (let attempt = 0; attempt < 2; attempt++) {
    const base = await waBase();
    if (!base) {
      if (Date.now() - (waNoBaseAt || 0) > 10 * 60000) {
        waNoBaseAt = Date.now();
        waDbg({ noBaseAt: waNoBaseAt }, "The WhatsApp program was not found on this network");
      }
      return null;
    }
    try {
      const init = { headers: { "X-API-Key": cfg.apiKey }, cache: "no-store", signal: AbortSignal.timeout(8000) };
      if (body) {
        init.method = "POST";
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      const r = await fetch(base + path, init);
      if (r.ok) {
        await chrome.storage.local.set({ waOkAt: Date.now() });
        return await r.json();
      }
    } catch (e) {
      /* that laptop is off */
    }
    await chrome.storage.local.remove("waUrl");
  }
  return null;
}

// ---------- which product, and the price on its ad ----------
// The price is only ever taken from this customer's own chat: never looked up by the ad's name, never guessed.
let waTabs = Promise.resolve(); // one temporary tab at a time in this profile (reading or sending)
const waTab = (fn, ms) => {
  const run = () => waWithin(ms || 150000, fn(), { ok: false, reason: "tab", detail: "timeout" });
  const p = waTabs.then(run, run);
  waTabs = p.catch(() => {});
  return p;
};
const waKva = (t) => {
  const m = /(\d{1,2}(?:\.\d)?)\s*-?\s*k\s*v\s*a/i.exec(String(t || ""));
  return m ? m[1] + "kVA" : "";
};
// ---------- 6.6.3: nothing is put in front of somebody who is working ----------
// Somebody is using this Chrome profile right now when one of its windows has the focus and the page in front of them was touched in the last
// minute or holds typed text (or is a page that cannot tell: then the focus alone counts). In that case no temporary Messenger tab is put in front,
// and our own tab never pulls them back to a tab they have already left.
const WA_HERE_IDLE_MS = 60 * 1000; // reading and looking around: somebody who touched the page in the last minute is working
const WA_PAUSE_MS = 15 * 1000; // a reply to send waits only for a pause of this length (and for no typed text)
const WA_SEND_WAIT_MS = 2 * 60 * 1000; // ... and for at most this long
async function waUserHere(idleLimit) {
  try {
    const wins = await chrome.windows.getAll({ windowTypes: ["normal"] });
    const w = wins.find((x) => x.focused && x.state !== "minimized");
    if (!w) return false; // no window of this profile has the focus: they are in another program or another Chrome profile
    const front = (await chrome.tabs.query({ active: true, windowId: w.id }))[0];
    if (!front) return true;
    if (isFbUrl(front.url)) {
      const u = await mmTabUse(front.id);
      if (u.known) return !!u.draft || u.idleMs === null || u.idleMs < (idleLimit || WA_HERE_IDLE_MS);
    }
    return true;
  } catch (e) {
    return false;
  }
}
// 6.6.17: a tab may be put in FRONT for a look (price, Messenger) only when somebody is surely away: a window of this profile has the focus (so Chrome is the
// program in front, and this profile is the one that was used last) and the page in front has not been touched for 10 minutes and holds no typed text.
// The extension of a profile cannot see the other profiles, so "no window of mine has the focus" does NOT mean nobody is working: they may be in another ID.
const WA_AWAY_MS = 10 * 60 * 1000;
async function waAway() {
  try {
    const wins = await chrome.windows.getAll({ windowTypes: ["normal"] });
    const w = wins.find((x) => x.focused && x.state !== "minimized");
    if (!w) return false; // may be working in another ID or another program: never in front
    const front = (await chrome.tabs.query({ active: true, windowId: w.id }))[0];
    if (!front) return false;
    if (!isFbUrl(front.url)) return false;
    const u = await mmTabUse(front.id);
    return !!(u.known && !u.draft && u.idleMs !== null && u.idleMs >= WA_AWAY_MS);
  } catch (e) {
    return false;
  }
}
// waits (at most maxMs) until nobody is working in this profile; true = it is quiet now, false = somebody is still there
async function waQuietWait(maxMs) {
  const end = Date.now() + maxMs;
  for (;;) {
    if (!(await waUserHere(WA_PAUSE_MS))) return true;
    if (Date.now() >= end) return false;
    await waWait(4000);
  }
}
// closes our temporary tab. The tab that was in front before is put back only when OUR tab was still in front when it went:
// somebody who has moved on to another tab in the meantime stays where they are.
async function waCloseTab(tab, before) {
  let front = false;
  try {
    const c = await chrome.tabs.get(tab.id);
    front = !!(c && c.active);
  } catch (e) {
    front = false;
  }
  // 6.6.20: Chrome sometimes refuses ("Tabs cannot be edited right now", e.g. while somebody drags a tab): try again a few times; a tab that
  // still stays is written down (waOwn) and the minute look (waOwnClean) closes it later.
  let removed = false;
  for (let i = 0; i < 4 && !removed; i++) {
    try {
      await chrome.tabs.remove(tab.id);
      removed = true;
    } catch (e) {
      try {
        await chrome.tabs.get(tab.id);
      } catch (e2) {
        removed = true; // it is gone already
        break;
      }
      await waWait(1200);
    }
  }
  if (removed) await waOwnDel(tab.id);
  waBusy.delete(tab.id);
  if (removed && front && before) await chrome.tabs.update(before.id, { active: true }).catch(() => {});
}

// ---------- 6.6.20: every tab the extension opens for itself is written down, so none is ever forgotten ----------
// (reading Messenger, looking up a price, typing a reply). If the work stops in the middle (Chrome stopped the extension's worker, the
// extension was reloaded, Chrome refused to close the tab) the tab used to stay open: four or five forgotten Messenger tabs in one profile
// made the net and the laptop slow. Now the list is read when the extension starts and every minute, and forgotten tabs are closed.
const WA_OWN_KEY = "waOwn";
const WA_OWN_URL = /^https:\/\/(?:(?:www|web|m)\.facebook\.com\/(?:messages|marketplace)\/|(?:www\.)?messenger\.com\/)/i;
const WA_OWN_MAX_AGE_MS = 3 * 3600e3; // an older note is dropped without closing anything (tab numbers start again after Chrome was restarted)
let waOwnCleaning = false;
async function waOwnAdd(tab) {
  try {
    if (!tab || tab.id === undefined) return;
    await waLocked(async () => {
      const own = await waGet(WA_OWN_KEY, {});
      const now = Date.now();
      for (const k of Object.keys(own)) if (now - ((own[k] && own[k].at) || 0) > WA_OWN_MAX_AGE_MS) delete own[k];
      own[tab.id] = { at: now };
      await chrome.storage.local.set({ [WA_OWN_KEY]: own });
    });
  } catch (e) {
    /* never stops the work */
  }
}
async function waOwnDel(id) {
  try {
    await waLocked(async () => {
      const own = await waGet(WA_OWN_KEY, {});
      if (own[id] !== undefined) {
        delete own[id];
        await chrome.storage.local.set({ [WA_OWN_KEY]: own });
      }
    });
  } catch (e) {
    /* never stops the work */
  }
}
async function waOwnStat(what) {
  try {
    const d = new Date().toISOString().slice(0, 10);
    const s = await chrome.storage.local.get(["waOwnStats"]);
    const st = s.waOwnStats && s.waOwnStats.d === d ? s.waOwnStats : { d: d, own: 0, spare: 0 };
    st[what] = Math.min(1000000, (st[what] || 0) + 1);
    await chrome.storage.local.set({ waOwnStats: st });
  } catch (e) {
    /* a counter only */
  }
}
// Closes the tabs on the list that no running job is using. minAgeMs: a note must be at least this old (a job that is just starting is left alone).
async function waOwnClean(minAgeMs) {
  if (waOwnCleaning) return 0;
  waOwnCleaning = true;
  let closed = 0;
  try {
    const own = await waGet(WA_OWN_KEY, {});
    const now = Date.now();
    const minAge = minAgeMs === undefined ? 20000 : minAgeMs;
    for (const key of Object.keys(own)) {
      const id = Number(key);
      const rec = own[key] || {};
      if (waBusy.has(id)) continue; // this very worker is using it right now
      if (now - (rec.at || 0) < minAge) continue;
      if (now - (rec.at || 0) > WA_OWN_MAX_AGE_MS) {
        await waOwnDel(id);
        continue;
      }
      let t = null;
      try {
        t = await chrome.tabs.get(id);
      } catch (e) {
        await waOwnDel(id); // already gone
        continue;
      }
      if (!t || !WA_OWN_URL.test(t.url || t.pendingUrl || "")) {
        await waOwnDel(id); // the person went on with it (another page): it is not ours any more
        continue;
      }
      try {
        const w = await chrome.windows.get(t.windowId);
        if (t.active && w.focused && w.state !== "minimized") continue; // somebody is looking at it: later
      } catch (e) {
        /* window gone */
      }
      const u = await mmTabUse(id);
      if (u.known && (u.draft || (u.idleMs !== null && u.idleMs < 30000))) continue; // somebody has started to use it: later
      let gone = false;
      for (let i = 0; i < 3 && !gone; i++) {
        try {
          await chrome.tabs.remove(id);
          gone = true;
        } catch (e) {
          try {
            await chrome.tabs.get(id);
          } catch (e2) {
            gone = true;
            break;
          }
          await waWait(1200);
        }
      }
      if (gone) {
        await waOwnDel(id);
        closed++;
        await waOwnStat("own");
      }
    }
  } catch (e) {
    /* never stops the extension */
  } finally {
    waOwnCleaning = false;
  }
  return closed;
}

// Forgotten Messenger tabs that older versions left behind are not on the list. When a profile has two or more Messenger tabs, the one used last
// stays and every other one that nobody has touched for 30 minutes (no typed text, not in front, not pinned, no sound) is closed.
const WA_SPARE_IDLE_MS = 30 * 60 * 1000;
const WA_SPARE_URL = ["https://www.facebook.com/messages/*", "https://web.facebook.com/messages/*", "https://www.messenger.com/*"];
let waSpareAt = 0;
async function waSpareMessenger(force) {
  if (!force && Date.now() - waSpareAt < 10 * 60 * 1000) return 0;
  waSpareAt = Date.now();
  let closed = 0;
  try {
    const s = await chrome.storage.local.get(["waCloseSpare"]);
    if (s.waCloseSpare === false) return 0;
    const tabs = (await chrome.tabs.query({ url: WA_SPARE_URL })).filter((t) => !waBusy.has(t.id));
    if (tabs.length < 2) return 0;
    const use = new Map();
    for (const t of tabs) use.set(t.id, await mmTabUse(t.id));
    // the tab that stays: the one touched last (a page that does not answer counts as the oldest)
    let keep = tabs[0];
    const idle = (t) => (use.get(t.id).known && use.get(t.id).idleMs !== null ? use.get(t.id).idleMs : Infinity);
    for (const t of tabs) if (idle(t) < idle(keep)) keep = t;
    for (const t of tabs) {
      if (t.id === keep.id || t.pinned || t.audible) continue;
      const u = use.get(t.id);
      if (!u.known || u.draft || u.idleMs === null || u.idleMs < WA_SPARE_IDLE_MS) continue;
      try {
        const w = await chrome.windows.get(t.windowId);
        if (t.active && w.focused && w.state !== "minimized") continue;
      } catch (e) {
        /* window gone */
      }
      try {
        await chrome.tabs.remove(t.id);
        closed++;
        await waOwnStat("spare");
      } catch (e) {
        /* the next look tries again */
      }
    }
  } catch (e) {
    /* never stops the extension */
  }
  return closed;
}
// a new run of the worker means that whatever the old run was doing has stopped: its tabs are closed shortly after the start
setTimeout(() => waOwnClean(0).catch(() => {}), 4000);
setTimeout(() => waSpareMessenger(true).catch(() => {}), 45000);
// how the price lookups went today, for the status page: bg = found quietly in the background, front = needed the front pass,
// none = not found, skip = the front pass was not made because somebody was working in this profile
async function waPriceStat(kind) {
  try {
    const d = new Date().toISOString().slice(0, 10);
    const s = await chrome.storage.local.get(["waPriceStats"]);
    const st = s.waPriceStats && s.waPriceStats.d === d ? s.waPriceStats : { d: d };
    st[kind] = (st[kind] || 0) + 1;
    await chrome.storage.local.set({ waPriceStats: st });
  } catch (e) {
    /* optional */
  }
}
// open the customer's chat and read the listing on top of it
// 6.8.0: the chat's own address first, then the plain Messenger list (the customer is picked from it); a page that is "not available" is given up at once
async function waReadChat(x) {
  const fbTabs = await chrome.tabs.query({ url: FB_URLS });
  if (!fbTabs.length) return null;
  const windowId = fbTabs[0].windowId;
  let out = null;
  let skipped = false;
  let foundAt = "";
  let last = null; // what the last page that did not show the chat looked like
  const addrs = Array.from(new Set([x.url, "https://www.facebook.com/messages/t/"].filter(Boolean)));
  // quietly in the background first; in front only if that showed no price
  for (const active of [false, true]) {
    if (active && !(await waAway())) {
      skipped = true; // somebody may be working (here or in another ID): nothing is put in front of them (the price stays unknown)
      break;
    }
    for (const url of addrs) {
      const before = (await chrome.tabs.query({ active: true, windowId: windowId }))[0];
      let tab = null;
      try {
        await waOwnClean(0); // forgotten tabs of an earlier run first: never a pile of them
        tab = await chrome.tabs.create({ url: url, active: active, windowId: windowId });
        waBusy.add(tab.id);
        await waOwnAdd(tab);
        await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
        out = await waAsk(tab.id, { type: "waRead", job: { name: x.name, url: x.url, item: x.item }, direct: !!x.url && url === x.url });
      } catch (e) {
        out = null;
      } finally {
        if (tab) await waCloseTab(tab, active ? before : null);
      }
      if (out && out.reason && !out.price) last = out;
      // another address only when the chat itself could not be opened (not found / not on screen / the tab did not answer)
      if (!out || !(out.reason === "nochat" || out.reason === "notfound" || out.reason === "tab")) break;
      if (out && out.price) break;
    }
    if (out && out.price) foundAt = active ? "front" : "bg";
    if (out && (out.price || out.reason === "samename" || out.reason === "login" || out.reason === "yield")) break;
  }
  if (!(out && out.reason === "yield")) await waPriceStat(foundAt || (skipped ? "skip" : "none"));
  if (!foundAt && last && last.reason !== "yield") waDbg({}, "Price not read: " + last.reason + (last.detail ? " (" + String(last.detail).slice(0, 110) + ")" : "")).catch(() => {});
  return out;
}
// is there a laptop that can put it on WhatsApp right now?
async function waReady() {
  const cfg = await getConfig();
  for (let attempt = 0; attempt < 2; attempt++) {
    const base = await waBase();
    if (!base) return false;
    const p = await waPing(base, cfg.apiKey);
    if (p && p.active) return true;
    await chrome.storage.local.remove("waUrl");
  }
  return false;
}
// fill in title and price for waiting messages (once each, remembered)
async function waLook(items) {
  const extra = [];
  for (const x of items.slice()) {
    if (x.looked || x.price) continue;
    const r = x.name ? await waTab(() => waReadChat(x), 120000) : null;
    if (r && r.reason === "yield") throw new Error("yield"); // a reply is waiting: reading starts again later
    x.price = (r && r.price) || 0;
    x.item = x.item || (r && r.item) || "";
    x.looked = true;
    await waLocked(async () => {
      const now = await waGet("waOutbox", []);
      now.forEach((y) => {
        if (y.at === x.at && y.name === x.name && y.text === x.text) Object.assign(y, { price: x.price, item: x.item, looked: true });
      });
      const known = await waGet("waKnown", {});
      const more = r && Array.isArray(r.said) && !x.again ? waFillMissing(known, x, r.said, r.saidAt) : [];
      if (x.w) now.forEach((y) => y.at === x.at && y.name === x.name && y.text === x.text && (y.w = x.w));
      if (more.length) {
        now.forEach((y) => y.at === x.at && y.name === x.name && y.text === x.text && (y.n = x.n));
        extra.push(...more);
        await chrome.storage.local.set({ waKnown: known });
      }
      await chrome.storage.local.set({ waOutbox: now.concat(more) });
    });
  }
  return extra;
}
// 6.6.19: the ID number of this Chrome profile (the number chosen in the Ads Library settings, 1 ... 25 on this laptop) goes with every customer
// message, so the owner sees on WhatsApp which ID it came from. 0 = not chosen yet (then nothing is added). Can be switched off on the status page.
async function waIdNo() {
  try {
    const s = await chrome.storage.local.get(["waShowId", "waIdSeen"]);
    const st = await libLoad();
    const n0 = Math.round(Number(st && st.settings && st.settings.idNo));
    const n = n0 >= 1 && n0 <= 999 ? n0 : 0;
    if ((s.waIdSeen || 0) !== n) await chrome.storage.local.set({ waIdSeen: n }); // only for the status page
    if (s.waShowId === false) return 0;
    return n;
  } catch (e) {
    return 0;
  }
}
const waIdTag = (n) => (n > 0 ? "*ID " + n + "* \u00b7 " : "");
const waLine = (x) =>
  x.again
    ? "*Reminder*" + (x.n > 1 ? " \u00b7 *" + x.n + " messages waiting*" : "")
    : (x.n > 1 ? "*Message " + x.n + " of this chat* \u00b7 " : "") +
  (x.price ? "*\u00a3" + x.price + "*" : "*price pata nahi*") + (waKva(x.item) ? " \u00b7 *" + waKva(x.item) + "*" : "") + " \u00b7 " + (x.item || "product pata nahi");

// ---------- customer message -> outbox -> laptop in charge ----------
const waStrip = (s) => String(s || "").replace(/\s*[\u00b7\u2022]\s*[^\u00b7\u2022]{1,14}$/, "").trim();
function waNote(msg) {
  // our own temporary tabs only show chats we already know about
  if (msg.ownTab) msg = Object.assign({}, msg, { chats: (msg.chats || []).filter((c) => c && c.you), count: 0 });
  return waLocked(async () => {
    await waMpLearn(msg.chats);
    const mpKeys = await waMpKeys();
    const mpDrop = new Set(); // 6.6.23: chats that are not Marketplace chats: whatever was remembered or waiting for them is dropped too
    if (await waMpOnly()) (msg.chats || []).forEach((c) => c && !c.you && !waIsMp(c) && !mpKeys.has(waKey(c)) && waKey(c) && mpDrop.add(waKey(c)));
    msg = Object.assign({}, msg, { chats: await waNoGroups(msg.chats, mpKeys) }); // 6.4.6: no group chats
    msg.rows = (msg.rows || []).filter((r) => !(r && waIsIgnored(r.name))); // 6.6.7: nor chats on the owner's list (no reminders for them either)
    const known = await waGet("waKnown", {}); // customer -> { t: last text seen, at }
    const outbox = await waGet("waOutbox", []);
    const replied = new Set(await waGet("waReplied", []));
    const now = Date.now();
    let dirty = false;
    // a name that was put on the list later: what was remembered or waiting for it is dropped
    Object.keys(known).forEach((k) => {
      const e = known[k];
      if (waIsIgnored((e && e.nm) || k)) {
        delete known[k];
        dirty = true;
      }
    });
    for (let i = outbox.length - 1; i >= 0; i--)
      if (outbox[i] && waIsIgnored(outbox[i].name)) {
        outbox.splice(i, 1);
        dirty = true;
      }
    mpDrop.forEach((k) => {
      if (known[k]) {
        delete known[k];
        dirty = true;
      }
      for (let i = outbox.length - 1; i >= 0; i--)
        if (outbox[i] && (outbox[i].chat === k || String(outbox[i].name || "").toLowerCase() === k)) {
          outbox.splice(i, 1);
          dirty = true;
        }
    });
    const mine = (msg.rows || []).concat(msg.chats || []).filter((r) => r && r.you && r.name);
    mine.forEach((r) => {
      const k = waChatKey(known, r);
      if (known[k] && known[k].t) {
        const o = known[k];
        known[k] = Object.assign({ t: "", at: now }, o.u ? { u: o.u, nm: o.nm || String(r.name), it: o.it || "" } : {}, o.mp ? { mp: 1 } : {}); // the chat stays known: his next message belongs to it
        replied.add(k === String(r.name).trim().toLowerCase() ? String(r.name) : String(r.name) + "\u0001" + k);
        dirty = true;
      }
    });
    const fresh = []; // what goes to WhatsApp from this look
    (msg.chats || []).forEach((c) => {
      if (!c || c.you) return;
      const text = waStrip(c.text);
      const name = String(c.name || "").trim();
      if (!text || (!name && !c.url)) return;
      const k = waChatKey(known, c);
      const old = known[k];
      // 6.6.23: the same words (see waSameText) stay "the same" for 12 hours; for a chat the owner skipped in WhatsApp, for 48 hours (or until the customer writes something else)
      const same = !!old && waSameText(old.t, text) && (now - old.at < 12 * 3600e3 || (!!old.sk && now - old.sk < 48 * 3600e3));
      // an unread row is always a message; an open or older chat only when there is something unread,
      // or when the words changed since we last looked
      const isNew = c.src === "unread" || Number(msg.count) > 0 || (!!old && !waSameText(old.t, text));
      const relay = !same && isNew;
      // 6.6.21: one chat = one customer. While an earlier message of this customer is still unanswered, the next one is "message 2 of this chat"
      // (and 3, 4 ...): it goes to WhatsApp at once as before, but it says so, and every waiting reminder of this chat is dropped (the next reminder
      // is ONE for the whole chat and lists all the unanswered messages).
      const open = !!(old && old.rel && old.t);
      const msgs = relay ? (open ? (old.msgs && old.msgs.length ? old.msgs : [old.t]).concat(text.slice(0, 300)).slice(-6) : [text.slice(0, 300)]) : [];
      const cnt = relay ? (open ? (Number(old.cnt) || 1) + 1 : 1) : 0;
      if (relay) {
        for (let i = outbox.length - 1; i >= 0; i--) if (outbox[i] && outbox[i].again && outbox[i].chat === k) outbox.splice(i, 1);
        fresh.push({ name: name, text: text, item: c.item || "", price: c.price || 0, url: c.url || (old && old.u) || "", at: now, chat: k, n: cnt, ago: Number.isFinite(c.ago) ? c.ago : undefined });
        dirty = true;
      }
      if (same && c.url && !old.u && old.it && old.it === c.item) {
        old.u = c.url; // 6.9.2: the address was not known when the message was first seen
        dirty = true;
      }
      if (!same) {
        const snt = old ? (old.snt || []).concat(old.msgs || [], old.t && !old.snt ? [old.t] : []) : [];
        known[k] = { t: text, at: now, rel: relay ? 1 : 0, nm: name, u: c.url || (old && old.u) || "", it: c.item || (old && old.it) || "", mp: waIsMp(c) || (old && old.mp === 1) ? 1 : 0 };
        if (relay) Object.assign(known[k], { msgs: msgs, cnt: cnt });
        if (snt.length || relay) known[k].snt = Array.from(new Set(snt.concat(relay ? [text.slice(0, 300)] : []))).slice(-14);
        dirty = true;
        const x = relay ? fresh[fresh.length - 1] : null;
        if (x && Array.isArray(c.said)) fresh.push(...waFillMissing(known, x, c.said, c.saidAt)); // the chat is open on the page: all he wrote is there
      }
    });
    fresh.sort((a, b) => a.at - b.at).forEach((x) => outbox.push(x));
    // Not answered yet (the customer's message is still the last one in that chat): the owner gets it again
    // every 5 minutes, every 30 minutes after the first hour. Whether Facebook shows it as read does not matter.
    if (!msg.ownTab) {
      const live = new Set((msg.rows || []).concat(msg.chats || []).filter((r) => r && !r.you && r.name).map((r) => waChatKey(known, r)));
      Object.keys(known).forEach((k) => {
        const e = known[k];
        if (!e || !e.rel || !e.t || now - e.at > 12 * 3600e3 || !live.has(k)) return;
        if (now - (e.rem || e.at) < ((e.n || 0) < 12 ? 270000 : 1740000)) return;
        // 6.6.21: ONE reminder for the whole chat: all the unanswered messages of this customer in one text (an older reminder that is still waiting is replaced)
        const list = e.msgs && e.msgs.length ? e.msgs : [e.t];
        for (let i = outbox.length - 1; i >= 0; i--) if (outbox[i] && outbox[i].again && outbox[i].chat === k) outbox.splice(i, 1);
        outbox.push({ name: e.nm || k, text: list.length > 1 ? list.map((t, i) => i + 1 + ". " + t).join("\n") : e.t, texts: list, item: "", price: 0, url: e.u || "", at: now, again: true, looked: true, chat: k, n: Number(e.cnt) || list.length });
        known[k] = Object.assign({}, e, { rem: now, n: (e.n || 0) + 1 });
        dirty = true;
      });
    }
    if (!dirty) return;
    const keys = Object.keys(known).sort((a, b) => known[a].at - known[b].at);
    keys.slice(0, Math.max(0, keys.length - 400)).forEach((k) => delete known[k]);
    await chrome.storage.local.set({ waKnown: known, waOutbox: outbox.filter((x) => now - x.at < WA_KEEP_MS).slice(-300), waReplied: Array.from(replied).slice(-100) });
  }).then(waFlush);
}
// 6.6.23: "Skip" in the WhatsApp program. The program sends back, in the answer to /wa/jobs (and /wa/msg), a list "skips": [{ chat, name, at }]
// (chat / name / at exactly as the program got them in the message). That chat is not repeated any more: no more reminders, a waiting reminder or
// message of it is dropped, the same words are not sent again (not after 12 hours, not after the internet came back). The customer's NEXT message
// (other words) comes as usual. A skip for an older message than the one now waiting is ignored. Can be repeated any number of times.
async function waApplySkips(list) {
  if (!Array.isArray(list) || !list.length || !(await waSkipOn())) return 0;
  let n = 0;
  let last = "";
  await waLocked(async () => {
    const known = await waGet("waKnown", {});
    const outbox = await waGet("waOutbox", []);
    const done = await waGet("waSkipDone", {}); // chat -> when a skip was applied (a skip without "at" is only ever applied once per message)
    const now = Date.now();
    let dirty = false;
    for (const s of list) {
      if (!s || typeof s !== "object") continue;
      const nm = String(s.name || "").trim().toLowerCase();
      let k = String(s.chat || "").trim().toLowerCase();
      if (!k || !known[k]) k = nm && known[nm] ? nm : Object.keys(known).find((x) => nm && known[x] && String(known[x].nm || "").trim().toLowerCase() === nm) || "";
      const e = k ? known[k] : null;
      if (!e) continue;
      const at = Number(s.at) || 0;
      if (at && at + 1000 < Number(e.at || 0)) continue; // the customer wrote again after the skipped message: that one is still waiting
      if (!at && done[k] && Number(e.at || 0) > done[k]) continue; // no "at" and the customer wrote AFTER that skip: this is the program repeating the old skip
      let changed = false;
      for (let i = outbox.length - 1; i >= 0; i--) {
        const x = outbox[i];
        if (x && (x.chat === k || String(x.name || "").trim().toLowerCase() === nm) && (x.again || (at && Number(x.at) <= at))) {
          outbox.splice(i, 1);
          changed = true;
        }
      }
      if (e.rel || !e.sk) {
        known[k] = Object.assign({}, e, { rel: 0, sk: now, msgs: [], cnt: 0 });
        changed = true;
      }
      if (changed) {
        n++;
        last = String(e.nm || k).slice(0, 40);
        done[k] = now;
        dirty = true;
      }
    }
    if (dirty) {
      const ks = Object.keys(done).sort((a, b) => done[a] - done[b]);
      ks.slice(0, Math.max(0, ks.length - 200)).forEach((x) => delete done[x]);
      await chrome.storage.local.set({ waKnown: known, waOutbox: outbox, waSkipDone: done });
    }
  });
  if (n) {
    waDbg({ skipAt: Date.now() }, "Skipped in WhatsApp: " + (n === 1 ? last : n + " chats") + " (no more reminders for it)");
    try {
      const d = new Date().toISOString().slice(0, 10);
      const s = await chrome.storage.local.get("waSkipStats");
      const st = s.waSkipStats && s.waSkipStats.d === d ? s.waSkipStats : { d: d, n: 0 };
      st.n = Math.min(1000000, st.n + n);
      await chrome.storage.local.set({ waSkipStats: st });
    } catch (e) {
      /* a counter only */
    }
  }
  return n;
}
const WA_REM_STALE_MS = 10 * 60 * 1000;
const WA_KEEP_MS = 48 * 3600e3; // 6.9.9: a customer's message waits this long for the WhatsApp program (all its laptops may be off overnight); it was 6 hours
const WA_PART = 3; // 6.9.9: the customers go to WhatsApp a few at a time: the first ones do not wait until the price of the last one has been read
let waFlushing = null;
let waFlushAt = 0;
function waFlush() {
  if (waFlushing && Date.now() - waFlushAt > 180000) {
    waFlushing = null; // it has been stuck for 3 minutes: start again
    waDbg({}, "Reading customer chats was stuck for 3 minutes; started again");
  }
  if (!waFlushing) {
    waFlushAt = Date.now();
    const p = waFlushNow().finally(() => {
      if (waFlushing === p) waFlushing = null;
    });
    waFlushing = p;
  }
  return waFlushing;
}
// what happened to the replies we sent goes back to the program first, on its own
let waResFlushing = null;
function waFlushResults() {
  if (!waResFlushing) waResFlushing = waFlushResultsNow().finally(() => (waResFlushing = null));
  return waWithin(30000, waResFlushing, null);
}
async function waFlushResultsNow() {
  const results = await waGet("waResults", []);
  for (const res of results) {
    const r = await waCall("/wa/result", res);
    if (!r || !r.ok) break;
    await waLocked(async () => chrome.storage.local.set({ waResults: (await waGet("waResults", [])).filter((x) => x.id !== res.id) }));
  }
}
async function waFlushNow() {
  await waFlushResults();
  await waIgnoreLoad();
  let items = await waGet("waOutbox", []);
  if (items.some((x) => x && waIsIgnored(x.name))) {
    // 6.6.7: something for a chat that is on the owner's list is waiting (put on the list after it was noted): it is thrown away, not sent
    await waLocked(async () => {
      const now = await waGet("waOutbox", []);
      await chrome.storage.local.set({ waOutbox: now.filter((x) => !(x && waIsIgnored(x.name))) });
    });
    items = items.filter((x) => !(x && waIsIgnored(x.name)));
  }
  // 6.6.23: a REMINDER that waited more than 10 minutes (the program or the internet was away) is not sent late: the next round makes a fresh one if the chat still waits.
  // (A customer's message is never dropped like this: it always goes, however late.)
  if (items.some((x) => x && x.again && Date.now() - x.at > WA_REM_STALE_MS)) {
    await waLocked(async () => {
      const now = await waGet("waOutbox", []);
      await chrome.storage.local.set({ waOutbox: now.filter((x) => !(x && x.again && Date.now() - x.at > WA_REM_STALE_MS)) });
    });
    items = items.filter((x) => !(x && x.again && Date.now() - x.at > WA_REM_STALE_MS));
  }
  const waiting = items;
  for (let round = 0; round < 120; round++) {
  waFlushAt = Date.now(); // still going on
  if (round) items = (await waGet("waOutbox", [])).filter((x) => x && !waIsIgnored(x.name));
  items = items.slice().sort((a, b) => a.at - b.at).slice(0, WA_PART);
  const replied = await waGet("waReplied", []);
  const alerts = await waGet("waAlerts", []);
  if (!(items.length || replied.length || alerts.length)) return;
  {
    if (items.length) {
      if (!(await waReady())) return; // keep them: nothing is opened while they cannot be delivered
      const more = await waLook(items);
      items = items.concat(more || []).sort((a, b) => a.at - b.at);
    }
    await waTold(items);
    const id = await identity();
    const idNo = await waIdNo();
    // 6.6.23: "id" never changes for one message / reminder: the program can recognise one it already has (a retry after the internet came back)
    const off = items.length ? await waClockOff() : 0;
    const out = items.map((x) => Object.assign({}, x, x.again ? {} : waSentOf(x, off), { text: noMark(x.text, x.name) }, x.texts ? { texts: x.texts.map((t) => noMark(t, x.name)) } : {}, { id: String(x.chat || x.name || "").toLowerCase() + "|" + x.at + "|" + (x.again ? "r" : "m"), item: waIdTag(idNo) + waLine(x), idNo: idNo }));
    const r = await waCall("/wa/msg", { installId: id.installId, laptop: id.laptop, profile: id.profile, idNo: idNo, items: out, replied: Array.from(new Set(replied.map((n) => String(n).split("\u0001")[0]))), repliedChats: replied.map((n) => ({ name: String(n).split("\u0001")[0], chat: String(n).split("\u0001")[1] || String(n).trim().toLowerCase() })), alerts: alerts });
    if (!r || !r.ok) return; // everything is kept for the next try
    if (r && r.ok && Array.isArray(r.skips) && r.skips.length) await waApplySkips(r.skips).catch(() => {});
    if (r && r.ok) {
      if (items.length) waDbg({ msgAt: Date.now() }, "Reported " + items.length + " customer message" + (items.length === 1 ? "" : "s") + " to the program");
      await waLocked(async () => {
        const now = await waGet("waOutbox", []);
        const names = await waGet("waReplied", []);
        await chrome.storage.local.set({
          waOutbox: now.filter((x) => !items.some((y) => y.at === x.at && y.name === x.name && y.text === x.text)),
          waReplied: names.filter((n) => replied.indexOf(n) === -1),
          waAlerts: (await waGet("waAlerts", [])).filter((a) => !alerts.some((b) => b.id === a.id))
        });
      });
    }
  }
  }
}

// ---------- the page of this profile shows no chat list (home, Marketplace dashboard, ...): look into Messenger in our own tab ----------
async function waSweepRead() {
  const fbTabs = await chrome.tabs.query({ url: FB_URLS });
  if (!fbTabs.length) return null;
  const windowId = fbTabs[0].windowId;
  const since = Date.now();
  let out = null;
  for (const active of [false, true]) {
    if (active && !(await waAway())) break; // somebody may be working (here or in another ID): nothing is put in front of them (looked at again at the next sweep)
    const before = active ? (await chrome.tabs.query({ active: true, windowId: windowId }))[0] : null;
    let tab = null;
    let empty = 0;
    try {
      await waOwnClean(0);
      tab = await chrome.tabs.create({ url: "https://www.facebook.com/messages/t/", active: active, windowId: windowId });
      waBusy.add(tab.id);
      await waOwnAdd(tab);
      await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
      // the list needs a few seconds to fill
      for (let i = 0; i < 14 && !out; i++) {
        if (waYieldAt > since) return { reason: "yield" };
        await waWait(i ? 2000 : 3500);
        const t = await waWithin(5000, chrome.tabs.get(tab.id), null);
        if (!t) break;
        if (t.status !== "complete") continue;
        // 6.9.9: the customers are in the Marketplace folder: the page opens it and reads it
        let f = await waReadWithin(50000, chrome.tabs.sendMessage(tab.id, { type: "waFolder" }), since).catch(() => null);
        if (waYieldAt > since) return { reason: "yield" };
        if (f && f.type === "folder") {
          if (f.state === "stuck" && f.href) {
            // the row does not react to a press: the folder's own address is opened in the same tab
            const first = f;
            await chrome.tabs.update(tab.id, { url: f.href });
            await waWait(4000);
            for (let n = 0; n < 8; n++) {
              const u = await waWithin(5000, chrome.tabs.get(tab.id), null);
              if (!u || u.status === "complete") break;
              await waWait(1500);
            }
            f = await waReadWithin(30000, chrome.tabs.sendMessage(tab.id, { type: "waFolder", inside: true }), since).catch(() => null);
            if (waYieldAt > since) return { reason: "yield" };
            f = f && f.state === "open" ? Object.assign(f, { chats: f.chats.concat(first.chats), rows: f.rows.concat(first.rows), mkUnread: first.mkUnread, anyUnread: f.anyUnread || first.anyUnread }) : first;
          }
          if (f.state === "login") return { reason: "login" };
          if (f.rows.length || f.state === "stuck") {
            out = f;
            break;
          }
          if (++empty >= 2) break; // the page shows nothing at all: not again and again
          continue;
        }
        const info = await waWithin(8000, chrome.tabs.sendMessage(tab.id, { type: "collect" }), null);
        if (info && ((info.rows && info.rows.length) || (info.chats && info.chats.length))) out = info;
      }
    } catch (e) {
      out = null;
    } finally {
      if (tab) await waCloseTab(tab, before);
    }
    if (out) break;
  }
  return out;
}
// is a message that went to WhatsApp still waiting for its answer?
async function waPending() {
  const known = await waGet("waKnown", {});
  return Object.values(known).some((e) => e && e.rel && e.t && Date.now() - e.at < 12 * 3600e3);
}
// 6.6.26: the number in the Facebook tab title counts notifications as well as messages. A number that a look into Messenger has already covered ("nothing unread", or the
// unread chats were taken) is remembered on the disk (Chrome closed, extension updated: still remembered), and Messenger is opened again only when the number goes ABOVE it.
// The number goes down when notifications are cleared (the remembered number follows it down), and a number that stays the same for 12 hours is looked at once more as a safety net.
const WA_LOOK_SAFETY_MS = 12 * 3600e3;
// 6.6.27: when the top bar of the page says "no message", one look in 24 hours is kept only as a safety net
const WA_QUIET_SAFETY_MS = 24 * 3600e3;
// the number in the title and the numbers on the icons are drawn by Facebook a moment apart: before a number that the bell does not explain is called a message, the page is read once more
let WA_BAR_RETRY_MS = 4000;
async function waLookedGet() {
  try {
    const s = await chrome.storage.local.get(["waLookN", "waLookAt", "waLookMsg"]);
    return { n: Math.max(0, Number(s.waLookN) || 0), at: Number(s.waLookAt) || 0, msg: Number.isFinite(s.waLookMsg) ? s.waLookMsg : -1 };
  } catch (e) {
    return { n: 0, at: 0, msg: -1 };
  }
}
// msg = the number on the Messenger icon at that look (6.6.28; null/undefined when the page could not be read)
async function waLookedNote(n, msg) {
  try {
    await chrome.storage.local.set({ waLookN: Math.max(0, Math.floor(Number(n) || 0)), waLookAt: Date.now(), waLookMsg: typeof msg === "number" ? Math.max(0, Math.floor(msg)) : -1 });
  } catch (e) {
    /* only a memory */
  }
}
// the messages were read (the icon shows fewer): the remembered icon number follows it down, so the next new message is "above" it again
async function waLookedLowerMsg(msg) {
  try {
    if (typeof msg !== "number") return;
    const l = await waLookedGet();
    if (msg < l.msg) await chrome.storage.local.set({ waLookMsg: Math.max(0, Math.floor(msg)) });
  } catch (e) {
    /* only a memory */
  }
}
// what the top bar showed on the Messenger icon the last time it was read (all Facebook tabs of this profile are the same account)
let waBarMsgSeen = { msg: null, at: 0 };
function waBarSeen(msg) {
  waBarMsgSeen = { msg: typeof msg === "number" ? msg : null, at: Date.now() };
}
async function waLookedLower(n) {
  try {
    const l = await waLookedGet();
    if (n < l.n) await chrome.storage.local.set({ waLookN: Math.max(0, Math.floor(n)) });
  } catch (e) {
    /* only a memory */
  }
}
// Is the number on Facebook worth a look into Messenger?
// 6.6.27: quiet = the page itself showed that the Messenger icon has no number and the bell explains the whole number in the title: then only the 12-hour safety look remains
async function waWorthLook(top, quiet, msg) {
  if (!(top > 0)) return false;
  const l = await waLookedGet();
  if (quiet) {
    // never looked at on this profile: the safety time starts now (a profile whose bar says "no message" is not opened just because it is new)
    if (!l.at) {
      try {
        await chrome.storage.local.set({ waLookAt: Date.now() });
      } catch (e) {
        /* only a memory */
      }
      return false;
    }
    return Date.now() - l.at > WA_QUIET_SAFETY_MS;
  }
  // 6.6.28: the page showed a number on the Messenger icon: a look only when that number is above the one Messenger was last looked at for
  // (a new notification while a message waits does not change it); a number that could not be read: the number of the title decides, as in 6.6.26
  if (typeof msg === "number" && msg > 0) return msg > l.msg || Date.now() - l.at > WA_LOOK_SAFETY_MS;
  return top > l.n || Date.now() - l.at > WA_LOOK_SAFETY_MS;
}
// 6.6.27: the top bar of a Facebook page (content.js readBar) says "no message": the Messenger icon shows no number AND the number in the title is not above the bell number.
// Only a clear yes counts: an icon that was not found / could not be read, or a bell that is lower than the title, is "cannot tell" and Messenger is looked at as before.
function waBarQuiet(info, own) {
  return waBarMsg(info, own) === 0;
}
// 6.6.32: the number of messages the top bar speaks of: the number on the Messenger icon, or - when the number in the title is above the bell - what the title adds to it
// (a Messenger panel that is open hides the number on the icon, and the title still counts that message). null = the bar could not be read.
function waBarMsg(info, own) {
  const b = info && info.bar;
  if (!b || typeof b.msg !== "number" || typeof b.bell !== "number") return null;
  return Math.max(b.msg, own - b.bell, 0);
}
// "wait a moment and read again": the page is still drawing its top bar (an icon is not there yet), or the title is ahead of the icons (a number the bell does not explain)
function waBarLag(info, own) {
  const b = info && info.bar;
  if (!b) return false; // an old page script that cannot read the bar: nothing to wait for
  if (typeof b.msg !== "number" || typeof b.bell !== "number") return true;
  return b.msg === 0 && own > b.bell;
}
function waBarText(info) {
  const b = info && info.bar;
  if (!b) return "";
  const f = (v) => (typeof v === "number" ? String(v) : "?");
  return " (Messenger icon " + f(b.msg) + ", bell " + f(b.bell) + ")";
}
let waBarNote = "";
async function waTopNumber() {
  try {
    return Math.max.apply(null, Object.values(await tabState()).map((x) => x.count || 0).concat([0]));
  } catch (e) {
    return 0;
  }
}
async function waDueSet(at) {
  waSweepDue = at;
  try {
    await chrome.storage.local.set({ waSweepDueAt: at });
  } catch (e) {
    /* only a memory */
  }
}
// 6.9.9: Facebook takes the red number away as soon as Messenger is opened, so a look that did not find the message must not be the last one.
// Unclear = the page said that a message is there (the Messenger icon, or the Marketplace row marked unread) and no unread and no recent chat was found, or the folder did not open.
// Looked at again after a minute, three looks in all; then the owner is told on WhatsApp to look himself (at most once an hour for one ID).
async function waUnclear(r, badge) {
  try {
    const s = await chrome.storage.local.get(["waAgain", "waAlertAt"]);
    const a = s.waAgain && Date.now() - s.waAgain.t0 < 15 * 60000 ? s.waAgain : null;
    const msg = Math.max(Number(badge) || 0, a ? a.b : 0);
    const unclear = (r.state === "stuck" && (msg > 0 || r.mkUnread)) || (r.state === "open" && (r.mkUnread || (a && a.mk)) && !r.folderUnread && !r.fresh) || (msg > 0 && !r.anyUnread && !r.fresh);
    if (!unclear) {
      if (s.waAgain) await chrome.storage.local.remove("waAgain");
      return false;
    }
    const n = (a ? a.n : 0) + 1;
    if (n < 3) {
      await chrome.storage.local.set({ waAgain: { n: n, b: msg, mk: !!(r.mkUnread || (a && a.mk)), t0: a ? a.t0 : Date.now(), at: Date.now() + 55000 } });
      waDbg({}, "The new message was not found yet: looked at again in a minute (" + n + " of 3)");
      return true;
    }
    await chrome.storage.local.remove("waAgain");
    if (Date.now() - (Number(s.waAlertAt) || 0) > 3600e3) {
      await waLocked(async () => chrome.storage.local.set({ waAlertAt: Date.now(), waAlerts: (await waGet("waAlerts", [])).concat([{ id: "u" + Date.now(), kind: "unread" }]).slice(-5) }));
      waFlush().catch(() => {});
    }
    waDbg({}, "The new message was not found in 3 looks: the owner is told");
    return false;
  } catch (e) {
    return false;
  }
}
async function waAgainDue() {
  try {
    const a = (await chrome.storage.local.get("waAgain")).waAgain;
    return !!a && Date.now() >= a.at && Date.now() - a.t0 < 15 * 60000;
  } catch (e) {
    return false;
  }
}
let waSweepAt = 0;
let waSweepDue = 0;
let waSweepRun = false;
let waSweepLater = false;
const WA_SWEEP_GAP_MS = 90 * 1000; // 6.6.17: was 20 seconds; a new number that comes inside this time is looked at when it is over (never lost)
// force = a new number just appeared on Facebook (at most every 90 seconds); otherwise when it is due (5 minutes while chats stay unread, else 20)
async function waSweep(force) {
  const now = Date.now();
  if (force && (waSweepRun || now - waSweepAt < WA_SWEEP_GAP_MS)) {
    if (!waSweepLater) {
      waSweepLater = true;
      setTimeout(() => {
        waSweepLater = false;
        waSweep(true).catch(() => {});
      }, Math.max(5000, WA_SWEEP_GAP_MS - (now - waSweepAt) + 1000));
    }
    return;
  }
  if (waSweepRun || (!force && now < waSweepDue)) return;
  if (!force) {
    // 6.6.26: the time of the next look is kept on the disk: a restart of Chrome or an update of the extension does not bring a look at once
    let saved = 0;
    try {
      saved = Number((await chrome.storage.local.get(["waSweepDueAt"])).waSweepDueAt) || 0;
    } catch (e) {
      saved = 0;
    }
    if (now < saved) {
      waSweepDue = saved;
      return;
    }
    if (waSweepRun) return;
  }
  waSweepRun = true;
  waSweepAt = now;
  const topBefore = await waTopNumber(); // the number on Facebook that this look is for
  await waDueSet(now + 300000); // whatever happens, not again before 5 minutes (unless a new number appears)
  try {
    if (!(await waReady())) return; // nobody to give it to
    waDbg({}, "A new number on Facebook, but this page shows no chat list: looking into Messenger" + waBarNote);
    waBarNote = "";
    const r = await waTab(() => waSweepRead(), 200000);
    if (r && r.reason === "yield") {
      waSweepAt = Date.now() - WA_SWEEP_GAP_MS + 20000; // a reply goes first; look again a little later
      setTimeout(() => waSweep(true).catch(() => {}), 20000);
      return;
    }
    if (!r || !(r.rows || r.chats)) {
      waDbg({}, "Messenger showed no chat list");
      await waFailed();
      return;
    }
    await waFailReset();
    const badge = Date.now() - waBarMsgSeen.at < 5 * 60000 ? waBarMsgSeen.msg : null;
    const again = r.type === "folder" ? await waUnclear(r, badge) : false; // 6.9.9: a message is there but was not found: this look does not count
    if (!again) await waLookedNote(topBefore, badge); // Messenger has been looked at for this number: it is not opened again for the same number
    // every unread chat goes to the owner (the ones he already has are only repeated as a reminder, see waNote)
    const unread = (await waNoGroups(r.chats, await waMpKeys())).filter((c) => c && !c.you && c.src === "unread");
    if (r.type === "folder") waDbg({}, "Marketplace folder: " + (r.state || "?") + ", " + (r.folderRows || 0) + " chats, " + (r.folderUnread || 0) + " unread" + (r.trail ? " (" + r.trail + ")" : ""));
    waDbg({}, unread.length ? "Messenger had " + unread.length + " unread customer chat" + (unread.length === 1 ? "" : "s") : "Messenger: nothing unread");
    await waNote({ type: "count", count: unread.length, chats: unread, rows: r.rows || [], fbState: "" });
    // chats still waiting for an answer (or unread): look again in 5 minutes, else in 20
    // 6.6.23: 5 minutes only while a customer's message waits for its answer (its reminder); a chat that stays "unread" on Facebook but is skipped, answered, a group or not a
    // Marketplace chat does not keep Messenger being opened. Else the next look WITHOUT a new number comes in 3 hours (a new number brings a look at once).
    await waDueSet(Date.now() + (again ? 60000 : (await waPending()) ? 300000 : 10800000));
  } catch (e) {
    waDbg({}, "Looking into Messenger failed: " + String((e && e.message) || e).slice(0, 80));
    await waFailed();
  } finally {
    waSweepRun = false;
  }
}
// 6.6.32: a look that does not work (Messenger shows no chat list) is not repeated every 5 minutes for ever: 5, 10, 20, 40, then every hour until one works
async function waFailed() {
  try {
    const n = Math.min(10, (Number((await chrome.storage.local.get("waFailN")).waFailN) || 0) + 1);
    await chrome.storage.local.set({ waFailN: n });
    await waDueSet(Date.now() + Math.min(60, 5 * Math.pow(2, n - 1)) * 60000);
  } catch (e) {
    /* only a memory */
  }
}
async function waFailReset() {
  try {
    if (Number((await chrome.storage.local.get("waFailN")).waFailN) > 0) await chrome.storage.local.set({ waFailN: 0 });
  } catch (e) {
    /* only a memory */
  }
}

// ---------- the owner's answer -> Facebook ----------
let waLastPoll = 0;
let waLastJobs = 0;
async function waPoll(force) {
  const t0 = Date.now();
  if (!force && t0 - waLastPoll < 12000) {
    // between the full rounds only the owner's replies are asked for, every few seconds
    if (t0 - waLastJobs >= 4000) {
      waLastJobs = t0;
      await waJobs().catch(() => {});
    }
    return;
  }
  waLastJobs = t0;
  waLastPoll = t0;
  waReport().catch(() => {});
  // 1. the owner's replies come first and never wait for customer messages being read
  const jobsDone = waJobs().catch(() => {});
  // 2. new customer messages
  const r = await waWithin(120000, waFlush().then(() => "ok", (e) => (e && e.message === "yield" ? "yield" : "err")), "slow");
  if (r === "slow") waDbg({ slowAt: Date.now() }, "Customer messages are slow to read (over 2 minutes)");
  await jobsDone;
}
let waJobsBusy = 0;
async function waJobs() {
  if (waJobsBusy && Date.now() - waJobsBusy < 60000) return;
  waJobsBusy = Date.now();
  try {
    await waFlushResults();
    const id = await identity();
    const q = "?i=" + encodeURIComponent(id.installId) + "&laptop=" + encodeURIComponent(id.laptop) + "&profile=" + encodeURIComponent(id.profile);
    const r = await waCall("/wa/jobs" + q);
    const all = (r && r.jobs) || [];
    const isSkip = (j) => !!j && (j.type === "skip" || j.skip === true);
    const jobs = all.filter((j) => !isSkip(j));
    const skips = ((r && r.skips) || []).concat(all.filter(isSkip));
    if (skips.length) await waApplySkips(skips).catch(() => {});
    waDbg({ jobsAt: Date.now(), jobsOk: !!r, jobsN: jobs.length }, jobs.length ? "Got " + jobs.length + " reply to send (#" + jobs.map((j) => j.code).join(", #") + ")" : null);
    if (jobs.length) waYield();
    for (const job of jobs) {
      const fresh = await waLocked(async () => {
        const done = await waGet("waDone", []);
        if (done.indexOf(job.id) !== -1) return false;
        // written down BEFORE sending: a reply can never be sent twice
        await chrome.storage.local.set({ waDone: done.concat(job.id).slice(-100) });
        return true;
      });
      if (!fresh) continue;
      // the next waiting reply is asked for the moment this one is done (no waiting for the next round)
      waSending = waSending.then(() => waRun(job)).catch((e) => console.error(e)).then(() => { waLastJobs = 0; return waJobs().catch(() => {}); });
    }
  } finally {
    waJobsBusy = 0;
  }
}
// 6.9.4: the program gives a reply back with the customer's name and words, but without the listing. So this profile remembers what it reported itself
// (name, words, listing, address) and adds the listing and the address to the reply. Two different ones that both fit = not known, never a guess.
const WA_TOLD_MS = 7 * 86400e3;
async function waTold(items) {
  try {
    await waLocked(async () => {
      const now = Date.now();
      const old = (await waGet("waToldList", [])).filter((x) => x && now - x.at < WA_TOLD_MS);
      const add = items.filter((x) => x && x.name).map((x) => ({ n: String(x.name).trim().toLowerCase(), t: String(x.text || "").slice(0, 600), i: String(x.item || "").slice(0, 90), u: x.url || "", at: now }));
      await chrome.storage.local.set({ waToldList: old.concat(add).slice(-150) });
    });
  } catch (e) {
    /* only a memory */
  }
}
async function waTellMore(job) {
  try {
    if (!job.name || job.item || !job.customerText) return job;
    const n = String(job.name).trim().toLowerCase();
    const mine = (await waGet("waToldList", [])).filter((x) => x && x.n === n && Date.now() - x.at < WA_TOLD_MS);
    const only = (list, f) => {
      const m = new Map(list.filter((x) => x[f]).map((x) => [f === "i" ? waAlnum(x[f]) : x[f], x[f]]));
      return m.size === 1 ? Array.from(m.values())[0] : "";
    };
    // his very words must fit (a reminder holds several messages: "1. ...", "2. ..."). The same name alone proves nothing: it may be another Hamid.
    // The address is never added: a wrong address would send the answer to somebody else, a missing one only costs a few seconds.
    const words = [job.customerText].concat(String(job.customerText).split("\n").map((t) => t.replace(/^\s*\d{1,2}\.\s+/, "")));
    const same = mine.filter((x) => words.some((w) => waSameText(x.t, w) || waSameText(waStrip(x.t), w))); // the program cuts a short end after a dot
    return Object.assign({}, job, { item: only(same, "i") });
  } catch (e) {
    return job;
  }
}
async function waRun(job) {
  let out;
  try {
    if (job.customerText) job = Object.assign({}, job, { customerText: noUnmark(job.customerText) }); // 6.9.12
    job = await waTellMore(job);
    out = await waTab(() => waSendOnFacebook(job), 240000 + WA_SEND_WAIT_MS + 150000); // the wait for a pause comes on top of the 4 minutes the sending itself had
  } catch (e) {
    out = { ok: false, reason: "tab", detail: String((e && e.message) || e) };
  }
  await chrome.storage.local.set({ waLast: { at: Date.now(), ok: !!out.ok, reason: out.reason || "", detail: String(out.detail || "").slice(0, 900) } });
  waDbg({}, "Reply #" + (job.code || "?") + (out.ok ? " sent on Facebook" + (out.how === "open" ? " (in the chat that was open)" : "") : " not sent: " + (out.reason || "?") + (out.detail ? " (" + String(out.detail).slice(0, 900) + ")" : "")));
  await waLocked(async () => chrome.storage.local.set({ waResults: (await waGet("waResults", [])).concat([Object.assign({ id: job.id }, out)]).slice(-30) }));
  await waFlush();
}
const waWait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waAsk(tabId, msg) {
  const since = Date.now();
  const reading = msg.type === "waRead";
  for (let i = 0; i < 40; i++) {
    if (reading && waYieldAt > since) return { ok: false, reason: "yield" };
    const t = await waWithin(5000, chrome.tabs.get(tabId), null);
    if (!t) return { ok: false, reason: "tab" };
    if (t.status === "complete" || i > 30) {
      let ready = false;
      try {
        // "ready" first: the job itself is only ever handed over once
        const hello = await waWithin(5000, chrome.tabs.sendMessage(tabId, { type: "waReady" }), null);
        ready = !!(hello && hello.ready);
      } catch (e) {
        /* the page is not there yet */
      }
      if (ready) {
        let res = null;
        try {
          res = reading ? await waReadWithin(30000, chrome.tabs.sendMessage(tabId, msg), Date.now()) : await waWithin(msg.type === "waVerify" ? 60000 : 200000, chrome.tabs.sendMessage(tabId, msg), null);
          if (reading && !res && waYieldAt > since) return { ok: false, reason: "yield" };
        } catch (e) {
          /* the page went away */
        }
        if (res) return res;
        if (msg.type === "waVerify") return { state: "" };
        // if Enter was already pressed it may have gone (never try again); otherwise nothing was sent
        return msg.job && waPressed.has(msg.job.id) ? { ok: true, unconfirmed: true } : { ok: false, reason: "tab" };
      }
    }
    await waWait(1500);
  }
  return { ok: false, reason: "tab" };
}
// 6.6.21: the reply is typed in a BACKGROUND tab first: nothing comes in front of anybody, in any Chrome profile. Only when the background tab does not
// find the chat (no chat, or the page did not answer) the old way follows: after a pause in the work of this profile, a tab in front. If that happens three
// times in a row for this profile (background never works here, front does), the background try is switched off for 12 hours (then tried once again).
// Can be switched off on the status page (then it is like 6.6.20).
const WA_BG_OFF_MS = 12 * 3600e3;
const WA_BG_MAX_FAILS = 3;
async function waBgSendOn() {
  try {
    const s = await chrome.storage.local.get(["waBgSendOn", "waBgSend"]);
    if (s.waBgSendOn === false) return false;
    const st = s.waBgSend || {};
    return !(st.off && Date.now() < st.off);
  } catch (e) {
    return true;
  }
}
// kind: "ok" = typed and sent in the background | "found" = the background tab found the chat but the answer was no (draft, already answered ...)
//       "front" = the background tab did not find the chat but the front tab sent it | "lost" = nothing worked (the chat is probably not there: nothing learned)
async function waBgSendNote(kind) {
  try {
    await waLocked(async () => {
      const d = new Date().toISOString().slice(0, 10);
      const s = await chrome.storage.local.get(["waBgSend", "waBgStats"]);
      const st = s.waBgSend || { fails: 0, off: 0 };
      const ss = s.waBgStats && s.waBgStats.d === d ? s.waBgStats : { d: d, bg: 0, front: 0, lost: 0 };
      if (kind === "ok" || kind === "found") {
        st.fails = 0;
        st.off = 0;
        if (kind === "ok") ss.bg++;
      } else if (kind === "front") {
        st.fails = (st.fails || 0) + 1;
        ss.front++;
        if (st.fails >= WA_BG_MAX_FAILS) st.off = Date.now() + WA_BG_OFF_MS;
      } else if (kind === "lost") ss.lost++;
      await chrome.storage.local.set({ waBgSend: st, waBgStats: ss });
    });
  } catch (e) {
    /* a counter only */
  }
}
// 6.9.10: Facebook shows a message in the chat the moment Enter is pressed, also when it has not left the laptop yet (slow internet). When the page did not say "Sent" by itself,
// the page is loaded anew: only a message that Facebook really has is there again. Twice not there = it never went: it is written once more (only in our own tab), and proven again.
// Cannot be seen at all (the chat does not open) = "not sure": the owner is asked to look, and nothing is sent twice.
async function waProve(job, tabId, out, mayResend) {
  const t0 = Date.now();
  let missing = 0;
  for (let i = 0; i < 2; i++) {
    try {
      await chrome.tabs.reload(tabId);
    } catch (e) {
      break;
    }
    await waWait(1500);
    const v = await waAsk(tabId, { type: "waVerify", job: job });
    if (v && v.state === "there") return Object.assign({}, out, { ok: true, unconfirmed: undefined, confirmed: "reload" });
    if (v && v.state === "failed") return { ok: false, reason: "fberror" };
    if (!v || v.state !== "missing") break;
    missing++;
    if (i === 0) await waWait(6000);
  }
  if (missing < 2) return { ok: true, unconfirmed: true };
  if (!mayResend || Date.now() - t0 > 150000) return { ok: false, reason: "nosend", detail: "it was typed, but Facebook does not have it" };
  waDbg({}, "Reply #" + (job.code || "?") + " did not reach Facebook (slow internet?): written once more");
  const r = await waAsk(tabId, { type: "waSend", job: job, direct: false, ms: 30000 });
  // the page now shows an answer of ours after his words: when it is this very one, it had arrived after all (nothing was written again)
  const bare = (t) => String(t || "").replace(/^\s*you sent:?\s*/i, "").replace(/\s|\ufe0f/g, "").toLowerCase();
  if (r.reason === "already" && bare(r.last) && (bare(job.text) === bare(r.last) || (String(r.last).length >= 180 && bare(job.text).startsWith(bare(r.last))))) return { ok: true, confirmed: "reload" };
  if (!r.ok) return r.reason === "already" ? r : { ok: false, reason: "nosend", detail: "it did not go, and the second try ended with " + (r.reason || "?") };
  if (r.confirmed) {
    await waWait(3000);
    return r;
  }
  return waProve(job, tabId, r, false);
}
// the answer was typed in a tab of the person: that tab is never loaded anew. A tab of our own looks whether Facebook has the message; it is never written a second time here
async function waProveOpen(job, out) {
  let tab = null;
  waDbg({}, "Reply #" + (job.code || "?") + " was written in the open chat, but it is not certain that it went (" + ((out && out.doubt) || "the page gave no answer") + "): looked up in a tab of its own"); // 6.9.14: only in doubt
  try {
    await waOwnClean(0);
    const fb = await chrome.tabs.query({ url: FB_URLS });
    tab = await chrome.tabs.create(Object.assign({ url: job.url || "https://www.facebook.com/messages/t/", active: false }, fb.length ? { windowId: fb[0].windowId } : {}));
    waBusy.add(tab.id);
    await waOwnAdd(tab);
    await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    for (let i = 0; i < 2; i++) {
      const v = await waAsk(tab.id, { type: "waVerify", job: job });
      if (v && v.state === "there") return Object.assign({}, out, { ok: true, unconfirmed: undefined, confirmed: "reload" });
      if (!v || v.state !== "missing") break;
      if (i === 0) {
        await waWait(20000);
        await chrome.tabs.reload(tab.id);
        await waWait(1500);
      }
    }
  } catch (e) {
    /* not sure */
  } finally {
    if (tab) await waCloseTab(tab, null);
  }
  return { ok: true, unconfirmed: true };
}
// one try on one address, in a tab that is closed again in every case
async function waSendTab(job, url, active, windowId, before, ms) {
  await waOwnClean(0);
  const tab = await chrome.tabs.create(windowId ? { url: url, active: active, windowId: windowId } : { url: url, active: active });
  waBusy.add(tab.id);
  await waOwnAdd(tab);
  let out = { ok: false, reason: "tab" };
  try {
    await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    out = await waAsk(tab.id, { type: "waSend", job: job, direct: url === job.url, ms: ms });
    if (out.ok && !out.confirmed) out = await waProve(job, tab.id, out, true); // 6.9.10: "sent" only when Facebook really has it
    else if (out.ok) await waWait(3000); // let Facebook finish before the tab goes
  } finally {
    await waCloseTab(tab, before);
  }
  return out;
}
// 6.9.3: the customer's chat is already open in a tab: the answer is typed there (no new tab, no page to load). null = not possible, the usual way follows.
// The usual way only follows when Enter was NOT pressed, so an answer can never go twice.
async function waSendInOpenChat(job) {
  let tabs = [];
  try {
    tabs = (await chrome.tabs.query({ url: FB_URLS })).filter((t) => !t.discarded && t.status !== "loading" && !waBusy.has(t.id));
  } catch (e) {
    return null;
  }
  const asked = await Promise.all(tabs.map((t) => waWithin(3000, chrome.tabs.sendMessage(t.id, { type: "waOpenChat", job: job }), null).catch(() => null)));
  const open = tabs.filter((t, i) => asked[i] && asked[i].open === true).sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
  if (!open.length) {
    const why = asked.map((a) => a && a.why).filter(Boolean);
    const mute = asked.filter((a) => !a).length;
    if (why.length || mute) waDbg({}, "Reply #" + (job.code || "?") + ": a tab of its own is used" + (why.length ? ", the open chat did not fit (" + why.join("; ").slice(0, 200) + ")" : "") + (mute ? ", " + mute + " Facebook tab(s) gave no answer (refresh them once)" : ""));
    return null;
  }
  const id = open[0].id;
  waBusy.add(id); // this tab is not refreshed meanwhile
  waShared.add(id);
  let out = null;
  try {
    out = await waWithin(150000, chrome.tabs.sendMessage(id, { type: "waSendOpen", job: Object.assign({}, job, { pressId: job.id + "@open" }) }), null).catch(() => null);
  } finally {
    waBusy.delete(id);
    waShared.delete(id);
  }
  if (out && out.ok) return Object.assign({}, out.confirmed ? out : await waProveOpen(job, out), { how: "open" });
  if (waPressed.has(job.id + "@open")) return out || Object.assign({}, await waProveOpen(job, { ok: true }), { how: "open" });
  if (out && out.reason === "already") return out;
  if (!out) {
    waWithdrawn.add(job.id + "@open"); // no answer: from now on that page cannot send it any more
  }
  waDbg({}, "The customer's chat is open here, but " + (out && out.reason === "openbusy" ? "somebody is writing in it" : "it could not be used (" + ((out && out.reason) || "no answer") + ")") + ": the reply goes through a tab of its own");
  return null;
}
async function waSendOnFacebook(job) {
  const inOpen = await waSendInOpenChat(job);
  if (inOpen) return inOpen;
  // 6.8.0: the old Marketplace inbox address is gone (Facebook answers "Page not found" there); the Messenger list finds the Marketplace chat itself
  // 6.9.1: when the Marketplace folder cannot be pressed on the page, the page hands back the folder's own address and that is opened as one more page (at most 3 pages in all).
  // Every page's result goes into one line for the status page, so that it can be seen what each of them did.
  const urls = Array.from(new Set([job.url, "https://www.facebook.com/messages/t/"].filter(Boolean)));
  const retry = (o) => !!o && (o.reason === "nochat" || o.reason === "tab" || o.reason === "notfound"); // another address is tried only when nothing was typed
  const trail = [];
  const nameOf = (u) => (u === job.url ? "chat" : /\/messages\/t\/?$/.test(u) ? "list" : "folder");
  const tryUrl = async (url, active, windowId, before, ms, phase) => {
    const o = await waSendTab(job, url, active, windowId, before, ms);
    trail.push(phase + ":" + nameOf(url) + "=" + (o.ok ? "ok" : o.reason || "?") + (!o.ok && o.detail ? " (" + String(o.detail).slice(0, 230) + ")" : ""));
    if (!o.ok && o.picked) job = Object.assign({}, job, { url: o.picked }); // 6.9.2: the customer's real address, read from the list
    if (!o.ok && o.folder && !urls.includes(o.folder) && urls.length < 3) urls.push(o.folder);
    return o;
  };
  const withTrail = (o) => (o && !o.ok ? Object.assign({}, o, { detail: trail.join(" || ") }) : o);
  let out = { ok: false, reason: "nochat" };
  let bgTried = false;
  if (await waBgSendOn()) {
    bgTried = true;
    const fbNow = await chrome.tabs.query({ url: FB_URLS });
    const winBg = fbNow.length ? fbNow[0].windowId : undefined;
    for (let i = 0; i < urls.length && i < 3; i++) {
      out = await tryUrl(urls[i], false, winBg, null, 30000, "bg");
      if (out.ok) {
        await waBgSendNote("ok");
        return out;
      }
      if (!retry(out)) {
        await waBgSendNote("found");
        return withTrail(out);
      }
    }
  }
  // the old way: somebody is working in this profile: the reply waits for a pause in their work (15 seconds without touching the page, no typed text)
  // so that nothing is put in front of them in the middle of a sentence. At most 2 minutes: a reply of the owner is never held longer than that.
  await waQuietWait(WA_SEND_WAIT_MS);
  const fbTabs = await chrome.tabs.query({ url: FB_URLS });
  const windowId = fbTabs.length ? fbTabs[0].windowId : undefined;
  const before = windowId ? (await chrome.tabs.query({ active: true, windowId: windowId }))[0] : null;
  for (let i = 0; i < urls.length && i < 3; i++) {
    out = await tryUrl(urls[i], true, windowId, before, undefined, "front");
    if (!retry(out)) break;
  }
  if (bgTried) await waBgSendNote(out && out.ok ? "front" : "lost");
  return withTrail(out);
}
// ---------- this ID's state, for the owner's "ads" and "ids" questions on WhatsApp ----------
// A short report about every 2 minutes to the laptop that is in charge. Nothing goes to Facebook.
let waReportAt = 0;
async function waReport() {
  if (Date.now() - waReportAt < 110000) return;
  waReportAt = Date.now();
  try {
    const id = await identity();
    const st = await libLoad();
    const lim = await idLimitInfo(st);
    const s = await chrome.storage.local.get(["mpState", "fbState", "fbStateAt", "fbSince"]);
    const tabs = await chrome.tabs.query({ url: FB_URLS });
    const idSeen = Number(st.settings.idNo) || 0;
    if ((Number((await chrome.storage.local.get("waIdSeen")).waIdSeen) || 0) !== idSeen) await chrome.storage.local.set({ waIdSeen: idSeen }); // for the status page
    await waCall("/wa/report", {
      installId: id.installId,
      laptop: id.laptop,
      profile: id.profile,
      idNo: st.settings.idNo || 0,
      today: todayPosts(st).length,
      limit: lim.limit,
      fbTabs: tabs.length,
      fb: Date.now() - (s.fbStateAt || 0) < 20 * 60000 ? s.fbState || "" : "",
      mp: s.mpState || "",
      limitToday: !!lim.fbLimit,
      fbMin: s.fbSince ? Math.max(0, Math.round((Date.now() - s.fbSince) / 60000)) : 0 // 6.9.12: for how many minutes it has been like this
    });
  } catch (e) {
    /* the report is optional */
  }
}
async function waInfo() {
  waPoll().catch(() => {});
  const s = await chrome.storage.local.get(["waUrl", "waOkAt", "waOutbox", "waLast", "waDbg", "waLog"]);
  return { url: s.waUrl || "", okAt: s.waOkAt || 0, waiting: (s.waOutbox || []).length, last: s.waLast || null, dbg: s.waDbg || {}, log: (s.waLog || []).slice(-15) };
}

// The worker keeps itself awake and asks for the owner's replies every 5 seconds, even when every Facebook tab sleeps in the background
// (a hidden tab is slowed down by Chrome to one timer a minute; the worker is not). A minute alarm and a 30-second alarm wake it again if Chrome ever stops it.
setInterval(() => {
  try {
    chrome.runtime.getPlatformInfo(() => void chrome.runtime.lastError); // any extension call keeps the worker awake
  } catch (e) {
    /* reloading */
  }
  waPoll().catch(() => {});
}, 5000);
