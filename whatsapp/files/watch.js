'use strict';
// Tells the owner when a laptop has gone quiet, and sends the day's summary. Only the laptop in charge runs this.
// Everything goes by Pakistan time (UTC+5, no summer time), whatever the laptop's own clock zone is.
const MIN = 60000;
const H = 60 * MIN;
const DAY = 24 * H;
const OFF_AFTER = 20 * MIN; // quiet this long = off
const TOGETHER = 12 * MIN; // others that are quiet this long already go into the same message
const AGAIN = 2 * H; // the same laptop is not announced more often
const QUIET_TILL = 9; // midnight to 9: nothing about laptops
const SUMMARY_AT = 23;

const pk = (t) => {
  const d = new Date(t + 5 * H);
  return { h: d.getUTCHours(), day: d.toISOString().slice(0, 10) };
};
const short = (n) => String(n).replace(/^(ladies|male)\s+(?=laptop)/i, '');
const names = (l) => {
  const s = l.map((x) => short(x.name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const nums = s.map((x) => (/^laptop\s*(\d+)$/i.exec(x) || [])[1]);
  return s.length > 1 && nums.every(Boolean) ? 'Laptop ' + nums.join(', ') : s.join(', ');
};
const ago = (ms) => (ms < 90 * MIN ? Math.round(ms / MIN) + ' minute' : ms < 36 * H ? Math.round(ms / H) + ' ghante' : Math.round(ms / DAY) + ' din');

// o: { relay, laptops() -> [{ name, seen }], label, online }
function createWatch(o) {
  let since = 0;
  let last = 0;
  const get = (k) => o.relay.state.sys[k];
  const set = (k, v) => {
    o.relay.state.sys[k] = Object.assign(v, { u: o.relay.now() });
    o.relay.changed();
  };
  const isOn = () => !(get('alerts') && get('alerts').off);
  return {
    isOn,
    setOn(on) {
      set('alerts', { off: !on });
    },
    stop() {
      since = last = 0;
    },
    tick() {
      const now = o.relay.now();
      if (!since || now - last > 5 * MIN || now < last) since = now; // just taken over, or the laptop was asleep: look for a while first
      last = now;
      const t = pk(now);
      if (t.h >= SUMMARY_AT && (get('sum') || {}).day !== t.day) {
        set('sum', { day: t.day });
        const x = o.relay.todayStats();
        const all = o.laptops();
        o.relay.say(
          ['\u{1F4C5} *' + o.label + '*: aaj ka khulasa', 'Naye customer message: ' + x.fresh, 'Jawab diye (chat): ' + x.replied, 'Abhi baqi: ' + x.waiting + (x.hot ? ' (\u{1F525} garam: ' + x.hot + ')' : ''), 'Average jawab ka waqt: ' + (x.avgMin === null ? '-' : x.avgMin + ' min'), 'Laptop online: ' + all.filter((l) => now - l.seen < o.online).length + ' / ' + all.length].join('\n')
        );
      }
      if (!isOn() || t.h < QUIET_TILL || now - since < OFF_AFTER) return;
      const all = o.laptops();
      const count = 'Online: ' + all.filter((l) => now - l.seen < o.online).length + ' / ' + all.length;
      const mark = (list) => list.forEach((l) => set('lap:' + l.name, { at: now }));
      if (t.h < QUIET_TILL + 2 && (get('morn') || {}).day !== t.day) {
        set('morn', { day: t.day });
        const off = all.filter((l) => now - l.seen >= OFF_AFTER && now - l.seen < 3 * DAY);
        if (off.length) {
          mark(off);
          o.relay.say('\u26A0\uFE0F *' + o.label + '*: subah ki report\nYeh abhi band hain (' + off.length + '): ' + names(off) + '\n' + count);
        }
        return;
      }
      const fresh = (l) => {
        const a = (get('lap:' + l.name) || {}).at || 0;
        return now - l.seen < 6 * H && a < l.seen && now - a >= AGAIN;
      };
      if (!all.some((l) => fresh(l) && now - l.seen >= OFF_AFTER)) return;
      const off = all.filter((l) => fresh(l) && now - l.seen >= TOGETHER);
      mark(off);
      const oldest = Math.max(...off.map((l) => now - l.seen));
      o.relay.say('\u26A0\uFE0F *' + o.label + '*: ' + names(off) + (off.length > 1 ? ' band hain' : ' band hai') + '\n' + ago(oldest) + ' se rabta nahi. Laptop, Chrome ya internet check karwa lein.\n' + count);
    }
  };
}
module.exports = { createWatch, pk, names };
