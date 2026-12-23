'use strict';
// What every Chrome profile reports about itself, and the answers for the owner's WhatsApp commands:
//   ads        -> ads posted today, per laptop      (ads 3 = the IDs of Laptop 3)
//   ids        -> per laptop: IDs in all, working, with a problem  (ids 3 = Laptop 3 in detail)
// Every profile sends a short report about every 2 minutes. Nothing here is ever sent to Facebook.

const MIN = 60000;
const ONLINE = 10 * MIN; // seen in the last 10 minutes = online
const SHOWN = 7 * 864e5; // IDs seen in the last 7 days are counted in "ads"
const KEEP = 14 * 864e5; // IDs not seen for 14 days are forgotten
const MAX_LINES = 40;

const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (t) => {
  const d = new Date(t);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
};
const lapNo = (name) => {
  const m = /\d+/.exec(String(name || ''));
  return m ? Number(m[0]) : 0;
};
const int = (v, hi) => Math.max(0, Math.min(hi, Math.round(Number(v) || 0)));

// one report from one profile
function record(reg, b, now) {
  const id = clip(b && b.installId, 60);
  if (!id) return false;
  reg[id] = {
    laptop: clip(b.laptop, 40),
    profile: clip(b.profile, 60),
    idNo: int(b.idNo, 999),
    at: now,
    day: dayKey(now),
    today: int(b.today, 999),
    limit: int(b.limit, 999),
    fbTabs: int(b.fbTabs, 99),
    fb: /^(ok|loggedout|checkpoint)$/.test(b.fb) ? b.fb : '',
    mp: b.mp === 'blocked' ? 'blocked' : b.mp === 'ok' ? 'ok' : '',
    limitToday: !!b.limitToday
  };
  return true;
}
function prune(reg, now) {
  for (const k of Object.keys(reg)) if (!reg[k] || now - (reg[k].at || 0) > KEEP) delete reg[k];
}

function ago(ms) {
  const m = Math.max(1, Math.round(ms / MIN));
  if (m < 60) return m + ' minute';
  const h = Math.round(m / 60);
  if (h < 48) return h + ' ghante';
  return Math.round(h / 24) + ' din';
}
const who = (r) => (r.idNo ? 'ID ' + r.idNo + (r.profile ? ' (' + r.profile + ')' : '') : r.profile || 'ID ?');
const bySeq = (a, b) => (a.idNo || 999) - (b.idNo || 999) || String(a.profile).localeCompare(String(b.profile));
const byLaptop = (a, b) => lapNo(a) - lapNo(b) || String(a).localeCompare(String(b));

function rows(reg, seen, now, span) {
  return Object.keys(reg)
    .map((id) => Object.assign({ id: id }, reg[id], { seen: Math.max(reg[id].at || 0, seen(id) || 0) }))
    .filter((r) => now - r.seen < span);
}
function groups(list) {
  const g = {};
  for (const r of list) (g[r.laptop || 'Laptop ?'] = g[r.laptop || 'Laptop ?'] || []).push(r);
  return g;
}

function adsReport(reg, seen, now, only) {
  const today = dayKey(now);
  const list = rows(reg, seen, now, SHOWN);
  if (!list.length) return '\u2139\uFE0F Abhi kisi ID ki report nahi aayi. 2-3 minute baad dobara likhein.';
  const count = (r) => (r.day === today ? r.today : 0);
  const g = groups(list);
  if (only) {
    const name = Object.keys(g).find((n) => lapNo(n) === only);
    if (!name) return '\u2139\uFE0F Laptop ' + only + ' ka koi data nahi mila.';
    const mine = g[name].sort(bySeq);
    const lines = mine.slice(0, MAX_LINES).map((r) => '\u2022 ' + who(r) + ': ' + count(r) + (r.limit ? ' / ' + r.limit : '') + (now - r.seen >= ONLINE ? '  (band)' : ''));
    if (mine.length > MAX_LINES) lines.push('... aur ' + (mine.length - MAX_LINES) + ' ID');
    return ['\u{1F4CA} *' + name + ': aaj ' + mine.reduce((a, r) => a + count(r), 0) + ' ads*', ...lines].join('\n');
  }
  const names = Object.keys(g).sort(byLaptop);
  const total = list.reduce((a, r) => a + count(r), 0);
  const lines = names.map((n) => {
    const x = g[n];
    return n + ': ' + x.reduce((a, r) => a + count(r), 0) + ' ads \u00b7 ' + x.length + ' ID (' + x.filter((r) => now - r.seen < ONLINE).length + ' online)';
  });
  return ['\u{1F4CA} *Aaj ke ads: ' + total + '*', ...lines, '', '_Ek laptop ki ID-wari detail: ads 3_'].join('\n');
}

// problems of one ID, most serious first
function problems(r, now) {
  const out = [];
  const gone = now - r.seen;
  if (gone >= ONLINE) {
    out.push('Chrome band ya internet nahi (' + ago(gone) + ' se nazar nahi aayi)');
    return out;
  }
  if (r.fb === 'loggedout') out.push('Facebook logout hai');
  if (r.fb === 'checkpoint') out.push('Facebook checkpoint / account lock');
  if (r.mp === 'blocked') out.push('Marketplace block');
  if (r.limitToday) out.push('aaj ki Facebook limit poori');
  if (!r.fbTabs && !out.length) out.push('Facebook tab band hai');
  return out;
}

// How many IDs does each laptop have, how many work, how many have a problem. "ids 3" = the IDs of Laptop 3 with their problem.
function idsReport(reg, seen, now, only) {
  const list = rows(reg, seen, now, KEEP);
  if (!list.length) return '\u2139\uFE0F Abhi kisi ID ki report nahi aayi. 2-3 minute baad dobara likhein.';
  const g = groups(list);
  const stat = (x) => {
    const bad = x.filter((r) => problems(r, now).length).length;
    return { total: x.length, bad, ok: x.length - bad };
  };
  if (only) {
    const name = Object.keys(g).find((n) => lapNo(n) === only);
    if (!name) return '\u2139\uFE0F Laptop ' + only + ' ka koi data nahi mila.';
    const x = g[name].sort(bySeq);
    const st = stat(x);
    const head = '\u{1F5A5}\uFE0F *' + name + ': ' + st.total + ' ID \u00b7 \u2705 ' + st.ok + ' theek \u00b7 \u26A0\uFE0F ' + st.bad + ' masla*';
    if (!st.bad) return head + '\n\n\u2705 Is laptop ki sab ID theek hain.';
    if (x.length >= 3 && x.every((r) => now - r.seen >= ONLINE)) return head + '\n\n\u26D4 Poora laptop band lagta hai (' + ago(now - Math.max.apply(null, x.map((r) => r.seen))) + ' se).';
    const lines = [];
    for (const r of x) {
      const p = problems(r, now);
      if (p.length) lines.push('\u2022 ' + who(r) + ': ' + p.join(', '));
    }
    const shown = lines.slice(0, MAX_LINES);
    if (lines.length > MAX_LINES) shown.push('... aur ' + (lines.length - MAX_LINES) + ' line');
    return [head, '', ...shown].join('\n');
  }
  const out = [];
  let total = 0;
  let bad = 0;
  for (const n of Object.keys(g).sort(byLaptop)) {
    const x = g[n];
    const st = stat(x);
    total += st.total;
    bad += st.bad;
    const dead = x.length >= 3 && x.every((r) => now - r.seen >= ONLINE);
    out.push(n + ': ' + st.total + ' ID \u00b7 ' + (dead ? '\u26D4 poora laptop band' : '\u2705 ' + st.ok + ' theek' + (st.bad ? ' \u00b7 \u26A0\uFE0F ' + st.bad + ' masla' : '')));
  }
  const shown = out.slice(0, MAX_LINES);
  if (out.length > MAX_LINES) shown.push('... aur ' + (out.length - MAX_LINES) + ' laptop');
  return ['\u{1F5A5}\uFE0F *IDs: ' + total + ' \u00b7 \u2705 ' + (total - bad) + ' theek \u00b7 \u26A0\uFE0F ' + bad + ' masla*', '', ...shown, '', '_Ek laptop ki detail: ids 3_'].join('\n');
}

// the owner's text -> an answer, or null when it is not one of these commands
function command(text, reg, seen, now) {
  const t = String(text || '').trim();
  let m;
  if ((m = /^ids(?:\s+(?:laptop\s*)?(\d{1,2}))?$/i.exec(t))) return idsReport(reg, seen, now, m[1] ? Number(m[1]) : 0);
  if ((m = /^ads(?:\s+(?:laptop\s*)?(\d{1,2}))?$/i.exec(t))) return adsReport(reg, seen, now, m[1] ? Number(m[1]) : 0);
  return null;
}

module.exports = { record, prune, command, adsReport, idsReport, dayKey, ONLINE };
