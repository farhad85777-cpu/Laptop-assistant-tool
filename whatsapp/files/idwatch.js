'use strict';
// Tells the owner ONCE when an ID is locked, logged out or blocked on Marketplace, and once when it works again.
// What was told is kept in the shared state (saved on the disk, copied to the backup laptop), so a restart or another laptop in charge never repeats it.
const FB_AFTER = 2; // minutes the Facebook state must have lasted (the extension counts them)
const TOGETHER = 30000; // what comes within half a minute goes into one message: many IDs at once must not become many WhatsApp messages
const MAX_LINES = 30;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\s*]+/g, ' ').trim().slice(0, n);

const TEXT = {
  checkpoint: 'Facebook ne ID band ki hai',
  loggedout: 'logout hai, dobara login karein',
  blocked: 'Marketplace band hai'
};

function createIdWatch(relay) {
  const wait = new Map(); // installId -> { who, short, bad: [kinds], good, next }
  let first = 0;
  const key = (id) => 'id:' + id;
  const told = (id) => relay.state.sys[key(id)] || {};
  const put = (id, v) => {
    relay.state.sys[key(id)] = { fb: v.fb || '', mp: v.mp || '', u: relay.now() };
    relay.changed();
  };
  return {
    // one report of one Chrome profile. '' (or anything unknown) = not known: it changes nothing.
    report(b) {
      const id = clean(b && b.installId, 60);
      if (!id) return;
      const was = told(id);
      const next = { fb: was.fb || '', mp: was.mp || '' };
      const bad = [];
      if (b.fb === 'ok') next.fb = '';
      else if ((b.fb === 'checkpoint' || b.fb === 'loggedout') && Number(b.fbMin) >= FB_AFTER) next.fb = b.fb;
      if (b.mp === 'ok') next.mp = '';
      else if (b.mp === 'blocked') next.mp = 'blocked';
      if (next.fb && next.fb !== was.fb) bad.push(next.fb);
      if (next.mp && !was.mp) bad.push(next.mp);
      if (next.fb === (was.fb || '') && next.mp === (was.mp || '')) return void wait.delete(id); // nothing new (or it was over before it was told)
      const good = !bad.length && !next.fb && !next.mp;
      if (!bad.length && !good) return void (wait.delete(id), put(id, next)); // one of two problems is over: the ID does not work yet
      const no = Math.round(Number(b.idNo)) || 0;
      const name = clean(b.profile, 60);
      const short = no ? 'ID ' + no : name || 'ID ?';
      if (!wait.size) first = relay.now();
      wait.set(id, { laptop: clean(b.laptop, 40) || 'Laptop ?', short, who: no && name ? short + ' (' + name + ')' : short, bad, good, next });
    },
    tick() {
      if (!wait.size || (relay.now() - first < TOGETHER && relay.now() >= first)) return;
      const all = [...wait.entries()];
      wait.clear();
      for (const [id, x] of all) put(id, x.next);
      const send = (list, icon, title, line) => {
        if (!list.length) return;
        if (list.length === 1) return relay.say(icon + ' ' + line(list[0]));
        const sorted = list.map(line).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
        for (let i = 0; i < sorted.length; i += MAX_LINES) relay.say([icon + ' *' + title + '*', ...sorted.slice(i, i + MAX_LINES).map((l) => '\u2022 ' + l)].join('\n'));
      };
      const v = all.map((e) => e[1]);
      send(v.filter((x) => x.bad.length), '\u26A0\uFE0F', 'In IDs mein masla hai', (x) => x.laptop + ', ' + x.who + ': ' + x.bad.map((k) => TEXT[k]).join(', '));
      send(v.filter((x) => x.good), '\u2705', 'Yeh IDs wapas chal pari', (x) => x.laptop + ', ' + x.who + ': ' + x.short + ' wapas chal pari');
    },
    stop() {
      wait.clear();
    }
  };
}
module.exports = { createIdWatch };
