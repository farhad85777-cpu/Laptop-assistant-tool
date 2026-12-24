'use strict';
// Looks after the WhatsApp login files. A laptop that loses power in the middle of writing can leave creds.json (and even the
// library's own .bak beside it) full of nothing; the program then stood still for ever. So a checked copy is kept in a folder of its own.
const fs = require('fs');
const path = require('path');

function createLogin(authDir, log) {
  const main = path.join(authDir, 'creds.json');
  const copyDir = authDir + '-copy';
  const copy = path.join(copyDir, 'creds.json');
  const older = path.join(copyDir, 'creds-older.json');
  let scanned = false;

  // 'ok' | 'bad' | 'missing'. A file that only cannot be read right now (locked by Windows or an antivirus) throws: it is never treated as damaged.
  const look = (file, test) => {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return 'missing';
      throw e;
    }
    try {
      return test(JSON.parse(raw)) ? 'ok' : 'bad';
    } catch (e) {
      return 'bad';
    }
  };
  const isLogin = (c) => !!(c && c.noiseKey && c.signedIdentityKey && c.signedPreKey);
  const isLinked = (c) => isLogin(c) && !!(c.me && c.me.id);
  // written completely to the disk before it gets its name, so a power cut leaves either the old or the new file
  const write = (file, data) => {
    const tmp = file + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  };

  return {
    copyDir,
    // Before connecting. Returns '' (nothing to do), 'restored' or 'new' (no good copy left: a new QR code is needed).
    heal() {
      const a = look(main, isLogin);
      const b = look(main + '.bak', isLogin);
      let did = '';
      if (a === 'bad' && b === 'ok') {
        fs.rmSync(main, { force: true }); // the library takes its .bak
        did = 'restored';
      } else if (a !== 'ok' && b !== 'ok') {
        const from = [copy, older].find((f) => look(f, isLinked) === 'ok');
        if (from) {
          fs.mkdirSync(authDir, { recursive: true });
          fs.rmSync(main + '.bak', { force: true });
          write(main, fs.readFileSync(from));
          did = 'restored';
        } else if (a === 'bad' || b === 'bad') {
          fs.rmSync(authDir, { recursive: true, force: true });
          did = 'new';
        }
      }
      if (did) log('whatsapp: the login file was damaged, ' + (did === 'restored' ? 'the safe copy is used' : 'a new QR code is needed'));
      // the small key files, once per start: a damaged one is taken from its .bak or removed (WhatsApp makes a new one by itself)
      if (!scanned && fs.existsSync(authDir)) {
        let n = 0;
        for (const f of fs.readdirSync(authDir)) {
          if (!f.endsWith('.json') || f === 'creds.json') continue;
          const file = path.join(authDir, f);
          try {
            if (look(file, () => true) !== 'bad') continue;
            if (look(file + '.bak', () => true) === 'ok') write(file, fs.readFileSync(file + '.bak'));
            else {
              fs.rmSync(file, { force: true });
              fs.rmSync(file + '.bak', { force: true });
            }
            n++;
          } catch (e) {
            /* locked just now: left alone */
          }
        }
        if (n) log('whatsapp: ' + n + ' damaged key file(s) repaired');
      }
      scanned = true;
      return did;
    },
    // after the login was saved: keep a checked copy, and the one before it
    keep() {
      try {
        const raw = fs.readFileSync(main);
        if (!isLinked(JSON.parse(raw.toString('utf8')))) return false;
        fs.mkdirSync(copyDir, { recursive: true });
        if (look(copy, isLinked) === 'ok') {
          if (fs.readFileSync(copy).equals(raw)) return true;
          write(older, fs.readFileSync(copy));
        }
        write(copy, raw);
        return true;
      } catch (e) {
        log('whatsapp: safe copy not written: ' + e.message);
        return false;
      }
    },
    // the link was removed: the copy goes first, so that an old login can never come back
    wipe() {
      fs.rmSync(copyDir, { recursive: true, force: true });
      fs.rmSync(authDir, { recursive: true, force: true });
    }
  };
}
module.exports = { createLogin };
