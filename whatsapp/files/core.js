'use strict';
// The relay's memory and rules. No network in here, so it can be tested on its own.
const crypto = require('crypto');
const { hotKind, build: autoBuild } = require('./autoreply');

const offices = require('./office');

const DAY = 864e5;
const KEEP_DAYS = 30; // 1.7.2: the chats stay this long (it was 3 days)
const WARN_AFTER = 3 * 60e3;      // reply not picked up: tell the owner
const EXPIRE_AFTER = 30 * 60e3;   // give up (a very late reply would confuse the customer)
const SEND_TIMEOUT = 9 * 60e3;    // picked up but no answer: unknown, never sent twice (the extension's own longest try is about 8.5 minutes)
const OWNER_MAX_AGE = 10 * 60e3;  // replies older than this are not sent
const OWNER_FORGET = 12 * 3600e3; // and very old ones (delivered again after a long time off) are not even mentioned
const SEEN_KEEP = 12 * 3600e3;
const ITEM_KEEP = 48 * 3600e3;   // an item id the extension sent is remembered this long: the same id again is never shown twice
const SKIP_KEEP = 24 * 3600e3;   // a skip is told to the extension for this long (so it is not lost when the internet was down)
const RETRY_MIN = 2 * 60e3;       // a failed reply is tried once more, never sooner than this
const MAX_RETRY = 1;              // ... and only once
// The extension says for these reasons that nothing was typed or sent, so one more try cannot reach the customer twice.
const SAFE_RETRY = new Set(['tab', 'yield', 'nochat', 'draft']);
// For these the message may already be on the customer's screen: a manual Resend has to be confirmed first.
const RISKY = new Set(['type', 'nosend', 'fberror', 'unsure', 'offline', 'already']);

const REASONS = {
  nochat: 'us customer ki chat nahi mili',
  samename: 'is naam ke 2 customer hain, laptop pe check karwayein',
  draft: 'message box mein pehle se kuch likha hua hai',
  type: 'message box mein sahi type nahi hua',
  nosend: 'Facebook ne Send nahi kiya',
  fberror: 'Facebook ne "not sent" dikhaya',
  login: 'yeh ID logout / checkpoint pe hai',
  tab: 'Facebook page load nahi hua (VPN / internet check karein)'
};

// Plain reasons for the owner. {at} = "on ID 7 (Laptop 03)".
const REASON_EN = {
  nochat: 'chat not found {at}',
  samename: 'two customers with this name were found {at}',
  draft: 'the message box already had text in it {at}',
  type: 'the text could not be typed into the message box {at}',
  nosend: 'Facebook did not send it {at}',
  fberror: 'Facebook showed \u201cnot sent\u201d {at}',
  login: '{id} is logged out or at a checkpoint ({lap})',
  tab: 'the Facebook page did not load {at}',
  yield: 'the ID was busy (someone was working in it) {at}'
};

const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const stripTime = (s) => String(s || '').replace(/\s*[\u00b7\u2022]\s*[^\u00b7\u2022]{1,14}$/, '');
const norm = (s) => stripTime(clip(s, 500)).toLowerCase();

// Same customer text? The chat list may show a shortened copy ("Is it still avai...").
function sameText(a, b) {
  if (a === b) return true;
  const cut = (s) => s.replace(/(\u2026|\.\.\.)$/, '').trim();
  const x = cut(a), y = cut(b);
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  const truncated = x !== a || y !== b;
  return (s.length >= 25 || (truncated && s.length >= 8)) && l.startsWith(s);
}

// The extension sends the ad as one WhatsApp line: "*£1450* · *26kVA* · Ad title" ("*price pata nahi*" when unknown).
// The window shows the title and the price on their own.
function parseItem(item, price) {
  const parts = String(item || '').split(/\s*\u00b7\s*/).map((p) => p.replace(/\*/g, '').trim()).filter(Boolean);
  let p = Number(price) || 0;
  const rest = [];
  const flat = (x) => x.replace(/\s/g, '').toLowerCase();
  for (const part of parts) {
    const m = /^\u00a3\s*([\d,]+(?:\.\d+)?)$/.exec(part);
    if (m) {
      if (!p) p = Number(m[1].replace(/,/g, '')) || 0;
      continue;
    }
    if (/^(price|product) pata nahi$/i.test(part)) continue;
    if (/^\d+(?:\.\d+)?\s*kva$/i.test(part) && parts.some((x) => x !== part && flat(x).includes(flat(part)))) continue;
    rest.push(part);
  }
  return { title: rest.join(' \u00b7 ').slice(0, 120), price: p };
}
// "ID 7" when the extension told us the ID number, else nothing
const idNoOf = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 && n < 100000 ? n : 0;
};
const idTag = (t) => (t && t.idNo ? 'ID ' + t.idNo : '');
// the office is already in the ticket (#Male12), so "Male Laptop 07" is written as "Laptop 07" in the messages
const where = (t) => [String(t.laptop || '').replace(/^(ladies|male)\s+(?=laptop)/i, ''), idTag(t)].filter(Boolean).join(' \u00b7 ');
const oldKey = (t) => [t.laptop || '', t.profile || '', String(t.name || t.url || '').toLowerCase()].join('|');
// 1.7.2: every ticket carries the key of its chat (th), found once when the message comes in (see threadFor) and never changed again:
// a Facebook ID that shows its name a little differently, or a customer whose name is written differently, stays in the same chat.
const threadKey = (t) => t.th || oldKey(t);
// 1.8.1: when the customer sent it, always in Pakistan time (UTC+5, no summer time there), whatever the laptop is set to: "3:45 PM", "24 Dec 2026".
// q: "exact" = Facebook's own time; "about" = worked out; anything else = only known when it reached us
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function timeLine(ms, q) {
  const d = new Date(Number(ms) + 5 * 3600e3);
  if (!(d.getTime() > 1.7e12 && d.getTime() < 4.1e12)) return '';
  const h = d.getUTCHours();
  const clock = `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  return `\u{1F552} *${q === 'exact' ? '' : q === 'about' ? 'Taqreeban ' : 'Mila: '}${clock}* \u00b7 ${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
// the conversation's own number on Facebook ("e:" = an end-to-end encrypted chat, which has numbers of its own)
const tidOf = (u) => {
  const m = /\/(e2ee\/)?t\/([^/?#]+)/.exec(String(u || ''));
  return m ? (m[1] ? 'e:' : '') + m[2] : '';
};
const sameKind = (a, b) => (a.slice(0, 2) === 'e:') === (b.slice(0, 2) === 'e:');
const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const firstName = (n) => plain(String(n || '').trim().split(/\s+/)[0]);
const kvaOf = (s) => (/(\d{1,3}(?:\.\d)?)\s*-?\s*k\s*v\s*a/i.exec(String(s || '')) || [])[1] || '';

function freshState() {
  return { next: 1, tickets: {}, jobs: {}, seen: {}, done: {}, out: {}, waMap: {}, notes: {}, ids: {}, skips: {}, skipped: {}, del: {}, sys: {}, u: 0 };
}

class Relay {
  constructor(opts = {}) {
    this.now = opts.now || (() => Date.now());
    this.state = Object.assign(freshState(), opts.state || {});
    for (const k of ['ids', 'skips', 'skipped', 'del', 'sys']) if (!this.state[k] || typeof this.state[k] !== 'object') this.state[k] = {};
    this.idsPruned = 0;
    this.joinOld();
    this.onChange = opts.onChange || (() => {});
    this.statusText = opts.statusText || (() => 'Chal raha hai.');
    this.command = opts.command || (() => null); // "ads" / "ids" and similar questions from the owner
    this.flags = opts.flags || (() => ({ winNotice: true }));
    this.say2 = (...a) => this.say(...a);
    this.office = offices.cleanId(opts.office); // '' = one office only, numbers without a word (#12)
  }
  tag(code) {
    return offices.tag(this.office, code);
  }
  // the office name above a message that is not about one ticket (swiping it never picks a customer)
  head(text) {
    return this.office ? `*${offices.OFFICES[this.office].label}*\n${text}` : text;
  }
  // Which office is this WhatsApp message of the owner for? Both offices see every message, so exactly one may act on it ("all" = a question to both).
  forOffice(msg) {
    const text = String(msg.text || '').trim();
    const word = offices.typed(text);
    if (msg.quotedId) {
      // the order matters: both offices must come to the same answer, so what both can see (the words) comes before what only one knows
      const q = offices.ofMessage(msg.quotedText);
      if (q) return q.office;
      if (word) return word.office;
      if (this.state.waMap[msg.quotedId]) return this.office;
      if (!msg.quotedText && !offices.IS_COMMAND.test(text)) return ''; // nothing to go by: only the office that knows the message may speak
    }
    if (word) return word.office;
    const c = offices.commandFor(text);
    if (c && offices.IS_COMMAND.test(c.text)) return c.office;
    if (offices.IS_COMMAND.test(text)) return 'all';
    return offices.DEFAULT;
  }

  // ---------- which chat does this message belong to? ----------
  // the same Chrome profile: its private id, or (after the extension was put in again) the same laptop + ID name
  sameId(t, m) {
    return t.installId === String(m.installId) || !!(t.laptop && t.profile && t.laptop === clip(m.laptop, 40) && t.profile === clip(m.profile, 60));
  }
  threadFor(t, before) {
    const id = tidOf(t.url);
    const mates = (before || Object.values(this.state.tickets)).filter((x) => x !== t && this.sameId(x, t));
    // 1. the conversation's number (it never changes). The first name must fit too, so an address that was read wrongly can never join two people
    if (id) {
      const same = mates.filter((x) => tidOf(x.url) === id && (!x.name || !t.name || firstName(x.name) === firstName(t.name)));
      if (same.length) return threadKey(same.sort((a, b) => b.at - a.at)[0]);
    }
    // 2. the name, as long as nothing says that it is another conversation
    const nm = plain(t.name);
    const chats = new Map();
    for (const x of mates) {
      if (!nm || plain(x.name) !== nm) continue;
      const k = threadKey(x);
      const c = chats.get(k) || { k, at: 0, ids: new Set(), kva: new Set() };
      c.at = Math.max(c.at, x.at);
      if (tidOf(x.url)) c.ids.add(tidOf(x.url));
      if (kvaOf(x.item)) c.kva.add(kvaOf(x.item));
      chats.set(k, c);
    }
    let fit = [...chats.values()].filter((c) => !id || ![...c.ids].some((o) => sameKind(o, id) && o !== id));
    // no number to go by and two chats of this name: the one about the same generator
    const kva = kvaOf(t.item);
    if (fit.length > 1 && kva && fit.some((c) => c.kva.has(kva))) fit = fit.filter((c) => c.kva.has(kva));
    if (fit.length) return fit.sort((a, b) => b.at - a.at)[0].k;
    const base = oldKey(t);
    const used = Object.values(this.state.tickets).some((x) => x !== t && threadKey(x) === base);
    return used ? (base + '|' + (id || t.code)).slice(0, 200) : base.slice(0, 200);
  }
  // tickets of an older version: the chats that were split in two are joined where it is certain (same number, or same ID and same name)
  joinOld() {
    const list = Object.values(this.state.tickets).filter((t) => t && !t.th).sort((a, b) => a.at - b.at);
    if (!list.length) return;
    const done = Object.values(this.state.tickets).filter((t) => t && t.th);
    const notes = this.state.notes || {};
    for (const t of list) {
      const was = oldKey(t);
      const th = done.length ? this.threadFor(t, done) : was;
      t.th = th;
      if (th !== was && notes[was] && !notes[th]) notes[th] = notes[was];
      done.push(t);
    }
  }

  changed() {
    this.state.u = this.now();
    this.onChange();
  }

  uid(p) {
    return p + this.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  say(text, code, extra) {
    if (!offices.ofMessage(text)) text = this.head(text);
    const id = this.uid('o');
    this.state.out[id] = Object.assign({ id, text, code: code || 0, at: this.now(), sent: false }, extra || {});
    return id;
  }

  // ---------- customer -> owner ----------
  customerKey(m) {
    return String(m.installId) + '|' + (clip(m.name, 80).toLowerCase() || m.url || '');
  }

  // the "same words" memory of one chat
  seenKey(t) {
    return String(t.installId) + '|' + threadKey(t);
  }
  // the extension could not find a message that Facebook announced: the owner is told to look himself
  onAlerts(list, m) {
    for (const a of (Array.isArray(list) ? list : []).slice(0, 5)) {
      const iid = a && a.id ? 'alert|' + String(m.installId) + '|' + clip(a.id, 60) : '';
      if (!iid || this.seenItem(iid)) continue;
      this.rememberItem(iid);
      this.say(`\u26A0\uFE0F *${[clip(m.laptop, 40), idTag({ idNo: idNoOf(m.idNo) })].filter(Boolean).join(' \u00b7 ')}*\n\u{1F194} ${clip(m.profile, 60)}\nFacebook par naya message aaya hai lekin parha nahi ja saka. Meharbani karke Marketplace mein khud dekh lein.`);
      this.changed();
    }
  }

  // names whose last message is now ours: the same words from them later count as new again
  // chats (1.7.2): [{ name, chat }], which of two customers with one name it was
  onReplied(installId, names, chats) {
    let did = false;
    const keyOf = new Map();
    for (const c of Array.isArray(chats) ? chats : []) if (c && c.name) keyOf.set(clip(c.name, 80).toLowerCase(), (keyOf.get(clip(c.name, 80).toLowerCase()) || []).concat(clip(c.chat, 160)));
    const now = this.now();
    for (const n of names || []) {
      // the chat's last message is ours (or the employee's): the window shows it as answered
      const nm = clip(n, 80).toLowerCase();
      const only = keyOf.get(nm);
      const mine = (t) => !only || !t.chat || only.includes(t.chat);
      for (const t of Object.values(this.state.tickets)) {
        if (t.installId === String(installId) && String(t.name || '').toLowerCase() === nm && mine(t)) {
          const sk = this.seenKey(t);
          if (this.state.seen[sk] && this.state.seen[sk].list.length) {
            this.state.seen[sk] = { list: [], at: now };
            did = true;
          }
        } else if (only && !mine(t)) continue;
        if (t.installId !== String(installId) || String(t.name || '').toLowerCase() !== nm || t.at >= now) continue;
        if (t.fb && t.fb >= t.at) continue;
        if (t.auto && t.auto.status === 'sent' && !t.auto.seen) {
          // Facebook now shows OUR last message: that is the auto reply itself, not a person answering
          t.auto.seen = now;
          t.u = now;
          did = true;
          continue;
        }
        if (this.replyEvents(t).some((e) => e.at >= t.at)) continue;
        t.fb = now;
        t.u = now;
        did = true;
      }
      const k = String(installId) + '|' + clip(n, 80).toLowerCase();
      if (this.state.seen[k] && this.state.seen[k].list.length) {
        this.state.seen[k] = { list: [], at: this.now() };
        did = true;
      }
    }
    if (did) this.changed();
  }

  // The chat is not answered yet: the same number again, with a short "Reminder" on top.
  remind(m) {
    // 1.8.1: a reminder for several unanswered messages lists them all; the ticket is the one of the LAST message (before, such a reminder matched none and was lost)
    const many = (Array.isArray(m.texts) ? m.texts : []).map((x) => clip(stripTime(x), 900)).filter(Boolean).slice(-6);
    const text = many.length ? many[many.length - 1] : clip(stripTime(m.text), 900);
    const name = clip(m.name, 80);
    const now = this.now();
    if (!m.installId || !text) return null;
    const n = norm(text);
    let t = null;
    const chat = clip(m.chat, 160);
    const all = Object.values(this.state.tickets).filter((x) => x.installId === String(m.installId));
    const own = chat ? all.filter((x) => x.chat === chat) : [];
    for (const x of own.length ? own : all) {
      if (!own.length && String(x.name || '').toLowerCase() !== name.toLowerCase()) continue;
      if (!sameText(norm(x.text), n) || now - x.at > SEEN_KEEP) continue;
      if (!t || x.at > t.at) t = x;
    }
    if (t && !t.idNo && idNoOf(m.idNo)) t.idNo = idNoOf(m.idNo);
    if (t && !t.chat && m.chat) t.chat = clip(m.chat, 160);
    if (!t || t.sent.length || t.muted || (t.fb && t.fb >= t.at)) return null; // unknown, already answered (here or by an employee on Facebook), or silenced with "skip"
    if (Object.values(this.state.jobs).some((j) => j.code === t.code && (j.status === 'queued' || j.status === 'sending'))) return null; // an answer is on its way
    // at most N reminders for one customer message (the first message + N reminders = N + 1 in all), then it stays quiet
    const f = this.flags();
    const cap = Number.isFinite(Number(f.maxRem)) ? Math.max(0, Number(f.maxRem)) : 2;
    if ((t.remN || 0) >= cap) return null;
    if (t.rem && now - t.rem < 3 * 60e3) return null; // never two reminders within 3 minutes
    t.u = now;
    t.rem = now;
    t.remN = (t.remN || 0) + 1;
    const lines = [`\u23F0 *Reminder ${this.tag(t.code)}*  ${where(t)}`, `\u{1F464} ${t.name || 'Customer'}`, `\u{1F194} ${t.profile}`];
    if (t.item) lines.push(`\u{1F4E6} ${t.item}`);
    // the time of the first message that is still waiting
    const first = many.length > 1 ? Object.values(this.state.tickets).filter((x) => threadKey(x) === threadKey(t) && x.at <= t.at && !x.sent.length && !(x.fb && x.fb >= x.at) && sameText(norm(x.text), norm(many[0]))).sort((a, b) => b.at - a.at)[0] || t : t;
    lines.push(`\u{1F4AC} ${many.length > 1 ? many.map((x, i) => `${i + 1}. ${x}`).join('\n') : t.text}`, timeLine(first.cAt || first.at, first.cAt ? first.cQ : 'seen'), '', '_Abhi tak jawab nahi gaya. Jawab: is message ko swipe karke likhein, ya sirf skip likhein_');
    this.say(lines.join('\n'), t.code, { kind: 'msg', rem: true });
    this.changed();
    return t.code;
  }

  // ---------- what the extension sent: every item has a fixed id; the same id twice is shown once ----------
  itemHash(id) {
    return crypto.createHash('sha1').update(String(id)).digest('hex').slice(0, 14);
  }
  seenItem(id) {
    return !!id && !!this.state.ids[this.itemHash(id)];
  }
  rememberItem(id) {
    if (!id) return;
    const now = this.now();
    this.state.ids[this.itemHash(id)] = now;
    if (now - this.idsPruned > 20 * 60e3) {
      this.idsPruned = now;
      for (const [k, at] of Object.entries(this.state.ids)) if (now - at > ITEM_KEEP) delete this.state.ids[k];
      for (const [k, v] of Object.entries(this.state.skipped)) if (now - v > 3 * DAY) delete this.state.skipped[k];
      for (const [k, e] of Object.entries(this.state.skips)) if (now > e.until + DAY) delete this.state.skips[k];
    }
    this.state.u = now;
  }
  chatKeyOf(m) {
    return String(m.installId) + '|' + (clip(m.chat, 160) || clip(m.name, 80).toLowerCase() || m.url || '');
  }
  activeSkip(m) {
    const e = this.state.skips[this.chatKeyOf(m)];
    return e && !e.off && this.now() < e.until ? e : null;
  }

  onCustomer(m) {
    const iid = clip(m.id, 100);
    if (!m.installId) return null;
    if (iid && this.seenItem(iid)) return null; // the same message / reminder again (the extension tried again after a failed answer)
    const sk = this.activeSkip(m);
    if (sk) {
      const at = Number(m.at), skAt = Number(sk.at);
      const isNew = !m.again && !(Number.isFinite(at) && Number.isFinite(skAt) && at <= skAt);
      if (!isNew) {
        this.rememberItem(iid); // a reminder, or an old message, of a chat that was skipped: nothing is shown
        return null;
      }
      sk.off = true; // a new customer message: the chat is alive again
      sk.u = this.now();
    }
    const r = this.onCustomerItem(m);
    this.rememberItem(iid);
    return r;
  }

  onCustomerItem(m) {
    if (m.again) return this.remind(m);
    const text = clip(stripTime(m.text), 900);
    const name = clip(m.name, 80);
    if (!m.installId || !text) return null;
    const now = this.now();
    const url = /^https:\/\/(www\.|web\.)?(facebook|messenger)\.com\//.test(m.url || '') ? String(m.url) : '';
    const th = this.threadFor({ installId: String(m.installId), laptop: clip(m.laptop, 40), profile: clip(m.profile, 60), name, url, item: clip(m.item, 90), code: this.state.next });
    const key = String(m.installId) + '|' + th;
    // a memory of the older version (by the name only) counts as long as this chat is the only one of that name
    const was = this.state.seen[this.customerKey(m)];
    const alone = !Object.values(this.state.tickets).some((x) => x.installId === String(m.installId) && plain(x.name) === plain(name) && threadKey(x) !== th);
    const known = Object.values(this.state.tickets).some((x) => threadKey(x) === th);
    const rec = this.state.seen[key] || (alone && known && was ? { list: was.list.slice(), at: was.at } : null) || { list: [], at: now };
    const n = norm(text);
    if (rec.list.some((x) => now - x.at < SEEN_KEEP && sameText(x.t, n))) return null;
    rec.list.push({ t: n, at: now });
    rec.list = rec.list.slice(-6);
    rec.at = now;
    this.state.seen[key] = rec;

    let code = this.state.next;
    for (let i = 0; i < 9998 && this.state.tickets[code]; i++) code = code >= 9999 ? 1 : code + 1; // a number of the last 30 days is never given twice
    this.state.next = code >= 9999 ? 1 : code + 1;
    const t = {
      code,
      o: this.office || undefined,
      installId: String(m.installId),
      laptop: clip(m.laptop, 40),
      profile: clip(m.profile, 60),
      idNo: idNoOf(m.idNo),
      name,
      text,
      item: clip(m.item, 90),
      title: parseItem(m.item, m.price).title,
      price: parseItem(m.item, m.price).price,
      url,
      th,
      sent: [],
      chat: clip(m.chat, 160),
      rawName: m.name == null ? '' : String(m.name),
      itemAt: m.at == null ? undefined : m.at,
      cAt: Number(m.sent) > 1.7e12 && Number(m.sent) < 4.1e12 ? Number(m.sent) : now,
      cQ: Number(m.sent) > 1.7e12 && Number(m.sent) < 4.1e12 ? (['exact', 'about'].includes(m.sq) ? m.sq : 'seen') : 'seen',
      at: now,
      u: now
    };
    const hk = hotKind(text);
    if (hk) t.hot = hk;
    this.state.tickets[code] = t;
    const lines = [`*${this.tag(code)}*  ${where(t)}`, `\u{1F464} ${t.name || 'Customer'}`, `\u{1F194} ${t.profile}`];
    if (hk) lines.splice(1, 0, hk === 'details' ? '\u{1F525} *GARAM CUSTOMER*: number / address / postcode diya hai' : '\u{1F525} *GARAM CUSTOMER*: khareedne ki baat kar raha hai');
    if (t.item) lines.push(`\u{1F4E6} ${t.item}`);
    lines.push(`\u{1F4AC} ${t.text}`, timeLine(t.cAt, t.cQ), '', '_Jawab: is message ko swipe karke likhein_');
    this.say(lines.join('\n'), code, { kind: 'msg' });
    this.changed();
    return code;
  }

  // ---------- owner -> customer ----------
  onOwner(msg) {
    const now = this.now();
    if (!msg.id || this.state.done[msg.id]) return { ignored: true };
    this.state.done[msg.id] = now;
    if (msg.at && now - msg.at > OWNER_FORGET) return { ignored: true };
    if (this.office) {
      const to = this.forOffice(msg);
      if (to !== 'all' && to !== this.office) return { ignored: true, other: true };
    }
    const answer = (text, code, extra) => {
      this.say(text, code, extra);
      this.changed();
      return { answered: text };
    };
    if (msg.at && now - msg.at > OWNER_MAX_AGE) {
      return answer('\u274C Yeh jawab 10 minute se purana tha, is liye nahi bheja:\n' + clip(msg.text, 120) + '\nDobara swipe karke bhej dein.');
    }
    if (msg.media) return answer('\u274C Sirf likha hua (text) message bheja ja sakta hai. Kuch nahi gaya.');
    let text = String(msg.text || '').replace(/\r/g, '').trim();
    if (!text) return { ignored: true };
    const named = this.office && offices.commandFor(text);
    if (named && (msg.quotedId ? /^status$/i : offices.IS_COMMAND).test(named.text)) text = named.text; // "male ids 3"
    if (/^status$/i.test(text)) return answer(this.head(this.statusText()));
    if (!msg.quotedId) {
      const cmd = this.command(text);
      if (cmd) return answer(this.head(cmd));
    }

    let code = 0;
    let force = false;
    const word = this.office ? offices.typed(text) : null;
    const quoted = this.office && msg.quotedId ? offices.ofMessage(msg.quotedText) : null;
    let ref = msg.quotedId ? this.state.waMap[msg.quotedId] : null;
    if (word && msg.quotedId) {
      const c = quoted ? quoted.code || (ref && ref.code) || 0 : 0;
      if (quoted && (quoted.office !== word.office || (c && c !== word.code))) {
        return answer(this.head(`\u274C Swipe kiya hua message aur likha hua number (${offices.tag(word.office, word.code)}) alag alag hain. Kuch nahi gaya. Sirf ek tareeqa istemal karein.`));
      }
      if (c) text = word.rest; // the same number twice: the customer must not see it
      else ref = null; // the number that was written counts
    }
    if (ref) {
      code = ref.code;
      force = !!ref.force;
    } else if (word && !(quoted && quoted.code)) {
      code = word.code;
      text = word.rest;
    } else if (quoted && quoted.code) {
      code = quoted.code; // the list of sent messages does not have it, but its own first line says which one it is
    } else {
      const m = /^#\s*(\d{1,4})(?!\d)[\s:\-]*/.exec(text);
      if (m) {
        code = Number(m[1]);
        text = text.slice(m[0].length).trim();
        // a number without the office word: only the messages from before the two offices had such numbers
        const old = this.state.tickets[code];
        if (this.office && (!old || old.o)) return answer(this.head(`\u274C #${code}: office ka naam nahi likha. ${offices.tag('ladies', code)} ya ${offices.tag('male', code)} likhein, ya message ko swipe karein. Kuch nahi gaya.`));
      }
    }
    if (!code) return answer(this.head('\u2139\uFE0F Kuch nahi bheja. Customer wale message ko *swipe* karke jawab likhein, ya shuru mein *' + this.tag(this.office ? '12' : 'number') + '* likhein.'));
    const t = this.state.tickets[code];
    if (!t && this.state.del[code]) return answer(`\u274C ${this.tag(code)}: yeh chat program ki window se delete kar di gayi thi. Kuch nahi gaya.`);
    if (!t) return answer(`\u274C ${this.tag(code)} nahi mila (purana ho gaya). Kuch nahi gaya.`);
    if (!text) return { ignored: true };
    if (/^skip$/i.test(text)) {
      // "skip": no more reminders for this chat, and nothing is sent to the customer
      this.skipChat(code);
      return answer(`\u23F9\uFE0F ${this.tag(code)}: ab is customer ka reminder nahi aayega. Customer ko kuch nahi gaya.`, code);
    }
    // "haan" on the "already answered" warning = send the reply that was held back
    if (force && ref.held && /^(haan|han|yes|ok|send|\u06C1\u0627\u06BA)\.?$/i.test(text)) text = ref.held;
    if (!t.name && !t.url) return answer(`\u274C ${this.tag(code)} ki chat pehchani nahi gayi, laptop se jawab dilwayein.`, code);
    if (text.length > 1500) return answer(`\u274C ${this.tag(code)}: message bohat lamba hai. Chhota karke bhejein.`, code);

    // The same reply for the same number is the same job: it is never queued a second time under a new job id.
    const dup = this.findDup(code, text);
    if (dup) {
      if (dup.status === 'queued' || dup.status === 'sending') return { ignored: true, dup: dup.id };
      if (dup.status === 'sent') return answer(`\u2139\uFE0F ${this.tag(code)}: this exact reply was already sent. Nothing was sent again.`, code);
      // it failed before and the owner sends the same words again: the same job is simply tried again
      this.requeue(dup, { by: 'WhatsApp', force });
      this.changed();
      return { job: dup.id, again: true };
    }
    const id = this.uid('j');
    this.state.jobs[id] = { id, code, text, force, status: 'queued', at: now, u: now, warned: false, via: 'whatsapp', n: 1 };
    this.changed();
    return { job: id };
  }

  // ---------- one reply = one job ----------
  // the job that already carries this exact reply for this number (any state), newest first
  findDup(code, text) {
    const n = clip(text, 1600).toLowerCase();
    let best = null;
    for (const j of Object.values(this.state.jobs)) {
      if (j.code !== Number(code) || j.via === 'auto' || j.retriedAs || clip(j.text, 1600).toLowerCase() !== n) continue;
      if (!best || j.at > best.at) best = j;
    }
    return best;
  }
  // The same job (same id) goes round once more: after an automatic retry, or when somebody presses Resend.
  requeue(j, o) {
    const now = this.now();
    j.status = 'queued';
    j.n = (j.n || 1) + 1;
    j.at = now;
    j.u = now;
    j.notBefore = 0;
    j.warned = false;
    j.claimedAt = undefined;
    j.retried = false;
    j.final = false;
    j.reason = undefined;
    j.detail = undefined;
    j.resends = (j.resends || 0) + 1;
    if (o && o.force) j.force = true;
    const t = this.state.tickets[j.code];
    if (t) t.u = now;
    return j;
  }

  // ---------- window -> customer: the same path as a swiped WhatsApp reply ----------
  latestOf(t) {
    let best = t;
    const key = threadKey(t);
    for (const x of Object.values(this.state.tickets)) if (threadKey(x) === key && x.at > best.at) best = x;
    return best;
  }
  activeJobFor(t) {
    const key = threadKey(t);
    return Object.values(this.state.jobs).find((j) => {
      const x = this.state.tickets[j.code];
      return x && threadKey(x) === key && (j.status === 'queued' || j.status === 'sending');
    });
  }
  // req: { code, text, force, again, by }. Only the laptop in charge calls this.
  onWindow(req) {
    const now = this.now();
    const t0 = this.state.tickets[Number(req.code)];
    if (!t0) return { ok: false, error: 'gone' };
    const t = this.latestOf(t0);
    const text = String(req.text || '').replace(/\r/g, '').trim();
    if (!text) return { ok: false, error: 'empty' };
    if (text.length > 1500) return { ok: false, error: 'long' };
    if (!t.name && !t.url) return { ok: false, error: 'unknown' };
    if (this.activeJobFor(t)) return { ok: false, error: 'busy' };
    const info = this.threadInfo(t);
    if (info.replyAt >= t.at && !req.again && !req.force) return { ok: false, error: 'replied', via: info.via, at: info.replyAt };
    const dup = this.findDup(t.code, text);
    if (dup) {
      if (dup.status === 'sent') return { ok: false, error: 'dup', code: t.code };
      if (dup.status === 'queued' || dup.status === 'sending') return { ok: false, error: 'busy' };
      this.requeue(dup, { force: !!req.force }); // failed before: the same job goes again
      dup.by = clip(req.by, 30) || dup.by;
      this.changed();
      return { ok: true, job: dup.id, code: t.code, again: true };
    }
    const id = this.uid('j');
    this.state.jobs[id] = { id, code: t.code, text, force: !!req.force, status: 'queued', at: now, u: now, warned: false, via: 'window', by: clip(req.by, 30), n: 1 };
    t.u = now;
    this.changed();
    return { ok: true, job: id, code: t.code };
  }

  // The Resend button: the failed reply goes out again as the SAME job (same id, next attempt number).
  // o: { by, confirm, force }. Where the message may already be on the customer's screen, confirm must be true.
  resend(jobId, o) {
    o = o || {};
    const j = this.state.jobs[jobId];
    if (!j || j.via === 'auto') return { ok: false, error: 'gone' };
    if (j.status === 'sent') return { ok: false, error: 'dup' };
    if (j.status !== 'failed' || j.retriedAs) return { ok: false, error: 'busy' };
    const t0 = this.state.tickets[j.code];
    if (!t0) return { ok: false, error: 'gone' };
    const t = this.latestOf(t0);
    if (!t.name && !t.url) return { ok: false, error: 'unknown' };
    if (this.activeJobFor(t)) return { ok: false, error: 'busy' };
    const info = this.threadInfo(t);
    if (info.replyAt >= j.at && !o.confirm) return { ok: false, error: 'replied', via: info.via, at: info.replyAt };
    if (RISKY.has(j.reason) && !o.confirm) return { ok: false, error: 'confirm', reason: j.reason };
    this.requeue(j, { force: j.reason === 'already' });
    j.by = clip(o.by, 30) || j.by;
    this.changed();
    return { ok: true, job: j.id, code: j.code };
  }

  // Skip: this chat stops for good. No reminders, nothing of it waits to be shown, and the extension of the profile is told
  // (every /wa/jobs answer carries it for 24 hours). The customer is not touched and a NEW message from them starts the chat again.
  skipChat(code) {
    const t0 = this.state.tickets[Number(code)];
    if (!t0) return null;
    const now = this.now();
    const key = threadKey(t0);
    const mates = Object.values(this.state.tickets).filter((x) => threadKey(x) === key).sort((a, b) => a.at - b.at);
    const last = mates[mates.length - 1];
    for (const x of mates) {
      x.muted = true;
      x.u = now;
    }
    // The newest customer MESSAGE the extension sent for this chat, exactly as received. (A reminder's own time is later than the message and
    // would hide a real message that was still on its way, so reminders never count here.)
    let at;
    for (const x of mates) if (x.itemAt != null && (at === undefined || Number(x.itemAt) > Number(at))) at = x.itemAt;
    if (at === undefined) at = last.at;
    const chat = last.chat || [...mates].reverse().map((x) => x.chat).find(Boolean) || '';
    const skey = String(last.installId) + '|' + (chat || clip(last.name, 80).toLowerCase() || last.url || '');
    const entry = { key: skey, chat, name: last.rawName || last.name || '', at, installId: last.installId, laptop: last.laptop, profile: last.profile, saved: now, u: now, until: now + SKIP_KEEP };
    this.state.skips[skey] = entry;
    this.state.skipped[skey] = now;
    // whatever of this chat is still waiting to go to the owner is dropped
    const codes = new Set(mates.map((x) => x.code));
    for (const o of Object.values(this.state.out)) {
      if (!o.sent && o.kind === 'msg' && codes.has(o.code)) {
        o.sent = true;
        o.skipped = true;
      }
    }
    this.changed();
    return entry;
  }
  // ---------- delete from the window ----------
  // items: [{ key, at }] (a plain key also works). `at` is the time of the newest message the window was showing: a chat that got a newer
  // message since is KEPT, so a message nobody has seen can never be deleted with the list. A chat is also kept while a reply is on its way
  // to Facebook or its customer message has not reached the owner's WhatsApp yet. Nothing is sent to anybody and the customer is not touched.
  // The deleted ticket numbers are remembered (state.del) so a backup laptop cannot bring them back; the item ids
  // stay as they are, so an old message the extension reports again is not shown again, but the customer's next message always comes through. Returns { ok, deleted, busy, fresh, tickets }.
  deleteThreads(items) {
    const now = this.now();
    const want = new Map();
    for (const it of Array.isArray(items) ? items : []) {
      const key = String(typeof it === 'string' ? it : (it && it.key) || '').slice(0, 200);
      if (!key) continue;
      const at = typeof it === 'object' && it && it.at != null && Number.isFinite(Number(it.at)) ? Number(it.at) : null;
      want.set(key, at);
    }
    const groups = new Map();
    for (const t of Object.values(this.state.tickets)) {
      const k = threadKey(t);
      if (!want.has(k)) continue;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    const live = new Set();
    for (const j of Object.values(this.state.jobs)) if (j.status === 'queued' || j.status === 'sending') live.add(j.code);
    const owing = new Set();
    for (const o of Object.values(this.state.out)) if (!o.sent && o.kind === 'msg' && !o.rem && o.code) owing.add(o.code);
    let deleted = 0, busy = 0, fresh = 0, tickets = 0;
    for (const [key, list] of groups) {
      const newest = list.reduce((m, x) => Math.max(m, x.at), 0);
      const at = want.get(key);
      if (at !== null && newest > at) {
        fresh++;
        continue;
      }
      if (list.some((x) => live.has(x.code) || owing.has(x.code))) {
        busy++;
        continue;
      }
      const codes = new Set(list.map((x) => x.code));
      for (const x of list) {
        delete this.state.tickets[x.code];
        this.state.del[x.code] = Math.max(now, x.at);
        tickets++;
      }
      for (const j of Object.values(this.state.jobs)) if (codes.has(j.code)) delete this.state.jobs[j.id];
      // The customer's next message must come through, even in the very same words as before: the "same words" memory of this customer
      // is cleared (an empty record with the newest time, so a backup laptop's older copy cannot bring it back). The item ids stay, so the
      // SAME message that the extension reports twice is still shown only once.
      for (const x of list) this.state.seen[this.customerKey(x)] = this.state.seen[String(x.installId) + '|' + key] = { list: [], at: now };
      // whatever was still to be told to the owner about this chat (a reminder, a notice) is dropped
      for (const o of Object.values(this.state.out)) if (!o.sent && codes.has(o.code)) (o.sent = true), (o.deleted = true);
      deleted++;
    }
    if (deleted) this.changed();
    return { ok: true, deleted, busy, fresh, tickets };
  }
  isDeleted(t) {
    const d = this.state.del[t.code];
    return !!d && t.at <= d;
  }

  // what the laptop's extension has to be told (the same list is kept for 24 hours)
  skipsFor(installId, laptop, profile) {
    const now = this.now();
    const lap = clip(laptop, 40), prof = clip(profile, 60);
    const out = [];
    for (const e of Object.values(this.state.skips)) {
      if (e.off || now >= e.until) continue;
      if (e.installId === String(installId) || (lap && prof && e.laptop === lap && e.profile === prof)) out.push({ chat: e.chat, name: e.name, at: e.at });
    }
    return out;
  }
  skippedToday() {
    const day = new Date(this.now());
    day.setHours(0, 0, 0, 0);
    return Object.values(this.state.skipped).filter((at) => at >= day.getTime()).length;
  }

  // stop (or resume) the reminders of one customer chat: the same as writing "skip" on WhatsApp
  setMuted(code, on) {
    const t0 = this.state.tickets[Number(code)];
    if (!t0) return false;
    if (on) return !!this.skipChat(code);
    const key = threadKey(t0);
    const now = this.now();
    for (const x of Object.values(this.state.tickets)) {
      if (threadKey(x) !== key) continue;
      x.muted = false;
      x.u = now;
    }
    for (const e of Object.values(this.state.skips)) if (e.installId === String(t0.installId) && !e.off && (e.chat ? e.chat === t0.chat : String(e.name || '').toLowerCase() === String(t0.name || '').toLowerCase())) (e.off = true), (e.u = now);
    this.changed();
    return true;
  }

  // A reply belongs to the Chrome profile that reported the customer. If the extension was taken out and put back
  // (its private ID changed), the same laptop + Facebook account still gets its replies.
  // opts.att: this laptop's extension understands the attempt number (it runs a job id again when the attempt goes up).
  claimJobs(installId, laptop, profile, opts) {
    const now = this.now();
    const out = [];
    const lap = clip(laptop, 40);
    const prof = clip(profile, 60);
    const list = Object.values(this.state.jobs).filter((j) => j.status === 'queued').sort((a, b) => a.at - b.at);
    for (let j of list) {
      if (j.notBefore && j.notBefore > now) continue; // the second try waits a little (the line may be coming back)
      const t = this.state.tickets[j.code];
      if (!t) continue;
      const sameId = t.installId === String(installId);
      if (!sameId && !(lap && prof && t.laptop === lap && t.profile === prof)) continue;
      if (!sameId) t.installId = String(installId);
      let give = j;
      if ((j.n || 1) > 1 && !(opts && opts.att)) {
        // An older extension remembers every job id it has run and silently skips an id it has seen, so a second try under the
        // same id would never happen. For such a laptop the second try goes out under a fresh id. Only one of the two is ever alive:
        // the earlier one is closed first, so the reply can never be on its way twice.
        const id2 = this.uid('j');
        give = Object.assign({}, j, { id: id2, retryOf: j.id });
        delete give.retriedAs;
        j.status = 'failed';
        j.final = false;
        j.retriedAs = id2;
        j.u = now;
        this.state.jobs[id2] = give;
      }
      j = give;
      j.status = 'sending';
      j.claimedAt = now;
      j.u = now;
      const autoTexts = Object.values(this.state.tickets).filter((x) => threadKey(x) === threadKey(t) && x.auto && x.auto.text && x.auto.status !== 'failed').map((x) => x.auto.text);
      out.push({ id: j.id, code: j.code, name: t.name, url: t.url, text: j.text, customerText: t.text, ownSent: t.sent.slice(-10).concat(autoTexts), force: j.force, attempt: j.n || 1, idNo: t.idNo || 0 });
      break; // one at a time per profile
    }
    if (out.length) this.changed();
    return out;
  }

  // A failed reply is tried again at most once, never sooner than 2 minutes later, and only when the extension said that
  // nothing was typed or sent (tab / yield / nochat / draft). Any other answer may already have reached the customer,
  // and a customer must never get the same message twice.
  retryable(j, r, now) {
    if (this.flags().retry === false) return false;
    if (j.retried || j.retryOf || j.retriedAs) return false;
    if (r.ok || r.unconfirmed || r.sent) return false;
    if (!SAFE_RETRY.has(r.reason || 'tab')) return false;
    if (/time(d)?[ -]?out/i.test(String(r.detail || ''))) return false; // an unfinished try may have pressed Send
    if ((j.n || 1) > MAX_RETRY) return false;
    return now - j.at < (j.via === 'auto' ? 6 : 12) * 60e3;
  }

  // what the owner reads: "chat not found on ID 7 (Laptop 03)"
  reasonText(reason, t) {
    const lap = (t && t.laptop) || 'laptop';
    // "ID 7" when the extension sent the number, else the Facebook profile name
    const id = t && t.idNo ? 'ID ' + t.idNo : t && t.profile ? 'profile ' + t.profile : 'this ID';
    const tpl = REASON_EN[reason] || 'it was not sent {at}';
    return tpl.replace('{at}', `on ${id} (${lap})`).replace('{id}', id).replace('{lap}', lap);
  }

  onResult(r) {
    let j = this.state.jobs[r.id];
    // A reply that was written off as "not sure" and then turns out to have gone: it is counted as sent (the owner is told).
    const late = !!j && j.status === 'failed' && !!r.ok && j.reason === 'unsure' && !j.retriedAs;
    if (!j || j.status === 'sent' || (j.status === 'failed' && !late)) return false;
    const t = this.state.tickets[j.code];
    if (!t) return false;
    const now = this.now();
    const who = `${this.tag(j.code)} ${t.name || 'customer'}`;
    // a late "not sent" of an earlier try must not count against the try that is waiting to start
    if (!r.ok && j.status === 'queued' && (j.n || 1) > 1) return false;
    const reason = r.reason || 'tab';
    const detail = clip(r.detail, 300);
    j.u = now;
    t.u = now;
    // every try is written down: what the extension answered and why
    j.attempts = (j.attempts || []).concat({ n: j.n || 1, at: now, ok: !!r.ok, reason: r.ok ? '' : reason, detail, unconfirmed: !!r.unconfirmed }).slice(-6);
    if (!r.ok) {
      j.detail = detail;
      j.lastReason = reason;
    }
    if (!r.ok && this.retryable(j, r, now)) {
      // The same job (same id) goes round once more, no sooner than 2 minutes from now, and nobody is bothered about it yet.
      // The attempt number goes up so the laptop knows it is a new try of the same reply.
      j.status = 'queued';
      j.n = (j.n || 1) + 1;
      j.retried = true;
      j.notBefore = now + RETRY_MIN;
      j.warned = true;
      j.claimedAt = undefined;
      j.reason = reason;
      if (j.via === 'auto' && t.auto) t.auto.status = 'queued';
      this.changed();
      return true;
    }
    if (j.via === 'auto') {
      // the program's own quick answer: it does not count as "answered" (a person still has to reply)
      t.auto = Object.assign(t.auto || {}, { text: t.auto && t.auto.text ? t.auto.text : j.text });
      if (r.ok) {
        j.status = 'sent';
        t.auto.status = 'sent';
        t.auto.sentAt = now;
        const lines = [`\u{1F916} *Auto reply gaya*  ${this.tag(t.code)}`, `\u{1F464} ${t.name || 'Customer'} \u00b7 ${where(t)} \u00b7 ${t.profile}`];
        if (t.item) lines.push(`\u{1F4E6} ${t.item}`);
        lines.push(`\u{1F4AC} ${clip(t.text, 150)}`, `\u21A9\uFE0F ${clip(j.text, 260)}`, '', '_Aap ka jawab ab bhi chahiye: is message ko swipe karke likh sakte hain_');
        this.say(lines.join('\n'), t.code);
      } else {
        j.status = 'failed';
        j.reason = r.reason || 'tab';
        t.auto.status = 'failed';
        t.auto.reason = j.reason;
        if (r.reason === 'already') t.fb = now; // a person had already answered on Facebook
      }
      this.changed();
      return true;
    }
    if (r.ok) {
      j.status = 'sent';
      // old tickets (before the window existed) have texts without a log: keep both lists in step
      if (!t.log) t.log = [];
      t.sent.push(j.text);
      t.log.push({ at: now, via: j.via === 'window' ? 'Window' : 'WhatsApp', by: j.by || '', text: clip(j.text, 1500) });
      this.state.seen[this.customerKey(t)] = this.state.seen[this.seenKey(t)] = { list: [], at: now };
      if (r.unconfirmed) this.say(`\u26A0\uFE0F ${who}: bhej diya, lekin chat mein nazar nahi aaya. Ek dafa check karwa lein.`, j.code);
      else if (j.via === 'window') {
        if (this.flags().winNotice) this.say(`\u2705 Sent from the window${j.by ? ' (' + j.by + ')' : ''}: ${who}\n\u{1F4AC} ${clip(j.text, 300)}`, j.code);
      } else this.say(`\u2705 Sent: ${who}`, j.code);
    } else {
      j.status = 'failed';
      j.reason = reason;
      j.final = true;
      if (r.reason === 'already') {
        j.last = clip(r.last, 300);
        this.say(`\u270B ${who}: employee pehle hi jawab de chuka hai:\n"${clip(r.last, 200)}"\n\nPhir bhi bhejna hai to *is message* ko swipe karke *haan* likhein.`, j.code, { force: true, held: j.text });
      } else {
        // the last try failed: the owner is told once, in plain words, and answers the customer on Facebook
        const lines = [`\u274C Reply ${this.tag(j.code)} could not be sent: ${this.reasonText(reason, t)}. Please reply on Facebook yourself.`, '', `\u{1F464} ${t.name || 'Customer'}`];
        if (detail) lines.push(`Detail: ${clip(detail, 200)}`);
        if ((j.attempts || []).length > 1) lines.push(`Tried ${(j.attempts || []).length} times.`);
        this.say(lines.join('\n'), j.code);
      }
    }
    this.changed();
    return true;
  }

  // ---------- messages waiting to go to the owner ----------
  // replies that are not on Facebook yet (for the program's page)
  waitingJobs() {
    const now = this.now();
    return Object.values(this.state.jobs)
      .filter((j) => j.status === 'queued' || j.status === 'sending')
      .sort((a, b) => a.at - b.at)
      .map((j) => {
        const t = this.state.tickets[j.code] || {};
        return { code: j.code, name: t.name || '', laptop: t.laptop || '', profile: t.profile || '', installId: t.installId || '', status: j.status, ageSec: Math.round((now - j.at) / 1000) };
      });
  }

  pendingOut() {
    return Object.values(this.state.out).filter((o) => !o.sent).sort((a, b) => a.at - b.at);
  }

  markOut(id, waId) {
    const o = this.state.out[id];
    if (!o) return;
    o.sent = true;
    if (waId && o.code) this.state.waMap[waId] = { code: o.code, force: !!o.force, held: o.held || '', at: this.now() };
    this.changed();
  }

  tick() {
    const now = this.now();
    let did = false;
    for (const j of Object.values(this.state.jobs)) {
      const t = this.state.tickets[j.code];
      const who = `${this.tag(j.code)} ${(t && t.name) || 'customer'}`;
      if (j.via === 'auto') {
        // nothing is told to the owner about a quick answer that did not go out
        const gone = (j.status === 'queued' && now - j.at > 10 * 60e3) || (j.status === 'sending' && now - j.claimedAt > SEND_TIMEOUT);
        if (gone) {
          j.reason = j.status === 'queued' ? 'offline' : 'unsure';
          j.status = 'failed';
          j.final = true;
          j.u = now;
          if (t && t.auto) t.auto.status = 'failed';
          did = true;
        }
        continue;
      }
      if (j.status === 'queued' && now - j.at > EXPIRE_AFTER) {
        j.status = 'failed';
        j.reason = 'offline';
        j.final = true;
        j.detail = 'No answer from the laptop for 30 minutes.';
        j.u = now;
        this.say(`\u274C Not sent: ${who}\nWajah: ${t ? t.laptop + ' / ' + t.profile : 'laptop'} 30 minute tak online nahi aaya.`, j.code);
        did = true;
      } else if (j.status === 'queued' && !j.warned && now - j.at > WARN_AFTER) {
        j.warned = true;
        j.u = now;
        this.say(`\u23F3 ${who}: abhi nahi gaya. ${t ? t.laptop + ' / ' + t.profile : ''} online nahi. Laptop aur Chrome on karwayein, khud chala jayega.`, j.code);
        did = true;
      } else if (j.status === 'sending' && now - j.claimedAt > SEND_TIMEOUT) {
        j.status = 'failed';
        j.reason = 'unsure';
        j.final = true;
        j.detail = (j.n || 1) > 1 ? 'The laptop took the second try but never answered.' : 'The laptop took the reply but never answered.';
        j.u = now;
        this.say(`\u26A0\uFE0F ${who}: pata nahi gaya ya nahi. Facebook pe check karwa lein (dobara khud nahi bheja jayega).`, j.code);
        did = true;
      }
    }
    did = this.prune() || did;
    if (did) this.changed();
  }

  prune() {
    const now = this.now();
    const s = this.state;
    let did = false;
    const drop = (obj, old) => {
      for (const k of Object.keys(obj)) if (old(obj[k])) (delete obj[k], (did = true));
    };
    drop(s.tickets, (t) => now - t.u > KEEP_DAYS * DAY); // only on this laptop's disk: no internet is used for it
    drop(s.jobs, (j) => now - j.u > DAY);
    drop(s.seen, (r) => now - r.at > DAY);
    drop(s.done, (at) => now - at > DAY);
    drop(s.out, (o) => now - o.at > (o.sent ? 2 * 3600e3 : 2 * DAY)); // not on WhatsApp yet: kept two days
    drop(s.waMap, (w) => now - w.at > KEEP_DAYS * DAY);
    for (const k of Object.keys(s.sys)) if (/^lap:/.test(k) && now - s.sys[k].u > 7 * DAY) (delete s.sys[k], (did = true));
    for (const k of Object.keys(s.sys)) if (/^id:/.test(k) && now - s.sys[k].u > (s.sys[k].fb || s.sys[k].mp ? 180 : 7) * DAY) (delete s.sys[k], (did = true)); // told problems stay known
    if (s.del) drop(s.del, (at) => now - at > (KEEP_DAYS + 7) * DAY);
    if (s.notes) drop(s.notes, (n) => now - n.u > (KEEP_DAYS + 30) * DAY);
    return did;
  }

  holdMs() {
    const m = Number(this.flags().autoHoldMin);
    return (Number.isFinite(m) && m >= 0 ? m : 30) * 60e3;
  }

  // ---------- quick answers by the program itself ----------
  // Looks at every chat that nobody has answered for a few minutes and queues the matching ready-made answer.
  // cfg comes from flags(): { autoOn, autoWait (minutes), texts, phone, p85, p26, autoName }. Returns how many were queued.
  autoCheck() {
    const cfg = this.flags();
    if (!cfg.autoOn) return 0;
    const now = this.now();
    const wait = Math.max(1, Number(cfg.autoWait) || 5) * 60e3;
    const groups = new Map();
    for (const t of Object.values(this.state.tickets)) {
      const k = threadKey(t);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    let n = 0;
    for (const list of groups.values()) {
      list.sort((a, b) => a.at - b.at);
      const last = list[list.length - 1];
      if (last.auto || last.autoSkip || last.muted || last.sent.length) continue;
      if (list.some((x) => x.auto)) continue; // once for every chat
      if (now - last.at < wait || now - last.at > 40 * 60e3) continue;
      if (!last.name && !last.url) continue;
      if (this.activeJobFor(last)) continue;
      let replyAt = 0;
      for (const x of list) for (const e of this.replyEvents(x)) if (e.at > replyAt) replyAt = e.at;
      if (replyAt >= last.at) continue; // somebody has answered
      if (list.some((x) => x.at > replyAt && x.hot === 'details')) {
        last.autoSkip = 'hot';
        continue;
      }
      const text = list.filter((x) => x.at > replyAt).map((x) => x.text).join(' ');
      const r = autoBuild({ text, name: last.name, title: last.title, price: last.price, item: last.item }, { texts: cfg.texts, phone: cfg.phone, p85: cfg.p85, p26: cfg.p26, name: cfg.autoName !== false });
      if (r.skip) {
        last.autoSkip = r.skip;
        continue;
      }
      const id = this.uid('j');
      this.state.jobs[id] = { id, code: last.code, text: r.text, force: false, status: 'queued', at: now, u: now, warned: true, via: 'auto', by: 'Auto reply' };
      last.auto = { at: now, status: 'queued', text: r.text, kinds: r.kinds };
      last.u = now;
      n++;
    }
    if (n) this.changed();
    return n;
  }

  // ---------- notes and the star on a customer ----------
  setNote(key, text, star) {
    const k = String(key || '').slice(0, 200);
    if (!k || !Object.values(this.state.tickets).some((t) => threadKey(t) === k)) return false;
    const now = this.now();
    this.state.notes = this.state.notes || {};
    const prev = this.state.notes[k];
    this.state.notes[k] = { text: String(text || '').replace(/\r/g, '').trim().slice(0, 400), star: !!star, u: prev && prev.u >= now ? prev.u + 1 : now };
    this.changed();
    return true;
  }

  // ---------- numbers for the WhatsApp questions "waiting" and "today" ----------
  waitingList() {
    return this.threads({}).rows.filter((r) => r.status !== 'replied').sort((a, b) => a.lastAt - b.lastAt);
  }
  todayStats() {
    const now = this.now();
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    const start = day.getTime();
    const groups = new Map();
    for (const t of Object.values(this.state.tickets)) {
      const k = threadKey(t);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    let fresh = 0;
    const gaps = [];
    for (const list of groups.values()) {
      list.sort((a, b) => a.at - b.at);
      fresh += list.filter((t) => t.at >= start).length;
      const events = [];
      for (const t of list) {
        events.push({ at: t.at, c: true });
        for (const e of this.replyEvents(t)) if (e.at > t.at) events.push({ at: e.at, c: false });
      }
      events.sort((a, b) => a.at - b.at);
      let since = 0;
      for (const e of events) {
        if (e.c) since = since || e.at;
        else if (since) {
          if (e.at >= start) gaps.push(e.at - since);
          since = 0;
        }
      }
    }
    const th = this.threads({});
    return {
      fresh,
      replied: th.stats.repliedToday,
      waiting: th.stats.waiting,
      hot: th.rows.filter((r) => r.hot && r.status !== 'replied').length,
      avgMin: gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length / 60e3) : null
    };
  }

  // ---------- what the program's window shows ----------
  // every reply that went to this ticket's chat (old tickets only have the texts)
  replyEvents(t) {
    const log = t.log || [];
    const legacy = (t.sent || []).slice(0, Math.max(0, (t.sent || []).length - log.length)).map((text) => ({ at: t.at + 1, via: 'WhatsApp', by: '', text }));
    const out = legacy.concat(log);
    if (t.fb) out.push({ at: t.fb, via: 'Facebook', by: '', text: '' });
    // an auto reply keeps the chat in "Waiting" for a while (a person must still answer); after that it counts as answered
    if (t.auto && t.auto.status === 'sent' && this.now() - t.auto.sentAt >= this.holdMs()) out.push({ at: t.auto.sentAt, via: 'Auto reply', by: '', text: t.auto.text || '' });
    return out;
  }
  threadInfo(latest) {
    const key = threadKey(latest);
    let replyAt = 0;
    let via = '';
    for (const x of Object.values(this.state.tickets)) {
      if (threadKey(x) !== key) continue;
      for (const e of this.replyEvents(x)) if (e.at > replyAt) (replyAt = e.at), (via = e.via + (e.by ? ' \u00b7 ' + e.by : ''));
    }
    return { replyAt, via };
  }
  // one row per customer chat, newest first; read = { threadKey: time the window opened it }
  threads(read) {
    const now = this.now();
    const groups = new Map();
    for (const t of Object.values(this.state.tickets)) {
      const k = threadKey(t);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    const rows = [];
    const busy = new Set();
    for (const j of Object.values(this.state.jobs)) if (j.status === 'queued' || j.status === 'sending') busy.add(j.code);
    for (const [key, list] of groups) {
      list.sort((a, b) => a.at - b.at);
      const last = list[list.length - 1];
      // the newest reply of this chat, from any place (WhatsApp, a window, or typed on Facebook by an employee)
      const info = { replyAt: 0, via: '' };
      for (const x of list) for (const e of this.replyEvents(x)) if (e.at > info.replyAt) (info.replyAt = e.at), (info.via = e.via + (e.by ? ' \u00b7 ' + e.by : ''));
      const waiting = info.replyAt < last.at;
      const unanswered = list.filter((x) => x.at > info.replyAt);
      const seenAt = (read && read[key]) || 0;
      const unread = waiting ? unanswered.filter((x) => x.at > seenAt).length : 0;
      const pi = last.title === undefined ? parseItem(last.item, 0) : { title: last.title, price: last.price };
      // a reply that could not be sent and nobody has answered since: shown as "Not sent" until it is sent or answered
      const failedJob = waiting && Object.values(this.state.jobs).some((j) => j.status === 'failed' && j.via !== 'auto' && j.final !== false && !j.retriedAs && list.some((x) => x.code === j.code) && j.at >= info.replyAt);
      rows.push({
        key, code: last.code, name: last.name || 'Customer', laptop: last.laptop, profile: last.profile, idNo: last.idNo || 0, notSent: !!failedJob,
        title: pi.title, price: pi.price || 0, snippet: last.text, lastAt: last.at, n: list.length,
        status: waiting ? (last.muted ? 'muted' : 'waiting') : 'replied',
        unread, replyAt: info.replyAt, via: info.via, remN: last.remN || 0, rem: last.rem || 0,
        job: list.some((x) => busy.has(x.code)),
        hot: waiting && unanswered.some((x) => x.hot) ? (unanswered.some((x) => x.hot === 'details') ? 'details' : 'intent') : '',
        auto: list.some((x) => x.auto && x.auto.status === 'sent') ? 'sent' : list.some((x) => x.auto && (x.auto.status === 'queued')) ? 'queued' : '',
        star: !!(this.state.notes && this.state.notes[key] && this.state.notes[key].star),
        note: !!(this.state.notes && this.state.notes[key] && this.state.notes[key].text),
        remMax: Math.max(0, Number.isFinite(Number(this.flags().maxRem)) ? Number(this.flags().maxRem) : 2)
      });
    }
    // waiting chats first (newest on top), answered chats below them
    rows.sort((a, b) => (a.status === 'replied') - (b.status === 'replied') || b.lastAt - a.lastAt);
    const waitingRows = rows.filter((r) => r.status !== 'replied');
    const longest = waitingRows.reduce((m, r) => (!m || r.lastAt < m.lastAt ? r : m), null);
    const today = rows.filter((r) => r.lastAt >= day.getTime() || r.replyAt >= day.getTime());
    const stats = {
      waiting: waitingRows.length,
      muted: rows.filter((r) => r.status === 'muted').length,
      unread: rows.filter((r) => r.unread > 0).length,
      hot: rows.filter((r) => r.hot).length,
      repliedToday: rows.filter((r) => r.replyAt >= day.getTime() && r.status === 'replied').length,
      chatsToday: today.length,
      skippedToday: this.skippedToday(),
      longest: longest ? { name: longest.name, since: longest.lastAt } : null,
      newest: rows.reduce((m, r) => Math.max(m, r.lastAt), 0)
    };
    return { rows, stats };
  }
  // the whole conversation of one chat: customer messages, replies, what is on its way, reminders
  threadDetail(key) {
    const list = Object.values(this.state.tickets).filter((t) => threadKey(t) === key).sort((a, b) => a.at - b.at);
    if (!list.length) return null;
    const last = list[list.length - 1];
    const ev = [];
    for (const t of list) {
      const pi = t.title === undefined ? parseItem(t.item, 0) : { title: t.title, price: t.price };
      ev.push({ type: 'customer', at: t.at, code: t.code, text: t.text, title: pi.title, price: pi.price || 0, hot: t.hot || '' });
      for (const e of this.replyEvents(t)) if (e.via !== 'Auto reply') ev.push(Object.assign({ type: e.via === 'Facebook' ? 'fb' : 'reply', code: t.code }, e));
      if (t.auto && t.auto.text) ev.push({ type: 'auto', at: t.auto.sentAt || t.auto.at, code: t.code, text: t.auto.text, status: t.auto.status, reason: t.auto.reason || '', kinds: t.auto.kinds || [] });
    }
    const jobs = Object.values(this.state.jobs).filter((j) => list.some((t) => t.code === j.code)).sort((a, b) => a.at - b.at);
    for (const j of jobs) {
      if (j.status === 'sent' || j.via === 'auto' || j.retriedAs) continue; // a first try that was quietly repeated is not shown twice
      ev.push({
        type: 'job', at: j.at, code: j.code, id: j.id, text: j.text, status: j.status, reason: j.reason || '', detail: j.detail || '', last: j.last || '',
        via: j.via === 'window' ? 'Window' : 'WhatsApp', by: j.by || '', force: !!j.force, n: j.n || 1, tries: (j.attempts || []).length,
        retryAt: j.status === 'queued' && (j.n || 1) > 1 ? j.notBefore || 0 : 0, risky: RISKY.has(j.reason), resends: j.resends || 0
      });
    }
    if (last.rem) ev.push({ type: 'reminder', at: last.rem, n: last.remN || 1, code: last.code });
    ev.sort((a, b) => a.at - b.at);
    const info = this.threadInfo(last);
    const pi = last.title === undefined ? parseItem(last.item, 0) : { title: last.title, price: last.price };
    return {
      key, code: last.code, name: last.name || 'Customer', laptop: last.laptop, profile: last.profile, idNo: last.idNo || 0,
      title: pi.title, price: pi.price || 0, muted: !!last.muted, replied: info.replyAt >= last.at, replyAt: info.replyAt, via: info.via,
      busy: !!this.activeJobFor(last), events: ev,
      remN: last.remN || 0, remMax: Math.max(0, Number.isFinite(Number(this.flags().maxRem)) ? Number(this.flags().maxRem) : 2),
      hot: list.some((x) => x.at > info.replyAt && x.hot) ? (list.some((x) => x.at > info.replyAt && x.hot === 'details') ? 'details' : 'intent') : '',
      auto: last.auto ? last.auto.status : '',
      note: (this.state.notes && this.state.notes[key] && this.state.notes[key].text) || '',
      star: !!(this.state.notes && this.state.notes[key] && this.state.notes[key].star)
    };
  }

  // ---------- copy shared with the backup laptops ----------
  merge(other) {
    if (!other || typeof other !== 'object') return;
    const s = this.state;
    const rank = { queued: 0, sending: 1, failed: 2, sent: 3 };
    // deleted chats: a ticket number that was deleted on any laptop is gone on every laptop (a ticket made later under the same number is not)
    if (!s.del) s.del = {};
    for (const [k, at] of Object.entries(other.del || {})) s.del[k] = Math.max(at, s.del[k] || 0);
    for (const [k, t] of Object.entries(s.tickets)) if (this.isDeleted(t)) delete s.tickets[k];
    for (const [k, t] of Object.entries(other.tickets || {})) if (!(t && this.isDeleted(t)) && (!s.tickets[k] || t.u > s.tickets[k].u)) s.tickets[k] = t;
    for (const [k, j] of Object.entries(other.jobs || {})) {
      const mine = s.jobs[k];
      const jn = j.n || 1, mn = mine ? mine.n || 1 : 0;
      if (!mine || jn > mn || (jn === mn && (rank[j.status] > rank[mine.status] || (rank[j.status] === rank[mine.status] && j.u > mine.u)))) s.jobs[k] = j;
    }
    for (const [k, j] of Object.entries(s.jobs)) if (s.del[j.code] && !s.tickets[j.code]) delete s.jobs[k];
    for (const [k, r] of Object.entries(other.seen || {})) if (!s.seen[k] || r.at > s.seen[k].at) s.seen[k] = r;
    for (const [k, at] of Object.entries(other.done || {})) s.done[k] = Math.max(at, s.done[k] || 0);
    for (const [k, o] of Object.entries(other.out || {})) if (!s.out[k] || (o.sent && !s.out[k].sent)) s.out[k] = o;
    Object.assign(s.waMap, other.waMap || {});
    s.notes = s.notes || {};
    for (const [k, n] of Object.entries(other.notes || {})) if (!s.notes[k] || n.u > s.notes[k].u) s.notes[k] = n;
    for (const [k, at] of Object.entries(other.ids || {})) s.ids[k] = Math.max(at, s.ids[k] || 0);
    for (const [k, e] of Object.entries(other.skips || {})) if (!s.skips[k] || e.u > s.skips[k].u) s.skips[k] = e;
    for (const [k, at] of Object.entries(other.skipped || {})) s.skipped[k] = Math.max(at, s.skipped[k] || 0);
    for (const [k, v] of Object.entries(other.sys || {})) if (!s.sys[k] || (v.u || 0) > (s.sys[k].u || 0)) s.sys[k] = v;
    // ticket numbers: take the newer counter
    if ((other.u || 0) > (s.u || 0)) s.next = other.next || s.next;
    s.u = Math.max(s.u || 0, other.u || 0);
    this.joinOld(); // tickets from a laptop that still runs the older version
  }
}

module.exports = { Relay, REASONS, REASON_EN, RISKY, RETRY_MIN, sameText, freshState, parseItem, threadKey };
