'use strict';
// Two offices on one WhatsApp number. Every office has its own main + backup laptop and its own ticket numbers; the word in
// the ticket (#Ladies12, #Male12) says whose it is, so a reply is taken by that office only and the other one stays silent.
const fs = require('fs');
const path = require('path');

const OFFICES = {
  ladies: { id: 'ladies', word: 'Ladies', label: 'Ladies office' },
  male: { id: 'male', word: 'Male', label: 'Male office' }
};
const DEFAULT = 'ladies'; // the first office: it runs on without any setting, and it answers what belongs to nobody
const idOf = (w) => (/^m/i.test(String(w || '')) ? 'male' : 'ladies');
const cleanId = (v) => {
  const s = String(v || '').trim().toLowerCase();
  return OFFICES[s] ? s : '';
};
const tag = (office, code) => '#' + (OFFICES[office] ? OFFICES[office].word : '') + code;

// what the owner types at the start: "#Male12 yes", "#male 12 yes", "Male12 yes", "#M12 yes" -> { office, code, rest }
function typed(text) {
  const s = String(text || '');
  const m = /^#\s*(ladies|lady|male|l|m)\s*[-:#]?\s*(\d{1,4})(?!\d)[\s:\-]*/i.exec(s) || /^(ladies|male)#?(\d{1,4})(?!\d)[\s:\-]*/i.exec(s);
  return m ? { office: idOf(m[1]), code: Number(m[2]), rest: s.slice(m[0].length).trim() } : null;
}
// the office (and number) of one of our own messages, from its text. The program's own line comes before any customer text, so the first one counts.
function ofMessage(text) {
  const s = String(text || '');
  const m = /#(Ladies|Male)(\d{1,4})(?!\d)|\*(Ladies|Male) office\*/.exec(s);
  return m ? { office: idOf(m[1] || m[3]), code: m[2] ? Number(m[2]) : 0 } : null;
}
// "male ids 3" / "ids 3 male" -> { office, text: 'ids 3' }
function commandFor(text) {
  const s = String(text || '').trim();
  let m = /^(ladies|male)\s+(.+)$/i.exec(s);
  if (m) return { office: idOf(m[1]), text: m[2].trim() };
  m = /^(.+?)\s+(ladies|male)$/i.exec(s);
  return m ? { office: idOf(m[2]), text: m[1].trim() } : null;
}
const IS_COMMAND = /^(status|waiting|today|auto(\s+(on|off))?|alerts(\s+(on|off))?|(ids|ads)(\s+(laptop\s*)?\d{1,2})?)$/i;

// The office of this laptop: written once by the Setup into the data folder, which updates never touch.
function read(dataDir, cfg) {
  try {
    const v = cleanId(fs.readFileSync(path.join(dataDir, 'office.txt'), 'utf8').replace(/^\uFEFF/, ''));
    if (v) return v;
  } catch (e) {
    /* not written: the first office */
  }
  return cleanId(cfg && cfg.office) || DEFAULT;
}

module.exports = { OFFICES, DEFAULT, cleanId, tag, typed, ofMessage, commandFor, IS_COMMAND, read };
