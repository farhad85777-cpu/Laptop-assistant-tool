// WhatsApp reply: new customer messages go to the owner's WhatsApp (through the WhatsApp program on the
// main / backup laptop); the owner's answer comes back here, is typed into that chat and sent.
const WA_PORT = 3777;
const waBusy = new Set(); // tabs that are sending right now (never refreshed meanwhile)
let waQueue = Promise.resolve(); // storage changes one at a time
let waSending = Promise.resolve(); // one reply at a time in this profile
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
// takes the group chats out of a list; returns the customers only
async function waNoGroups(chats) {
  const list = chats || [];
  if (!list.some((c) => c && c.grp)) return list;
  if (!(await waSkipGroups())) return list;
  const now = Date.now();
  list.forEach((c) => {
    if (!c || !c.grp || c.you) return;
    const k = String(c.name || "").toLowerCase();
    if (now - (waGroupSeen.get(k) || 0) < 30 * 60000) return;
    waGroupSeen.set(k, now);
    if (waGroupSeen.size > 100) waGroupSeen.clear();
    waDbg({}, "Group chat not sent to WhatsApp: " + String(c.name || "").slice(0, 40));
  });
  return list.filter((c) => c && !c.grp);
}

// ---------- finding the laptop that is in charge ----------
async function waPing(base, key, ms) {
  try {
    const r = await fetch(base + "/wa/ping", { headers: { "X-API-Key": key }, cache: "no-store", signal: AbortSignal.timeout(ms || 1500) });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.app === "mm-wa" ? Object.assign(j, { base: base }) : null;
  } catch (e) {
    return null;
  }
}
let waFinding = null;
let waFindFailAt = 0;
async function waBase() {
  const known = await waGet("waUrl", "");
  if (known) return known;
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
  return result;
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
// open the customer's chat and read the listing on top of it
async function waReadChat(x) {
  const fbTabs = await chrome.tabs.query({ url: FB_URLS });
  if (!fbTabs.length) return null;
  const windowId = fbTabs[0].windowId;
  let out = null;
  // quietly in the background first; in front only if that showed no price
  for (const active of [false, true]) {
    const before = (await chrome.tabs.query({ active: true, windowId: windowId }))[0];
    let tab = null;
    try {
      tab = await chrome.tabs.create({ url: x.url || "https://www.facebook.com/messages/t/", active: active, windowId: windowId });
      waBusy.add(tab.id);
      await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
      out = await waAsk(tab.id, { type: "waRead", job: { name: x.name, url: x.url, item: x.item }, direct: !!x.url });
    } catch (e) {
      out = null;
    } finally {
      if (tab) {
        await chrome.tabs.remove(tab.id).catch(() => {});
        waBusy.delete(tab.id);
        if (active && before) await chrome.tabs.update(before.id, { active: true }).catch(() => {});
      }
    }
    if (out && (out.price || out.reason === "samename" || out.reason === "login" || out.reason === "yield")) break;
  }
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
  for (const x of items) {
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
      await chrome.storage.local.set({ waOutbox: now });
    });
  }
}
const waLine = (x) => (x.price ? "*\u00a3" + x.price + "*" : "*price pata nahi*") + (waKva(x.item) ? " \u00b7 *" + waKva(x.item) + "*" : "") + " \u00b7 " + (x.item || "product pata nahi");

// ---------- customer message -> outbox -> laptop in charge ----------
const waStrip = (s) => String(s || "").replace(/\s*[\u00b7\u2022]\s*[^\u00b7\u2022]{1,14}$/, "").trim();
function waNote(msg) {
  // our own temporary tabs only show chats we already know about
  if (msg.ownTab) msg = Object.assign({}, msg, { chats: (msg.chats || []).filter((c) => c && c.you), count: 0 });
  return waLocked(async () => {
    msg = Object.assign({}, msg, { chats: await waNoGroups(msg.chats) }); // 6.4.6: no group chats
    const known = await waGet("waKnown", {}); // customer -> { t: last text seen, at }
    const outbox = await waGet("waOutbox", []);
    const replied = new Set(await waGet("waReplied", []));
    const now = Date.now();
    let dirty = false;
    const mine = (msg.rows || []).concat(msg.chats || []).filter((r) => r && r.you && r.name);
    mine.forEach((r) => {
      const k = String(r.name).toLowerCase();
      if (known[k] && known[k].t) {
        known[k] = { t: "", at: now };
        replied.add(String(r.name));
        dirty = true;
      }
    });
    (msg.chats || []).forEach((c) => {
      if (!c || c.you) return;
      const text = waStrip(c.text);
      const name = String(c.name || "").trim();
      if (!text || (!name && !c.url)) return;
      const k = (name || c.url).toLowerCase();
      const old = known[k];
      const same = old && old.t === text && now - old.at < 12 * 3600e3;
      // an unread row is always a message; an open or older chat only when there is something unread,
      // or when the words changed since we last looked
      const isNew = c.src === "unread" || Number(msg.count) > 0 || (!!old && old.t !== text);
      const relay = !same && isNew;
      if (relay) {
        outbox.push({ name: name, text: text, item: c.item || "", price: c.price || 0, url: c.url || "", at: now });
        dirty = true;
      }
      if (!same) {
        known[k] = { t: text, at: now, rel: relay ? 1 : 0, nm: name, u: c.url || "" };
        dirty = true;
      }
    });
    // Not answered yet (the customer's message is still the last one in that chat): the owner gets it again
    // every 5 minutes, every 30 minutes after the first hour. Whether Facebook shows it as read does not matter.
    if (!msg.ownTab) {
      const live = new Set((msg.rows || []).concat(msg.chats || []).filter((r) => r && !r.you && r.name).map((r) => String(r.name).toLowerCase()));
      Object.keys(known).forEach((k) => {
        const e = known[k];
        if (!e || !e.rel || !e.t || now - e.at > 12 * 3600e3 || !live.has(k)) return;
        if (now - (e.rem || e.at) < ((e.n || 0) < 12 ? 270000 : 1740000)) return;
        outbox.push({ name: e.nm || k, text: e.t, item: "", price: 0, url: e.u || "", at: now, again: true, looked: true });
        known[k] = Object.assign({}, e, { rem: now, n: (e.n || 0) + 1 });
        dirty = true;
      });
    }
    if (!dirty) return;
    const keys = Object.keys(known).sort((a, b) => known[a].at - known[b].at);
    keys.slice(0, Math.max(0, keys.length - 150)).forEach((k) => delete known[k]);
    await chrome.storage.local.set({ waKnown: known, waOutbox: outbox.filter((x) => now - x.at < 6 * 3600e3).slice(-40), waReplied: Array.from(replied).slice(-40) });
  }).then(waFlush);
}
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
  const items = await waGet("waOutbox", []);
  const replied = await waGet("waReplied", []);
  if (items.length || replied.length) {
    if (items.length) {
      if (!(await waReady())) return; // keep them: nothing is opened while they cannot be delivered
      await waLook(items);
    }
    const id = await identity();
    const out = items.map((x) => Object.assign({}, x, { item: waLine(x) }));
    const r = await waCall("/wa/msg", { installId: id.installId, laptop: id.laptop, profile: id.profile, items: out, replied: replied });
    if (r && r.ok) {
      if (items.length) waDbg({ msgAt: Date.now() }, "Reported " + items.length + " customer message" + (items.length === 1 ? "" : "s") + " to the program");
      await waLocked(async () => {
        const now = await waGet("waOutbox", []);
        const names = await waGet("waReplied", []);
        await chrome.storage.local.set({
          waOutbox: now.filter((x) => !items.some((y) => y.at === x.at && y.name === x.name && y.text === x.text)),
          waReplied: names.filter((n) => replied.indexOf(n) === -1)
        });
      });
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
    const before = active ? (await chrome.tabs.query({ active: true, windowId: windowId }))[0] : null;
    let tab = null;
    try {
      tab = await chrome.tabs.create({ url: "https://www.facebook.com/messages/t/", active: active, windowId: windowId });
      waBusy.add(tab.id);
      await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
      // the list needs a few seconds to fill
      for (let i = 0; i < 14 && !out; i++) {
        if (waYieldAt > since) return { reason: "yield" };
        await waWait(i ? 2000 : 3500);
        const t = await waWithin(5000, chrome.tabs.get(tab.id), null);
        if (!t) break;
        if (t.status !== "complete") continue;
        const info = await waWithin(8000, chrome.tabs.sendMessage(tab.id, { type: "collect" }), null);
        if (info && ((info.rows && info.rows.length) || (info.chats && info.chats.length))) out = info;
      }
    } catch (e) {
      out = null;
    } finally {
      if (tab) {
        await chrome.tabs.remove(tab.id).catch(() => {});
        waBusy.delete(tab.id);
        if (before) await chrome.tabs.update(before.id, { active: true }).catch(() => {});
      }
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
let waSweepAt = 0;
let waSweepDue = 0;
let waSweepRun = false;
// force = a new number just appeared on Facebook (at most every 20 seconds); otherwise when it is due (5 minutes while chats stay unread, else 20)
async function waSweep(force) {
  const now = Date.now();
  if (waSweepRun || (force ? now - waSweepAt < 20000 : now < waSweepDue)) return;
  waSweepRun = true;
  waSweepAt = now;
  waSweepDue = now + 300000; // whatever happens, not again before 5 minutes (unless a new number appears)
  try {
    if (!(await waReady())) return; // nobody to give it to
    waDbg({}, "A new number on Facebook, but this page shows no chat list: looking into Messenger");
    const r = await waTab(() => waSweepRead(), 120000);
    if (r && r.reason === "yield") {
      waSweepAt = 0; // a reply goes first; look again a little later
      setTimeout(() => waSweep(true).catch(() => {}), 20000);
      return;
    }
    if (!r || !(r.rows || r.chats)) {
      waDbg({}, "Messenger showed no chat list");
      return;
    }
    // every unread chat goes to the owner (the ones he already has are only repeated as a reminder, see waNote)
    const unread = (await waNoGroups(r.chats)).filter((c) => c && !c.you && c.src === "unread");
    waDbg({}, unread.length ? "Messenger had " + unread.length + " unread customer chat" + (unread.length === 1 ? "" : "s") : "Messenger: nothing unread");
    await waNote({ type: "count", count: unread.length, chats: unread, rows: r.rows || [], fbState: "" });
    // chats still waiting for an answer (or unread): look again in 5 minutes, else in 20
    waSweepDue = Date.now() + ((unread.length || (await waPending())) ? 300000 : 1200000);
  } catch (e) {
    waDbg({}, "Looking into Messenger failed: " + String((e && e.message) || e).slice(0, 80));
  } finally {
    waSweepRun = false;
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
    const jobs = (r && r.jobs) || [];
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
async function waRun(job) {
  let out;
  try {
    out = await waTab(() => waSendOnFacebook(job), 240000);
  } catch (e) {
    out = { ok: false, reason: "tab", detail: String((e && e.message) || e) };
  }
  await chrome.storage.local.set({ waLast: { at: Date.now(), ok: !!out.ok, reason: out.reason || "", detail: String(out.detail || "").slice(0, 300) } });
  waDbg({}, "Reply #" + (job.code || "?") + (out.ok ? " sent on Facebook" : " not sent: " + (out.reason || "?")));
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
          res = reading ? await waReadWithin(30000, chrome.tabs.sendMessage(tabId, msg), Date.now()) : await waWithin(150000, chrome.tabs.sendMessage(tabId, msg), null);
          if (reading && !res && waYieldAt > since) return { ok: false, reason: "yield" };
        } catch (e) {
          /* the page went away */
        }
        if (res) return res;
        // if Enter was already pressed it may have gone (never try again); otherwise nothing was sent
        return msg.job && waPressed.has(msg.job.id) ? { ok: true, unconfirmed: true } : { ok: false, reason: "tab" };
      }
    }
    await waWait(1500);
  }
  return { ok: false, reason: "tab" };
}
async function waSendOnFacebook(job) {
  const fbTabs = await chrome.tabs.query({ url: FB_URLS });
  const windowId = fbTabs.length ? fbTabs[0].windowId : undefined;
  const before = windowId ? (await chrome.tabs.query({ active: true, windowId: windowId }))[0] : null;
  const urls = Array.from(new Set([job.url, "https://www.facebook.com/messages/t/", "https://www.facebook.com/marketplace/inbox/"].filter(Boolean)));
  let out = { ok: false, reason: "nochat" };
  for (const url of urls) {
    const tab = await chrome.tabs.create(windowId ? { url: url, active: true, windowId: windowId } : { url: url, active: true });
    waBusy.add(tab.id);
    try {
      await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
      out = await waAsk(tab.id, { type: "waSend", job: job, direct: url === job.url });
      if (out.ok) await waWait(3000); // let Facebook finish sending before the tab goes
    } finally {
      waBusy.delete(tab.id);
      await chrome.tabs.remove(tab.id).catch(() => {});
      if (before) await chrome.tabs.update(before.id, { active: true }).catch(() => {});
    }
    // another address is tried only when nothing was typed
    if (out.reason !== "nochat" && out.reason !== "tab") break;
  }
  return out;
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
    const s = await chrome.storage.local.get(["mpState", "fbState", "fbStateAt"]);
    const tabs = await chrome.tabs.query({ url: FB_URLS });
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
      limitToday: !!lim.fbLimit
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
