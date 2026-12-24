'use strict';
// Web server + main/backup switching. The WhatsApp part is passed in, so tests can use a stand-in.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { Relay, threadKey } = require('./core');
const ids = require('./ids');
const sounds = require('./sounds');
const autoreply = require('./autoreply');
const { createUpdater, cmpVer } = require('./updater');
const offices = require('./office');
const { createWatch } = require('./watch');
const { createIdWatch } = require('./idwatch');

const VERSION = (() => {
  try {
    return fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim() || '1.8.3';
  } catch (e) {
    return '1.8.3';
  }
})();
const UPDATE_URL = 'https://raw.githubusercontent.com/farhad85777-cpu/laptop-assistant-tool/main/whatsapp/';
const ROLE = ['abhi nahi chuna', 'Main laptop', 'Backup 1', 'Backup 2'];
// ready-made answers in the window ({name} = the customer's first name)
const DEFAULT_QUICK = [
  { label: 'Available', text: 'Hi {name}, yes it is available.' },
  { label: 'Price is as listed', text: 'Hi {name}, the price is as listed.' },
  { label: 'Can collect today', text: 'Hi {name}, yes you can collect today. Please let me know what time suits you.' },
  { label: 'Brand new', text: 'Hi {name}, yes it is brand new.' }
];

function readJson(file, fallback) {
  for (const f of [file, file + '.bak']) {
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (e) {
      /* try the copy */
    }
  }
  return fallback;
}
function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  try {
    fs.copyFileSync(file, file + '.bak');
  } catch (e) {}
  fs.renameSync(tmp, file);
}
const normOwner = (v) => {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = '92' + d.slice(1);
  return d;
};

function createBridge(opts) {
  const dataDir = opts.dataDir;
  fs.mkdirSync(dataDir, { recursive: true });
  const cfgFile = path.join(dataDir, 'config.json');
  const stateFile = path.join(dataDir, 'state.json');
  const cfg = Object.assign(
    {
      apiKey: '', owner: '', rank: 0, port: 3777, sound: true, winNotice: true, desktop: true,
      soundNew: sounds.DEFAULTS.new, soundReminder: sounds.DEFAULTS.reminder, soundHot: sounds.DEFAULTS.hot, volume: 70,
      quickOn: false, maxRem: 2,
      autoOn: false, autoWait: 5, autoName: true, autoHoldMin: 30, phone: autoreply.DEFAULTS.phone, p85: autoreply.DEFAULTS.fallbackPrices.p85, p26: autoreply.DEFAULTS.fallbackPrices.p26, autoTexts: {},
      updAuto: true, updHours: 5, updUrl: UPDATE_URL
    },
    opts.defaults || {},
    readJson(cfgFile, {})
  );
  // which office this laptop belongs to ('' only in tests of one office)
  const office = opts.oneOffice ? '' : offices.read(dataDir, cfg);
  const officeName = office ? offices.OFFICES[office].label : '';
  if (office) {
    const was = offices.cleanId(cfg.officeWas) || (fs.existsSync(stateFile) ? offices.DEFAULT : office);
    if (was !== office) {
      // a laptop that moved to the other office: its old customers stay behind in files of their own, never mixed with the new ones
      for (const n of ['state.json', 'ids.json', 'ui.json']) {
        for (const x of [n, n + '.bak']) {
          try {
            fs.renameSync(path.join(dataDir, x), path.join(dataDir, was + '-' + x));
          } catch (e) {}
        }
      }
    }
    cfg.office = cfg.officeWas = office;
  }
  if (!cfg.v150) {
    // first start of 1.5.0: pop-ups now come from the helper, so they are switched on; quick replies are off until asked for
    cfg.v150 = true;
    cfg.desktop = true;
    cfg.quickOn = false;
    if (!cfg.updUrl) cfg.updUrl = UPDATE_URL;
  }
  if (!Array.isArray(cfg.quick)) cfg.quick = DEFAULT_QUICK;
  if (!cfg.instanceId) cfg.instanceId = crypto.randomBytes(6).toString('hex');
  writeJson(cfgFile, cfg);
  const log = opts.log || (() => {});
  const T = Object.assign({ loop: 5000, startWait: 8000, misses: 3, scan: 60000, flushGap: 1200, sendLimit: 30000 }, opts.timing || {});

  const peers = new Map(); // instanceId -> {url, rank, ready, active, misses, seenAt}
  const profiles = new Map(); // installId -> {at, laptop, profile}
  const jobPolls = new Map(); // installId -> {at, laptop, profile}: who last asked for replies
  const idsFile = path.join(dataDir, 'ids.json');
  const reg = readJson(idsFile, {}); // installId -> what that Chrome profile last reported (for "ads" and "ids")
  let regDirty = false;
  let regSavedAt = 0;
  const seenAt = (id) => Math.max((reg[id] && reg[id].at) || 0, (profiles.get(id) && profiles.get(id).at) || 0);
  function saveReg() {
    if (!regDirty) return;
    regDirty = false;
    regSavedAt = Date.now();
    try {
      ids.prune(reg, Date.now());
      writeJson(idsFile, reg);
    } catch (e) {
      log('ids save failed: ' + e.message);
    }
  }
  // what this laptop's window has already opened (for the "new" marks), and a counter that tells the window when anything changed
  const uiFile = path.join(dataDir, 'ui.json');
  const ui = readJson(uiFile, { read: {} });
  if (!ui.read) ui.read = {};
  let rev = 0;
  let uiRev = 0;
  const saveUi = () => {
    try {
      const keep = Object.entries(ui.read).filter(([, at]) => Date.now() - at < 32 * 864e5).slice(-8000);
      ui.read = Object.fromEntries(keep);
      writeJson(uiFile, ui);
    } catch (e) {
      log('ui save failed: ' + e.message);
    }
  };
  const inbox = []; // owner messages that arrived while this laptop was only a backup
  let active = false;
  let dirty = false;
  let startedAt = Date.now();
  let lastScan = 0;
  let scanGap = T.scan;
  let timers = [];
  let flushing = false;
  let lastError = '';
  // what happened lately, for the program's page (no message texts)
  const activity = [];
  const note = (t) => {
    activity.push({ at: Date.now(), t: String(t).slice(0, 200) });
    while (activity.length > 40) activity.shift();
  };

  // laptops seen in the last 14 days with the time each was last heard from
  function laptopList() {
    const m = new Map();
    const put = (n, at) => n && m.set(n, Math.max(at, m.get(n) || 0));
    for (const id of Object.keys(reg)) if (reg[id]) put(reg[id].laptop, seenAt(id));
    profiles.forEach((x) => put(x.laptop, x.at));
    return [...m].map(([name, seen]) => ({ name, seen }));
  }

  const relay = new Relay({
    office,
    state: readJson(stateFile, undefined),
    onChange: () => ((dirty = true), rev++),
    flags: () => ({
      winNotice: cfg.winNotice !== false, maxRem: cfg.maxRem, autoHoldMin: cfg.autoHoldMin,
      autoOn: !!cfg.autoOn, autoWait: cfg.autoWait, autoName: cfg.autoName !== false, phone: cfg.phone, p85: cfg.p85, p26: cfg.p26,
      texts: Object.assign({}, cfg.extTexts || {}, cfg.autoTexts || {})
    }),
    command: (text) => ownerCommand(text),
    statusText: () => {
      const on = [...profiles.values()].filter((p) => Date.now() - p.at < 3 * 60000);
      const laptops = new Set(on.map((p) => p.laptop));
      const others = [...peers.values()].filter((p) => p.ready).map((p) => ROLE[p.rank]);
      return `\u{1F7E2} Chal raha hai: ${ROLE[cfg.rank]}\nBackup / doosre: ${others.join(', ') || 'koi online nahi'}\nOnline: ${officeName ? laptopList().filter((l) => Date.now() - l.seen < ids.ONLINE).length + ' / ' + laptopList().length : laptops.size} laptop, ${on.length} ID\n_Sawal: ads (aaj ke ads) · ids (har laptop ki IDs) · waiting · today · auto on/off${office ? ' \u00b7 alerts on/off_\n_Sirf ek office se: male status \u00b7 ladies ids 3' : ''}_`;
    }
  });

  const idWatch = createIdWatch(relay);
  const watch = createWatch({ relay, laptops: laptopList, label: officeName || 'Office', online: ids.ONLINE });

  const wa = opts.whatsapp({
    authDir: path.join(dataDir, 'whatsapp-login'),
    getOwner: () => cfg.owner,
    log,
    onOwnerMessage: (m) => {
      note('Your WhatsApp message arrived' + (m.quotedId ? ' (a swiped reply)' : '') + (active ? '' : ', this laptop is on standby'));
      if (active) {
        const known = new Set(Object.keys(relay.state.jobs));
        relay.onOwner(m);
        Object.values(relay.state.jobs).forEach((j) => {
          if (known.has(j.id)) return;
          const t = relay.state.tickets[j.code] || {};
          note('Reply #' + j.code + ' waits for ' + (t.laptop || '?') + ' / ' + (t.profile || '?'));
        });
      } else {
        inbox.push(Object.assign({ got: Date.now() }, m));
        while (inbox.length > 50) inbox.shift();
      }
      flush();
    }
  });

  const ready = () => cfg.rank > 0 && wa.info.connected;
  const higher = (p) => p.rank > 0 && (p.rank < cfg.rank || (p.rank === cfg.rank && p.id < cfg.instanceId));
  const activePeer = () => [...peers.values()].filter((p) => p.active && p.misses === 0).sort((a, b) => a.rank - b.rank)[0];

  // ---------- talking to the other bridge laptops ----------
  // how much this program sends to the other laptops (a note for the activity list and the tests)
  const net = { syncBytes: 0, syncCount: 0, syncFull: 0 };
  async function peerFetch(url, pathName, body, ms, gz) {
    const init = { headers: { 'X-API-Key': cfg.apiKey }, signal: AbortSignal.timeout(ms || 2500) };
    if (body) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      let raw = Buffer.from(JSON.stringify(body));
      // packed only for laptops that know how to unpack it (1.5.0 and newer); an older one gets the plain text as before
      if (gz && raw.length > 1500) {
        raw = zlib.gzipSync(raw);
        init.headers['Content-Encoding'] = 'gzip';
      }
      init.body = raw;
      net.syncBytes += raw.length;
    }
    const r = await fetch(url + pathName, init);
    if (!r.ok) throw new Error('http ' + r.status);
    return r.json();
  }
  const myCard = () => `?from=${cfg.instanceId}&rank=${cfg.rank}&port=${server.address().port}&ready=${ready() ? 1 : 0}&active=${active ? 1 : 0}&v=${VERSION}&s=${startedAt}&o=${office}`;
  const sameOffice = (o) => !office || (offices.cleanId(o) || offices.DEFAULT) === office; // a program before 1.8.0 names no office: it is the first one

  async function probe(url, ms) {
    // a laptop not met yet is first asked who it is, without introducing ourselves: a program of the other office must never count us as its backup
    if (office && ![...peers.values()].some((x) => x.url === url)) {
      const w = await peerFetch(url, '/wa/ping', null, ms);
      if (w.app !== 'mm-wa' || !sameOffice(w.office)) return null;
    }
    const j = await peerFetch(url, '/wa/ping' + myCard(), null, ms);
    if (j.app !== 'mm-wa' || j.id === cfg.instanceId || !sameOffice(j.office)) return null;
    const p = { id: j.id, url, rank: j.rank, ready: j.ready, active: j.active, misses: 0, seenAt: Date.now(), v: j.v || '', started: j.started || 0 };
    const before = peers.get(j.id);
    if (before && before.started && before.started !== p.started) sent.delete(j.id); // it started again: it needs everything once more
    peers.set(j.id, p);
    return p;
  }

  function subnetHosts() {
    const nets = new Set();
    const mine = new Set();
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family !== 'IPv4' || a.internal) continue;
        mine.add(a.address);
        if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) nets.add(a.address.split('.').slice(0, 3).join('.'));
      }
    }
    const hosts = [];
    for (const n of nets) for (let i = 1; i < 255; i++) if (!mine.has(n + '.' + i)) hosts.push(n + '.' + i);
    return hosts;
  }
  async function scan() {
    const hosts = subnetHosts();
    let next = 0;
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        while (next < hosts.length) {
          const h = hosts[next++];
          await probe(`http://${h}:${cfg.port}`, 900).catch(() => {});
        }
      })
    );
  }

  async function pullState(p) {
    try {
      const j = await peerFetch(p.url, '/wa/state', null, 6000);
      relay.merge(j.state);
      dirty = true;
      rev++;
    } catch (e) {
      /* it may just have gone off */
    }
  }
  // Sending the backups what changed. The whole book of messages is some hundreds of KB, and it used to go to every
  // backup laptop after every change. Now only the entries that changed since the last good push go (a few KB), packed
  // small, and the whole state follows only every 5 minutes and when a laptop is met for the first time.
  const COLLS = ['tickets', 'jobs', 'seen', 'done', 'out', 'waMap', 'notes', 'ids', 'skips', 'skipped', 'del', 'sys'];
  const sent = new Map(); // peer id -> { sig: {collection: Map(key -> text)}, fullAt }
  let pushing = false;
  let pushAgain = false;
  let pushTimer = null;
  let lastPush = 0;
  function deltaFor(p, forceFull) {
    const mem = sent.get(p.id) || { sig: {}, fullAt: 0 };
    const full = forceFull || Date.now() - mem.fullAt > 5 * 60000;
    const body = { next: relay.state.next, u: relay.state.u };
    const sig = {};
    let n = 0;
    for (const c of COLLS) {
      const src = relay.state[c] || {};
      const had = mem.sig[c];
      const part = {};
      sig[c] = new Map();
      for (const k of Object.keys(src)) {
        const t = JSON.stringify(src[k]);
        sig[c].set(k, t);
        if (full || !had || had.get(k) !== t) (part[k] = src[k]), n++;
      }
      body[c] = part;
    }
    return { body, sig, n, full };
  }
  async function pushState(forceFull) {
    if (pushing) return void (pushAgain = true);
    pushing = true;
    lastPush = Date.now();
    try {
      const list = [...peers.values()].filter((p) => p.misses === 0);
      await Promise.all(
        list.map(async (p) => {
          const d = deltaFor(p, forceFull);
          if (!d.n && !d.full) return;
          try {
            await peerFetch(p.url, '/wa/sync', { state: d.body }, 8000, !!p.v && cmpVer(p.v, '1.5.0') >= 0);
            const old = sent.get(p.id) || { fullAt: 0 };
            sent.set(p.id, { sig: d.sig, fullAt: d.full ? Date.now() : old.fullAt });
            net.syncCount++;
            if (d.full) net.syncFull++;
          } catch (e) {
            /* it may just have gone off: the same changes go again next time */
          }
        })
      );
    } finally {
      pushing = false;
      if (pushAgain) (pushAgain = false), pushSoon();
    }
  }
  function pushSoon() {
    if (pushTimer || pushing) return void (pushAgain = pushAgain || pushing);
    pushTimer = setTimeout(() => {
      pushTimer = null;
      pushState().catch(() => {});
    }, Math.max(50, lastPush + 1500 - Date.now()));
    if (pushTimer.unref) pushTimer.unref();
  }

  async function loop() {
    for (const u of cfg.peers || []) if (![...peers.values()].some((p) => p.url === u)) await probe(u).catch(() => {});
    await Promise.all(
      [...peers.values()].map(async (p) => {
        try {
          await probe(p.url);
        } catch (e) {
          p.misses++;
          if (p.misses >= T.misses) p.ready = p.active = false;
          if (Date.now() - p.seenAt > 15 * 60000) peers.delete(p.id);
        }
      })
    );
    // looking for the other laptops is cheap but it is 250 small requests: slowly, and rarely once they are found
    if (!opts.noScan && Date.now() - lastScan > scanGap) {
      lastScan = Date.now();
      scan().then(
        () => (scanGap = peers.size ? 10 * T.scan : Math.min(scanGap * 2, 15 * T.scan)),
        () => {}
      );
    }
    // who is in charge: the first (lowest number) laptop whose WhatsApp is connected
    const boss = [...peers.values()].some((p) => p.ready && higher(p));
    const should = ready() && !boss && Date.now() - startedAt >= T.startWait;
    if (should && !active) {
      for (const p of peers.values()) if (p.misses === 0) await pullState(p);
      active = true;
      log('now ACTIVE');
      note('This laptop is now in charge of the messages');
      while (inbox.length) {
        const m = inbox.shift();
        if (Date.now() - m.got < 10 * 60000) relay.onOwner(m);
      }
    } else if (!should && active) {
      active = false;
      watch.stop();
      idWatch.stop();
      log('now standby');
      note('This laptop is on standby now (' + (ready() ? 'another laptop is in charge' : 'WhatsApp is not connected') + ')');
      await pushState(true);
    }
    if (active) {
      relay.tick();
      if (office) watch.tick();
      idWatch.tick();
      if (relay.autoCheck()) {
        dirty = true;
        rev++;
        note('Auto reply queued for a customer who has waited');
      }
    } else {
      inbox.splice(0, inbox.length, ...inbox.filter((m) => !relay.state.done[m.id]));
      if (relay.prune()) (dirty = true), rev++;
    }
    scanAlerts();
    await flush();
    save();
    if (regDirty && Date.now() - regSavedAt > 60000) saveReg();
  }

  function save() {
    if (!dirty) return;
    dirty = false;
    try {
      writeJson(stateFile, relay.state);
    } catch (e) {
      log('save failed: ' + e.message);
    }
    if (active) pushSoon();
  }

  // One WhatsApp send may never hold up the others: it has a time limit, a stuck link is started again,
  // and a message that WhatsApp keeps refusing is given up after a few tries.
  const withLimit = (p, ms) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), ms);
      Promise.resolve(p).then(
        (v) => {
          clearTimeout(t);
          resolve(v);
        },
        (e) => {
          clearTimeout(t);
          reject(e);
        }
      );
    });
  async function flush() {
    if (flushing || !active || !wa.info.connected || !cfg.owner) return;
    flushing = true;
    try {
      for (const o of relay.pendingOut().slice(0, 10)) {
        try {
          // If WhatsApp answers only after the program gave up waiting, the message did go: it is marked as delivered then,
          // so nothing that was delivered is sent a second time after the reconnect.
          let gaveUp = false;
          if (!o.waKey && wa.newId) {
            o.waKey = wa.newId() || '';
            dirty = true;
          }
          const sending = wa.send(o.text, o.waKey || undefined);
          sending.then(
            (late) => {
              if (gaveUp && !o.sent) {
                relay.markOut(o.id, late);
                save();
                log('a WhatsApp message that looked stuck was delivered after all: not sent again');
              }
            },
            () => {}
          );
          const id = await withLimit(sending, T.sendLimit).catch((e) => {
            if (e && e.message === 'timeout') gaveUp = true;
            throw e;
          });
          relay.markOut(o.id, id);
          lastError = '';
          save();
        } catch (e) {
          o.tries = (o.tries || 0) + 1;
          dirty = true;
          lastError = 'A message could not be sent through WhatsApp: ' + e.message;
          log(lastError);
          if (e.message === 'timeout') {
            note('WhatsApp did not answer for ' + Math.round(T.sendLimit / 1000) + ' s: connecting to WhatsApp again');
            if (wa.reset) wa.reset();
            break;
          }
          if (!wa.info.connected) break;
          if (o.tries >= 6) {
            relay.markOut(o.id, '');
            o.dead = true;
            note('A WhatsApp message was refused 6 times and was given up' + (o.code ? ' (#' + o.code + ')' : ''));
          }
          continue;
        }
        await new Promise((r) => setTimeout(r, T.flushGap));
      }
    } catch (e) {
      lastError = 'A message could not be sent through WhatsApp: ' + e.message;
      log(lastError);
    } finally {
      flushing = false;
    }
  }


  // ---------- the owner's WhatsApp questions: waiting, today, auto (ads and ids are in ids.js) ----------
  const money = (p) => (p ? '\u00a3' + Number(p).toLocaleString('en-GB') : '');
  function ownerCommand(text) {
    const t = String(text || '').trim();
    const base = ids.command(t, reg, seenAt, Date.now());
    if (base) return base;
    if (/^waiting$/i.test(t)) {
      const list = relay.waitingList();
      if (!list.length) return '\u2705 Koi customer jawab ke intezar mein nahi.';
      const now = Date.now();
      const lines = list.slice(0, 15).map((r) => {
        const k = autoreply.sizeOf(r.title);
        const mins = Math.max(0, Math.floor((now - r.lastAt) / 60000));
        return relay.tag(r.code) + ' ' + r.name + ' \u00b7 ' + (r.laptop || 'Laptop') + (k ? ' \u00b7 ' + k + 'kVA' : '') + (r.price ? ' ' + money(r.price) : '') + ' \u00b7 ' + (mins >= 60 ? Math.floor(mins / 60) + ' ghanta ' + (mins % 60) + ' min' : mins + ' min') + (r.hot ? ' \u{1F525}' : '') + (r.auto === 'sent' ? ' \u{1F916}' : '');
      });
      if (list.length > 15) lines.push('... aur ' + (list.length - 15) + ' customer');
      return ['\u23F3 *Jawab ke intezar mein: ' + list.length + '*', '_Sabse purana sabse upar_', '', ...lines, '', '_Jawab: us customer ka message swipe karein_'].join('\n');
    }
    if (/^today$/i.test(t)) {
      const x = relay.todayStats();
      return ['\u{1F4C5} *Aaj ka hisaab*', 'Naye customer message: ' + x.fresh, 'Jawab diye (chat): ' + x.replied, 'Average jawab ka waqt: ' + (x.avgMin === null ? '-' : x.avgMin + ' min'), 'Abhi intezar mein: ' + x.waiting + (x.hot ? ' (\u{1F525} garam: ' + x.hot + ')' : '')].join('\n');
    }
    const al = office && /^alerts(?:\s+(on|off))?$/i.exec(t);
    if (al) {
      if (al[1]) watch.setOn(al[1].toLowerCase() === 'on');
      return watch.isOn() ? '\u{1F514} Laptop band hone ki ittila *ON* hai (raat 12 se subah 9 tak khamosh).\nBand karne ke liye: alerts off' : '\u{1F515} Laptop band hone ki ittila *OFF* hai.\nChalane ke liye: alerts on';
    }
    const m = /^auto(?:\s+(on|off))?$/i.exec(t);
    if (m) {
      if (m[1]) {
        cfg.autoOn = m[1].toLowerCase() === 'on';
        uiRev++;
        writeJson(cfgFile, cfg);
        note('Auto reply switched ' + (cfg.autoOn ? 'on' : 'off') + ' from WhatsApp');
      }
      return cfg.autoOn ? '\u{1F916} Auto reply *ON* hai: customer ko ' + cfg.autoWait + ' minute jawab na mile to program khud sahi jawab bhejta hai.\nBand karne ke liye: auto off' : '\u{1F916} Auto reply *OFF* hai.\nChalane ke liye: auto on';
    }
    return null;
  }

  // ---------- alerts for the helper on this laptop (sound + Windows notification) ----------
  const alerts = [];
  let alertSeq = 0;
  let helperAt = 0;
  let helperVer = '';
  let testRun = null;
  let wantOpen = null;
  const alerted = new Map(); // ticket code -> last reminder time that was announced
  const helperAlive = () => Date.now() - helperAt < 15000;
  const pushAlert = (a) => {
    a.seq = ++alertSeq;
    a.at = Date.now();
    alerts.push(a);
    while (alerts.length > 40) alerts.shift();
    return a;
  };
  const seedAlerts = () => Object.values(relay.state.tickets).forEach((t) => alerted.set(t.code, { rem: t.rem || 0 }));
  function alertFor(t, kind) {
    const hot = kind === 'new' && !!t.hot;
    const sound = cfg.sound !== false ? (hot ? cfg.soundHot : kind === 'reminder' ? cfg.soundReminder : cfg.soundNew) : '';
    const ad = [autoreply.sizeOf(t.title) ? autoreply.sizeOf(t.title) + 'kVA' : t.title, t.price ? money(t.price) : ''].filter(Boolean).join(' \u00b7 ');
    const toast =
      cfg.desktop !== false
        ? {
            title: (hot ? '\u{1F525} Hot customer \u00b7 ' : kind === 'reminder' ? 'Still waiting \u00b7 ' : 'New message \u00b7 ') + (t.name || 'Customer'),
            body: (t.laptop || 'Laptop') + ' \u00b7 ' + (t.profile || 'ID') + (ad ? '\n' + ad : '') + '\n' + String(t.text || '').slice(0, 140)
          }
        : null;
    if (!sound && !toast) return null;
    return { kind: hot ? 'hot' : kind, sound, volume: cfg.volume, toast, key: threadKey(t), code: t.code };
  }
  function scanAlerts() {
    const now = Date.now();
    for (const t of Object.values(relay.state.tickets)) {
      const a = alerted.get(t.code);
      if (!a) {
        alerted.set(t.code, { rem: t.rem || 0 });
        if (now - t.at < 2 * 60e3 && !(t.fb && t.fb >= t.at)) {
          const al = alertFor(t, 'new');
          if (al) pushAlert(al);
        }
      } else if ((t.rem || 0) > a.rem) {
        a.rem = t.rem;
        if (now - t.rem < 2 * 60e3) {
          const al = alertFor(t, 'reminder');
          if (al) pushAlert(al);
        }
      }
    }
    if (alerted.size > 3000) for (const k of alerted.keys()) if (!relay.state.tickets[k]) alerted.delete(k);
  }
  seedAlerts();

  // ---------- program updates ----------
  const updater = createUpdater({
    appDir: __dirname,
    dataDir,
    version: VERSION,
    log,
    note,
    getCfg: () => cfg,
    busy: () => relay.waitingJobs().length > 0 || relay.pendingOut().length > 0 || flushing,
    restart: opts.restart || (() => process.exit(0)),
    publicKey: opts.updatePublicKey,
    fetch: opts.updateFetch
  });

  // ---------- replies and mute from the window ----------
  // Only the laptop in charge creates the job; a backup laptop hands the request over and takes the answer back.
  function pick(code) {
    const t = relay.state.tickets[Number(code)];
    const state = { tickets: {}, jobs: {}, notes: relay.state.notes || {}, u: relay.state.u };
    if (!t) return state;
    const lat = relay.latestOf(t);
    for (const x of Object.values(relay.state.tickets)) if (x.code === t.code || x.code === lat.code) state.tickets[x.code] = x;
    for (const j of Object.values(relay.state.jobs)) if (j.code === lat.code || j.code === t.code) state.jobs[j.id] = j;
    return state;
  }
  function doWindow(a) {
    if (a.action === 'note') {
      const ok = relay.setNote(a.key, a.text, a.star);
      save();
      return { ok };
    }
    if (a.action === 'delete') {
      const items = (Array.isArray(a.items) ? a.items : []).slice(0, 500).map((x) => ({ key: String((x && x.key) || '').slice(0, 200), at: x && x.at != null ? Number(x.at) : null }));
      const r = relay.deleteThreads(items);
      if (r.deleted) {
        note(r.deleted + (r.deleted === 1 ? ' chat' : ' chats') + ' deleted from a window' + (r.busy || r.fresh ? ' (' + (r.busy + r.fresh) + ' kept)' : ''));
        log('window delete: ' + r.deleted + ' chats, ' + r.tickets + ' tickets, kept ' + r.busy + ' busy + ' + r.fresh + ' new');
      }
      save();
      return r;
    }
    if (a.action === 'mute') {
      const ok = relay.setMuted(a.code, !!a.on);
      if (ok) note((a.on ? 'Reminders stopped' : 'Reminders resumed') + ' for #' + a.code + ' from a window');
      save();
      return { ok };
    }
    if (a.action === 'resend') {
      const rr = relay.resend(String(a.job || ''), { by: a.by, confirm: !!a.confirm });
      if (rr.ok) {
        note('Reply #' + rr.code + ' sent again (Resend, ' + (a.by || '?') + ')');
        log('reply #' + rr.code + ' Resend pressed in a window (' + (a.by || '?') + ')');
      }
      save();
      flush();
      return rr;
    }
    const r = relay.onWindow(a.req || {});
    if (r.ok) note('Reply #' + r.code + ' written in a window (' + ((a.req && a.req.by) || '?') + ')');
    save();
    flush();
    return r;
  }
  async function viaChief(a) {
    if (active) return doWindow(a);
    const boss = activePeer();
    if (!boss) return { ok: false, error: 'nochief' };
    try {
      const j = await peerFetch(boss.url, '/wa/win', a, 8000);
      if (j.state) {
        relay.merge(j.state);
        dirty = true;
        rev++;
      }
      return j.result || { ok: false, error: 'nochief' };
    } catch (e) {
      return { ok: false, error: 'nochief' };
    }
  }

  // ---------- web server ----------
  const reply = (res, code, body, type) => {
    res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      let n = 0;
      const chunks = [];
      req.on('data', (c) => {
        n += c.length;
        if (n > 8e6) req.destroy();
        else chunks.push(c);
      });
      req.on('end', () => {
        try {
          let buf = Buffer.concat(chunks);
          if (/gzip/i.test(req.headers['content-encoding'] || '')) buf = zlib.gunzipSync(buf, { maxOutputLength: 32e6 });
          resolve(JSON.parse(buf.toString('utf8') || '{}'));
        } catch (e) {
          reject(e);
        }
      });
      req.on('error', reject);
    });
  const sameKey = (k) => {
    const a = Buffer.from(String(k || ''));
    const b = Buffer.from(cfg.apiKey);
    return b.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const isLocal = (req) => {
    const ip = req.socket.remoteAddress;
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    return (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') && (host === 'localhost' || host === '127.0.0.1');
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    // settings page with the QR code: only on this laptop itself
    if (p === '/' || p.startsWith('/ui/')) {
      if (!isLocal(req)) return reply(res, 403, { error: 'only on this laptop' });
      if (p === '/') return reply(res, 200, fs.readFileSync(path.join(__dirname, 'page.html'), 'utf8'), 'text/html; charset=utf-8');
      if (p === '/ui/icon.png' || p === '/favicon.ico') {
        try {
          const buf = fs.readFileSync(path.join(__dirname, 'icon.png'));
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
          return res.end(buf);
        } catch (e) {
          return reply(res, 404, { error: 'not found' });
        }
      }
      if (p.startsWith('/ui/fonts/')) {
        const name = p.slice(10);
        if (!/^[a-z0-9-]+\.woff2$/.test(name)) return reply(res, 404, { error: 'not found' });
        try {
          const buf = fs.readFileSync(path.join(__dirname, 'fonts', name));
          res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=31536000' });
          return res.end(buf);
        } catch (e) {
          return reply(res, 404, { error: 'not found' });
        }
      }
      if (p === '/ui/sounds') return reply(res, 200, { list: sounds.list(), current: { new: cfg.soundNew, reminder: cfg.soundReminder, hot: cfg.soundHot }, volume: cfg.volume });
      if (p === '/ui/alerts') {
        helperAt = Date.now();
        helperVer = url.searchParams.get('v') || '';
        const after = Number(url.searchParams.get('after'));
        const out = { seq: alertSeq, version: VERSION, alerts: [] };
        if (after >= 0 && after <= alertSeq) out.alerts = alerts.filter((a) => a.seq > after);
        return reply(res, 200, out);
      }
      if (p === '/ui/test-result') return reply(res, 200, { run: testRun, helper: helperAlive() });
      if (p === '/ui/update') return reply(res, 200, updater.status());
      if (p === '/ui/settings') {
        const texts = {};
        for (const k of Object.keys(autoreply.DEFAULTS.texts)) texts[k] = { def: autoreply.DEFAULTS.texts[k], now: (cfg.autoTexts && cfg.autoTexts[k]) || (cfg.extTexts && cfg.extTexts[k]) || autoreply.DEFAULTS.texts[k], mine: !!(cfg.autoTexts && cfg.autoTexts[k]) };
        return reply(res, 200, {
          soundNew: cfg.soundNew, soundReminder: cfg.soundReminder, soundHot: cfg.soundHot, volume: cfg.volume, quickOn: !!cfg.quickOn, maxRem: cfg.maxRem,
          autoOn: !!cfg.autoOn, autoWait: cfg.autoWait, autoName: cfg.autoName !== false, autoHoldMin: cfg.autoHoldMin, phone: cfg.phone, p85: cfg.p85, p26: cfg.p26,
          updAuto: cfg.updAuto !== false, updHours: cfg.updHours, texts, kinds: autoreply.AUTO_OK.map((k) => ({ id: k, label: autoreply.LABEL[k] }))
        });
      }
      if (p === '/ui/threads') {
        const ver = [startedAt, rev, uiRev, active ? 1 : 0, Math.floor(Date.now() / 60000)].join('.');
        const open = url.searchParams.get('open') || '';
        // laptops that reported lately (any of its IDs in the last 10 minutes) out of every laptop seen in the last 14 days
        const lapAll = new Set(), lapOn = new Set(), nowMs = Date.now();
        Object.keys(reg).forEach((id) => { const r = reg[id]; if (r && r.laptop) { lapAll.add(r.laptop); if (nowMs - seenAt(id) < ids.ONLINE) lapOn.add(r.laptop); } });
        profiles.forEach((pr) => { if (pr.laptop) { lapAll.add(pr.laptop); if (nowMs - pr.at < ids.ONLINE) lapOn.add(pr.laptop); } });
        const lapOff = [...lapAll].filter((x) => !lapOn.has(x)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
        const out = {
          laptops: { on: lapOn.size, all: lapAll.size, off: lapOff.slice(0, 6) },
          office: officeName, officeWord: office ? offices.OFFICES[office].word : '',
          v: ver, active, canReply: active || !!activePeer(), rank: cfg.rank, quick: cfg.quick, quickOn: !!cfg.quickOn, sound: cfg.sound !== false, desktop: cfg.desktop !== false, winNotice: cfg.winNotice !== false,
          helper: helperAlive(), maxRem: cfg.maxRem, autoOn: !!cfg.autoOn, soundNew: cfg.soundNew, soundReminder: cfg.soundReminder, soundHot: cfg.soundHot, volume: cfg.volume,
          want: wantOpen && Date.now() - wantOpen.at < 60000 ? { key: wantOpen.key, n: wantOpen.n } : null
        };
        if (url.searchParams.get('v') === ver) out.same = true;
        else {
          const th = relay.threads(ui.read);
          out.rows = th.rows.slice(0, 400);
          out.stats = th.stats;
        }
        if (open && url.searchParams.get('dv') !== open + '@' + ver) {
          out.dv = open + '@' + ver;
          out.detail = relay.threadDetail(open);
        }
        return reply(res, 200, out);
      }
      if (p === '/ui/status') {
        let qr = '';
        if (wa.info.qr) qr = await require('qrcode').toDataURL(wa.info.qr, { margin: 2, width: 280 });
        const on = [...profiles.values()].filter((x) => Date.now() - x.at < 3 * 60000);
        return reply(res, 200, {
          version: VERSION,
          office: officeName,
          helper: helperAlive(),
          helperVersion: helperVer,
          rank: cfg.rank,
          owner: cfg.owner,
          qr,
          linked: wa.info.linked,
          connected: wa.info.connected,
          number: wa.info.number,
          error: wa.info.error || lastError,
          active,
          peers: [...peers.values()].map((x) => ({ rank: x.rank, url: x.url, ready: x.ready, active: x.active, online: x.misses === 0 })),
          ids: on.length,
          laptops: new Set(on.map((x) => x.laptop)).size,
          waiting: relay.pendingOut().length,
          activity: activity.slice(-25),
          jobs: relay.waitingJobs().map((j) => {
            const sec = (x) => (x ? Math.round((Date.now() - x) / 1000) : null);
            const byId = jobPolls.get(j.installId);
            let byName = 0;
            jobPolls.forEach((x) => {
              if (x.laptop === j.laptop && x.profile === j.profile && x.at > byName) byName = x.at;
            });
            return { code: j.code, name: j.name, laptop: j.laptop, profile: j.profile, status: j.status, ageSec: j.ageSec, idPollSec: sec(byId && byId.at), namePollSec: sec(byName) };
          })
        });
      }
      const origin = req.headers.origin;
      if (req.method !== 'POST' || req.headers['x-mm-ui'] !== '1' || (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) return reply(res, 403, { error: 'no' });
      const body = await readBody(req);
      if (p === '/ui/save') {
        for (const k of ['sound', 'winNotice', 'desktop', 'quickOn', 'autoOn', 'autoName', 'updAuto']) if (typeof body[k] === 'boolean') cfg[k] = body[k];
        for (const k of ['soundNew', 'soundReminder', 'soundHot']) if (typeof body[k] === 'string' && sounds.SOUNDS[body[k]]) cfg[k] = body[k];
        const num = (k, lo, hi) => {
          const v = Number(body[k]);
          if (body[k] !== undefined && body[k] !== '' && Number.isFinite(v) && v >= lo && v <= hi) cfg[k] = Math.round(v * 100) / 100;
        };
        num('volume', 0, 100);
        num('maxRem', 0, 5);
        num('autoWait', 1, 60);
        num('autoHoldMin', 1, 720);
        num('p85', 1, 100000);
        num('p26', 1, 100000);
        num('updHours', 1, 48);
        if (typeof body.phone === 'string' && body.phone.trim().length >= 6 && body.phone.trim().length <= 24) cfg.phone = body.phone.trim();
        if (body.autoOn === true) note('Auto reply switched on');
        uiRev++;
        if ([1, 2, 3].includes(Number(body.rank))) cfg.rank = Number(body.rank);
        const o = normOwner(body.owner);
        if (o.length >= 10 && o.length <= 15) cfg.owner = o;
        writeJson(cfgFile, cfg);
        return reply(res, 200, { ok: true });
      }
      if (p === '/ui/reply') {
        const code = Number(body.code);
        if (!code) return reply(res, 200, { ok: false, error: 'gone' });
        return reply(res, 200, await viaChief({ action: 'reply', req: { code, text: String(body.text || ''), force: !!body.force, again: !!body.again, by: ROLE[cfg.rank] } }));
      }
      if (p === '/ui/resend') return reply(res, 200, await viaChief({ action: 'resend', code: Number(body.code), job: String(body.job || '').slice(0, 60), confirm: !!body.confirm, by: ROLE[cfg.rank] }));
      if (p === '/ui/delete') {
        const items = (Array.isArray(body.items) ? body.items : []).slice(0, 500).map((x) => ({ key: String((x && x.key) || '').slice(0, 200), at: x && x.at != null && Number.isFinite(Number(x.at)) ? Number(x.at) : null })).filter((x) => x.key);
        if (!items.length) return reply(res, 200, { ok: false, error: 'none' });
        const r = await viaChief({ action: 'delete', items });
        if (r && r.ok) { uiRev++; }
        return reply(res, 200, r);
      }
      if (p === '/ui/mute') return reply(res, 200, await viaChief({ action: 'mute', code: Number(body.code), on: !!body.on }));
      if (p === '/ui/read') {
        const key = String(body.key || '').slice(0, 200);
        if (key) {
          ui.read[key] = Date.now();
          uiRev++;
          saveUi();
        }
        return reply(res, 200, { ok: true });
      }
      if (p === '/ui/quick') {
        const list = (Array.isArray(body.list) ? body.list : [])
          .slice(0, 12)
          .map((q) => ({ label: String((q && q.label) || '').trim().slice(0, 30), text: String((q && q.text) || '').trim().slice(0, 600) }))
          .filter((q) => q.label && q.text);
        cfg.quick = list;
        uiRev++;
        writeJson(cfgFile, cfg);
        return reply(res, 200, { ok: true });
      }
      if (p === '/ui/autotexts') {
        const t = body.texts && typeof body.texts === 'object' ? body.texts : {};
        cfg.autoTexts = cfg.autoTexts || {};
        for (const k of Object.keys(autoreply.DEFAULTS.texts)) {
          if (typeof t[k] !== 'string') continue;
          const v = t[k].replace(/\r/g, '').trim().slice(0, 900);
          if (!v || v === autoreply.DEFAULTS.texts[k]) delete cfg.autoTexts[k];
          else cfg.autoTexts[k] = v;
        }
        uiRev++;
        writeJson(cfgFile, cfg);
        return reply(res, 200, { ok: true });
      }
      if (p === '/ui/note') return reply(res, 200, await viaChief({ action: 'note', key: String(body.key || '').slice(0, 200), text: String(body.text || '').slice(0, 400), star: !!body.star }));
      if (p === '/ui/open') {
        let key = String(body.key || '');
        try {
          key = decodeURIComponent(key);
        } catch (e) {}
        wantOpen = { key: key.slice(0, 200), at: Date.now(), n: (wantOpen ? wantOpen.n : 0) + 1 };
        return reply(res, 200, { ok: true });
      }
      if (p === '/ui/sound-test') {
        const nm = sounds.SOUNDS[body.name] ? body.name : cfg.soundNew;
        if (!helperAlive()) return reply(res, 200, { ok: true, helper: false });
        pushAlert({ kind: 'sound', sound: nm, volume: Number.isFinite(Number(body.volume)) ? Number(body.volume) : cfg.volume, toast: null, key: '' });
        return reply(res, 200, { ok: true, helper: true });
      }
      if (p === '/ui/alert-result') {
        if (testRun && body.id === testRun.id) {
          if (body.sound) testRun.sound = body.sound;
          if (body.toast) testRun.toast = body.toast;
        }
        return reply(res, 200, { ok: true });
      }
      if (p === '/ui/test-all') {
        const id = 't' + Date.now();
        testRun = { id, at: Date.now(), sound: null, toast: null, whatsapp: null };
        pushAlert({ id, test: true, kind: 'test', sound: cfg.soundNew, volume: cfg.volume, toast: { title: 'Test notification', body: 'If you can read this and heard the sound, alerts work on this laptop.' }, key: '' });
        wa.send('\u2705 Test: sound, Windows notification and WhatsApp (' + (officeName ? officeName + ', ' : '') + ROLE[cfg.rank] + ').').then(
          () => (testRun.whatsapp = { ok: true }),
          (e) => (testRun.whatsapp = { ok: false, error: e.message })
        );
        return reply(res, 200, { ok: true, id, helper: helperAlive() });
      }
      if (p === '/ui/update/check') return reply(res, 200, await updater.check({ manual: true, lookOnly: true }));
      if (p === '/ui/update/now') return reply(res, 200, await updater.check({ manual: true, install: true }));
      if (p === '/ui/update/rollback') return reply(res, 200, updater.rollback());
      if (p === '/ui/relink') {
        await wa.relink();
        return reply(res, 200, { ok: true });
      }
      if (p === '/ui/test') {
        try {
          await wa.send('\u2705 Test: Marketplace WhatsApp is running (' + (officeName ? officeName + ', ' : '') + ROLE[cfg.rank] + ').');
          return reply(res, 200, { ok: true });
        } catch (e) {
          return reply(res, 200, { ok: false, error: e.message });
        }
      }
      return reply(res, 404, { error: 'not found' });
    }

    if (!sameKey(req.headers['x-api-key'])) return reply(res, 401, { error: 'key' });

    if (p === '/wa/ping') {
      const from = url.searchParams.get('from');
      if (from && !sameOffice(url.searchParams.get('o'))) return reply(res, 409, { ok: false, app: 'mm-wa', office, error: 'other office' });
      if (from && from !== cfg.instanceId) {
        const ip = String(req.socket.remoteAddress).replace(/^::ffff:/, '');
        const known = peers.get(from);
        const addr = (known && known.url) || `http://${ip.includes(':') ? '[' + ip + ']' : ip}:${Number(url.searchParams.get('port')) || cfg.port}`;
        const started = Number(url.searchParams.get('s')) || 0;
        if (known && known.started && started && known.started !== started) sent.delete(from);
        peers.set(from, { id: from, url: addr, rank: Number(url.searchParams.get('rank')), ready: url.searchParams.get('ready') === '1', active: url.searchParams.get('active') === '1', misses: 0, seenAt: Date.now(), v: url.searchParams.get('v') || '', started });
      }
      const boss = activePeer();
      return reply(res, 200, { ok: true, app: 'mm-wa', office, v: VERSION, started: startedAt, id: cfg.instanceId, rank: cfg.rank, ready: ready(), active, activeUrl: active ? null : (boss && boss.url) || null });
    }
    if (p === '/wa/state') return reply(res, 200, { state: relay.state });
    if (p === '/wa/replies' && req.method === 'POST') {
      // the extension's Reply helper can hand its texts over; they are used by the auto reply (a text edited here wins)
      const b = await readBody(req);
      const t = {};
      for (const k of Object.keys(autoreply.DEFAULTS.texts)) if (b.texts && typeof b.texts[k] === 'string' && b.texts[k].trim()) t[k] = b.texts[k].slice(0, 900);
      cfg.extTexts = t;
      writeJson(cfgFile, cfg);
      return reply(res, 200, { ok: true, n: Object.keys(t).length });
    }
    if (p === '/wa/win' && req.method === 'POST') {
      const b = await readBody(req);
      if (!active) return reply(res, 409, { ok: false, standby: true });
      const result = doWindow(b);
      // a delete hands back the list of deleted ticket numbers, so a backup laptop drops the chats at once
      const st = b.action === 'delete' ? { tickets: {}, jobs: {}, del: relay.state.del, u: relay.state.u } : pick(b.action === 'mute' || b.action === 'resend' ? b.code : (b.req || {}).code);
      return reply(res, 200, { ok: true, result, state: st });
    }
    if (p === '/wa/sync' && req.method === 'POST') {
      const body = await readBody(req);
      relay.merge(body.state);
      dirty = true;
      rev++;
      return reply(res, 200, { ok: true });
    }

    // from the extension (only the laptop in charge takes these)
    const seeProfile = (id, laptop, profile) => id && profiles.set(String(id), { at: Date.now(), laptop: String(laptop || ''), profile: String(profile || '') });
    if (p === '/wa/msg' && req.method === 'POST') {
      const b = await readBody(req);
      if (!active) return reply(res, 409, { ok: false, standby: true });
      seeProfile(b.installId, b.laptop, b.profile);
      relay.onReplied(b.installId, b.replied, b.repliedChats);
      relay.onAlerts(b.alerts, b);
      const nextBefore = relay.state.next;
      const reminded = [];
      for (const it of (b.items || []).slice(0, 20)) {
        const c = relay.onCustomer(Object.assign({}, it, { installId: b.installId, laptop: b.laptop, profile: b.profile, idNo: it.idNo != null && it.idNo !== '' ? it.idNo : b.idNo }));
        if (it.again && c) reminded.push(c);
      }
      scanAlerts();
      if (reminded.length) note((b.laptop || '?') + ' / ' + (b.profile || '?') + ': reminder for #' + reminded.join(', #') + ' (not answered yet)');
      if ((b.items || []).filter((it) => !it.again).length) note((b.laptop || '?') + ' / ' + (b.profile || '?') + ': ' + b.items.filter((it) => !it.again).length + ' customer message' + (b.items.filter((it) => !it.again).length === 1 ? '' : 's') + (relay.state.next !== nextBefore ? ' (new: #' + nextBefore + (relay.state.next - 1 > nextBefore ? '-#' + (relay.state.next - 1) : '') + ')' : ' (already known)'));
      save();
      flush();
      return reply(res, 200, { ok: true, skips: relay.skipsFor(b.installId, b.laptop, b.profile) });
    }
    if (p === '/wa/report' && req.method === 'POST') {
      const b = await readBody(req);
      if (!active) return reply(res, 409, { ok: false, standby: true });
      seeProfile(b.installId, b.laptop, b.profile);
      if (ids.record(reg, b, Date.now())) regDirty = true;
      idWatch.report(b);
      return reply(res, 200, { ok: true });
    }
    if (p === '/wa/jobs') {
      if (!active) return reply(res, 409, { ok: false, standby: true });
      const i = url.searchParams.get('i');
      seeProfile(i, url.searchParams.get('laptop'), url.searchParams.get('profile'));
      jobPolls.set(String(i), { at: Date.now(), laptop: String(url.searchParams.get('laptop') || ''), profile: String(url.searchParams.get('profile') || '') });
      const jobs = relay.claimJobs(i, url.searchParams.get('laptop'), url.searchParams.get('profile'), { att: /^(1|true|yes)$/i.test(String(url.searchParams.get('att') || '')) });
      if (jobs.length) {
        note('Reply #' + jobs.map((j) => j.code).join(', #') + ' taken by ' + (url.searchParams.get('laptop') || '?') + ' / ' + (url.searchParams.get('profile') || '?'));
        for (const j of jobs) log('reply #' + j.code + ' try ' + j.attempt + ' handed to ' + (url.searchParams.get('laptop') || '?') + ' / ' + (url.searchParams.get('profile') || '?'));
      }
      save();
      return reply(res, 200, { ok: true, jobs, skips: relay.skipsFor(i, url.searchParams.get('laptop'), url.searchParams.get('profile')) });
    }
    if (p === '/wa/result' && req.method === 'POST') {
      const b = await readBody(req);
      if (!active) return reply(res, 409, { ok: false, standby: true });
      const before = relay.state.jobs[b.id] ? { n: relay.state.jobs[b.id].n || 1, status: relay.state.jobs[b.id].status } : null;
      const taken = relay.onResult(b);
      {
        const j = relay.state.jobs[b.id];
        const t = j && relay.state.tickets[j.code];
        const att = (before && before.n) || (j && j.n) || 1;
        const where = t ? (t.laptop || '?') + ' / ' + (t.idNo ? 'ID ' + t.idNo : t.profile || '?') : '?';
        const answer = b.ok ? (b.unconfirmed ? 'sent, not seen in the chat' : 'sent') : 'NOT sent, reason=' + String(b.reason || '?').slice(0, 20) + (b.detail ? ', detail=' + String(b.detail).replace(/\s+/g, ' ').slice(0, 160) : '');
        const next = !taken ? ' (ignored: late answer)' : j && j.status === 'queued' ? ' -> one more try after ' + Math.round(Math.max(0, (j.notBefore || 0) - Date.now()) / 1000) + ' s' : j && j.status === 'failed' ? ' -> final, owner told' : '';
        log('reply #' + (j ? j.code : '?') + ' try ' + att + ' on ' + where + ': ' + answer + next);
        note('Reply #' + (j ? j.code : '?') + (b.ok ? ' sent on Facebook' : ' not sent: ' + String(b.reason || '?').slice(0, 20) + (b.detail ? ' (' + String(b.detail).slice(0, 60) + ')' : '')) + (att > 1 ? ' [try ' + att + ']' : '') + (j && j.status === 'queued' ? ', trying once more' : ''));
      }
      save();
      flush();
      return reply(res, 200, { ok: true });
    }
    return reply(res, 404, { error: 'not found' });
  }

  const server = http.createServer((req, res) => handle(req, res).catch((e) => (log('request error: ' + e.message), reply(res, 500, { error: 'error' }))));

  return {
    cfg,
    relay,
    wa,
    server,
    peers,
    net,
    isActive: () => active,
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(opts.port === undefined ? cfg.port : opts.port, () => {
          startedAt = Date.now();
          wa.start();
          if (!opts.noUpdate) updater.start(opts.updateFirstMs);
          let busy = false;
          timers.push(
            setInterval(async () => {
              if (busy) return;
              busy = true;
              try {
                await loop();
              } catch (e) {
                log('loop: ' + e.message);
              } finally {
                busy = false;
              }
            }, T.loop)
          );
          resolve(server.address().port);
        });
      });
    },
    stop() {
      timers.forEach(clearInterval);
      timers = [];
      clearTimeout(pushTimer);
      saveReg();
      updater.stop();
      wa.stop();
      server.closeAllConnections();
      return new Promise((r) => server.close(r));
    }
  };
}

module.exports = { createBridge, normOwner };
