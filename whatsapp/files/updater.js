'use strict';
// The program updates itself: it looks at the update link every few hours, checks the signature and every file's hash,
// keeps a copy of the old version, replaces only the changed files and restarts. Nothing unsigned is ever used.
//   The pack lives in the folder "whatsapp" of the update link:  latest.json, latest.sig, files/<path>
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

// The same public key as the extension updates. Only the owner holds the matching private key.
const PUBLIC_KEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAENlqM81X4PrGIyDSbV14ZAktwWHTRd3RcTyJVsYF8hJRATL9gz/SB+bZlbOtUM0iKQMm8tQHIu/sO/rwyo/98Mw==';
const PRODUCT = 'marketplace-whatsapp-program';
const NEVER = new Set(['defaults.json']); // the laptop's own key: never replaced
const MAX_JSON = 300e3;
const MAX_FILE = 6e6;
const MAX_ALL = 40e6;

const verParts = (v) => String(v || '').split('.').map((x) => Number(x) || 0);
function cmpVer(a, b) {
  const x = verParts(a), y = verParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const safePath = (p) => typeof p === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.\-/]*$/.test(p) && !p.split('/').some((x) => x === '..' || x === '' || x === '.') && p.length < 120;

function verifySig(body, sigText, pub) {
  const sig = Buffer.from(String(sigText || '').trim(), 'base64');
  if (sig.length !== 64) return false;
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(pub || PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' });
    return crypto.verify('sha256', body, { key, dsaEncoding: 'ieee-p1363' }, sig);
  } catch (e) {
    return false;
  }
}

function walk(dir, base) {
  const out = [];
  for (const n of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + n.name : n.name;
    if (n.isDirectory()) out.push(...walk(path.join(dir, n.name), rel));
    else out.push(rel);
  }
  return out;
}

// plain words for the owner when the update link cannot be reached
function friendly(e) {
  const m = String((e && e.message) || e || '');
  if (/^http 404/.test(m)) return 'No update is on the update link yet. The old version keeps working.';
  if ((e && (e.name === 'TimeoutError' || e.name === 'AbortError')) || /fetch failed|timed out|timeout|aborted|ENOTFOUND|ECONN|EAI_AGAIN|network/i.test(m + ' ' + String(e && e.cause && (e.cause.code || e.cause.message || '')))) return 'Cannot reach the update link (is the internet working?). Try again later. The old version keeps working.';
  return m;
}

function createUpdater(o) {
  const appDir = o.appDir;
  const dataDir = o.dataDir;
  const log = o.log || (() => {});
  const getCfg = o.getCfg || (() => ({}));
  const busy = o.busy || (() => false);
  const restart = o.restart || (() => process.exit(0));
  const note = o.note || (() => {});
  const doFetch = o.fetch || fetch;
  const pub = o.publicKey || PUBLIC_KEY;
  const version = o.version;
  const retryMs = o.retryMs || 120e3; // when a message is being sent at the moment of an automatic install, look again soon
  const prevDir = appDir + '.prev';
  const newDir = appDir + '.new';
  const stateFile = path.join(dataDir, 'update-state.json');
  const histFile = path.join(dataDir, 'update-history.json');

  const readJ = (f, d) => {
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (e) {
      return d;
    }
  };
  const writeJ = (f, v) => {
    fs.writeFileSync(f + '.tmp', JSON.stringify(v));
    fs.renameSync(f + '.tmp', f);
  };

  let hist = readJ(histFile, []);
  if (!Array.isArray(hist)) hist = [];
  const saveHist = () => {
    try {
      writeJ(histFile, hist.slice(-6));
    } catch (e) {
      log('history save failed: ' + e.message);
    }
  };
  // the first start of a version (also after a new Setup) goes into the history
  if (!hist.length || hist[hist.length - 1].version !== version) {
    const st = readJ(stateFile, {});
    const how = st.pending && st.to === version ? st.how || 'auto' : st.rolledBackTo === version ? 'rollback' : 'setup';
    hist.push({ version, at: Date.now(), how, from: (hist[hist.length - 1] || {}).version || '', note: (st.pending && st.to === version && st.note) || '' });
    saveHist();
  }

  const s = { state: 'idle', error: '', checkedAt: 0, nextAt: 0, latest: null, progress: '' };
  let timer = null;
  let running = false;
  let postponed = false;

  async function get(url, max, ms) {
    const r = await doFetch(url, { signal: AbortSignal.timeout(ms || 20000), cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
    if (!r.ok) throw new Error('http ' + r.status);
    const ab = await r.arrayBuffer();
    if (ab.byteLength > max) throw new Error('file too big');
    return Buffer.from(ab);
  }
  const baseUrl = () => {
    let u = String(getCfg().updUrl || '').trim();
    if (!u) return '';
    if (!u.endsWith('/')) u += '/';
    return u;
  };

  // reads and checks the pack's list. Returns { doc } or throws.
  async function readPack(base) {
    const body = await get(base + 'latest.json', MAX_JSON, 20000);
    const sig = (await get(base + 'latest.sig', 2000, 20000)).toString('utf8');
    if (!verifySig(body, sig, pub)) throw new Error('the signature is not valid: nothing was used');
    const doc = JSON.parse(body.toString('utf8'));
    if (doc.format !== 1 || doc.product !== PRODUCT) throw new Error('this is not a program update');
    if (!/^\d+\.\d+\.\d+$/.test(String(doc.version))) throw new Error('bad version');
    if (!Array.isArray(doc.files) || !doc.files.length || doc.files.length > 400) throw new Error('bad file list');
    let all = 0;
    for (const f of doc.files) {
      if (!safePath(f.path) || NEVER.has(f.path) || !/^[0-9a-f]{64}$/.test(f.sha256) || !(f.size >= 0 && f.size <= MAX_FILE)) throw new Error('bad entry in the file list');
      all += f.size;
    }
    if (all > MAX_ALL) throw new Error('update too big');
    for (const d of doc.delete || []) if (!safePath(d) || NEVER.has(d)) throw new Error('bad delete entry');
    return doc;
  }

  async function check(opts) {
    opts = opts || {};
    if (running) return status();
    running = true;
    postponed = false;
    s.state = 'checking';
    s.error = '';
    try {
      const base = baseUrl();
      if (!base) throw new Error('no update link is set');
      const doc = await readPack(base);
      s.checkedAt = Date.now();
      s.latest = { version: doc.version, note: String(doc.note || '').slice(0, 300), built: doc.built || '' };
      const newer = cmpVer(doc.version, version) > 0;
      const st = readJ(stateFile, {});
      const skipped = st.skip && cmpVer(doc.version, st.skip) <= 0; // the version we went back from stays off until the owner asks
      if (!newer) s.state = 'current';
      else if (opts.lookOnly || (!opts.install && (skipped || getCfg().updAuto === false))) s.state = 'available';
      else {
        // pressing "Update now" waits up to 12 seconds for a quiet moment, then goes ahead (nothing is lost: the waiting messages are saved and sent after the restart)
        if (opts.manual && !opts.now && busy()) {
          s.state = 'downloading'; // the person pressed the button: show that it is on its way while it waits for a quiet moment (up to 12 s)
          s.progress = 'Waiting for a quiet moment';
          for (let i = 0; i < 12 && busy(); i++) await new Promise((r) => setTimeout(r, 1000));
        }
        if (!opts.manual && !opts.now && busy()) {
          s.state = 'available';
          s.error = 'waiting for a quiet moment (a message is being sent)';
          postponed = true;
        } else await install(doc, base, opts.manual ? 'manual' : 'auto');
      }
    } catch (e) {
      s.state = 'error';
      s.error = friendly(e);
      s.checkedAt = Date.now();
      log('update: ' + e.message);
    } finally {
      running = false;
    }
    return status();
  }

  async function install(doc, base, how) {
    s.state = 'downloading';
    log('update: installing ' + doc.version);
    fs.rmSync(newDir, { recursive: true, force: true });
    fs.cpSync(appDir, newDir, { recursive: true });
    const changed = [];
    for (const f of doc.files) {
      const dst = path.join(newDir, f.path);
      let have = null;
      try {
        have = fs.readFileSync(dst);
      } catch (e) {}
      if (have && sha(have) === f.sha256) continue;
      s.progress = f.path;
      const buf = await get(base + 'files/' + f.path, MAX_FILE, 60000);
      if (buf.length !== f.size || sha(buf) !== f.sha256) throw new Error('file ' + f.path + ' does not match its hash: nothing was installed');
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, buf);
      changed.push(f.path);
    }
    // everything in the new copy must be exactly what was signed, and every .js file must at least read as code
    for (const f of doc.files) {
      const buf = fs.readFileSync(path.join(newDir, f.path));
      if (sha(buf) !== f.sha256) throw new Error('check failed for ' + f.path);
      if (/\.js$/.test(f.path)) new vm.Script('(function(exports,require,module,__filename,__dirname){' + buf.toString('utf8') + '\n})', { filename: f.path });
    }
    if (!fs.existsSync(path.join(newDir, 'main.js')) || !fs.existsSync(path.join(newDir, 'VERSION'))) throw new Error('the update has no main.js or VERSION');
    s.state = 'installing';
    s.progress = '';
    fs.rmSync(prevDir, { recursive: true, force: true });
    fs.cpSync(appDir, prevDir, { recursive: true }); // the old version, for "go back"
    writeJ(stateFile, { pending: true, phase: 'copying', from: version, to: doc.version, at: Date.now(), tries: 0, how, note: String(doc.note || '').slice(0, 300) });
    for (const p of changed.concat(['VERSION'].filter((x) => !changed.includes(x)))) {
      const from = path.join(newDir, p);
      const to = path.join(appDir, p);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to + '.new');
      fs.renameSync(to + '.new', to);
    }
    for (const d of doc.delete || []) fs.rmSync(path.join(appDir, d), { force: true });
    writeJ(stateFile, { pending: true, phase: 'done', from: version, to: doc.version, at: Date.now(), tries: 0, how, note: String(doc.note || '').slice(0, 300) });
    fs.rmSync(newDir, { recursive: true, force: true });
    note('Updated to version ' + doc.version + ' (' + changed.length + ' file' + (changed.length === 1 ? '' : 's') + '). Restarting.');
    log('update: ' + version + ' -> ' + doc.version + ' installed, restarting');
    s.state = 'restarting';
    setTimeout(() => restart(), 1500);
  }

  const prevVersion = () => {
    try {
      return fs.readFileSync(path.join(prevDir, 'VERSION'), 'utf8').trim();
    } catch (e) {
      return '';
    }
  };
  // back to the copy that was kept before the last update
  function rollback() {
    if (!fs.existsSync(path.join(prevDir, 'main.js'))) return { ok: false, error: 'There is no older copy to go back to.' };
    const prevVer = prevVersion();
    writeJ(stateFile, { pending: false, rolledBackTo: prevVer, skip: version, at: Date.now() });
    for (const rel of walk(prevDir, '')) {
      if (NEVER.has(rel)) continue;
      const to = path.join(appDir, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(prevDir, rel), to + '.new');
      fs.renameSync(to + '.new', to);
    }
    note('Went back to version ' + (prevVer || 'the older one') + '. Restarting.');
    s.state = 'restarting';
    setTimeout(() => restart(), 1500);
    return { ok: true, version: prevVer };
  }

  const status = () => ({
    version,
    state: s.state,
    error: s.error,
    progress: s.progress,
    checkedAt: s.checkedAt,
    nextAt: s.nextAt,
    latest: s.latest,
    available: !!(s.latest && cmpVer(s.latest.version, version) > 0),
    auto: getCfg().updAuto !== false,
    hours: Number(getCfg().updHours) || 5,
    canRollback: fs.existsSync(path.join(prevDir, 'main.js')) && prevVersion() !== version,
    prevVersion: prevVersion(),
    history: hist.slice(-6).reverse()
  });

  function schedule(ms) {
    clearTimeout(timer);
    s.nextAt = Date.now() + ms;
    timer = setTimeout(async () => {
      await check({}).catch(() => {});
      if (postponed) return schedule(retryMs); // an update is ready: do not wait another few hours because of one busy moment
      const h = Math.max(1, Number(getCfg().updHours) || 5);
      schedule(h * 3600e3 * (0.9 + Math.random() * 0.2));
    }, ms);
    if (timer.unref) timer.unref();
  }
  return {
    check,
    rollback,
    status,
    start(first) {
      schedule(first === undefined ? 60e3 + Math.random() * 120e3 : first);
    },
    stop() {
      clearTimeout(timer);
    }
  };
}

module.exports = { createUpdater, cmpVer, verifySig, safePath, PRODUCT, PUBLIC_KEY };
