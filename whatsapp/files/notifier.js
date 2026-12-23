'use strict';
// The helper that runs in the signed-in user's own Windows session (the program itself may run before anybody signs in,
// where Windows allows neither sound nor pop-ups). It asks the program for new alerts every second or two and then
//   - plays the chosen sound (a small WAV file through Windows' own sound player),
//   - shows a Windows notification; clicking it opens the window on that customer.
// It never reads message texts from anywhere else and never sends anything out of this laptop.
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const sounds = require('./sounds');

const BASE = process.env.MMWA_URL || 'http://localhost:3777';
const FAKE = process.env.MMWA_FAKE_NATIVE; // tests: write what would happen into this file
const IS_WIN = process.platform === 'win32';
const ROOT = path.resolve(__dirname, '..');
const CACHE = process.env.MMWA_SOUND_DIR || path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'MarketplaceWhatsApp', 'sounds');
const MY_VERSION = (() => {
  try {
    return fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim();
  } catch (e) {
    return '';
  }
})();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logFile = process.env.MMWA_NOTIFIER_LOG || path.join(ROOT, 'data', 'notifier-log.txt');
const log = (s) => {
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2e5) fs.renameSync(logFile, logFile + '.old');
    fs.appendFileSync(logFile, new Date().toISOString() + ' ' + s + '\n');
  } catch (e) {}
};

// ---------- PowerShell ----------
function ps(script, env, ms) {
  return new Promise((resolve) => {
    if (FAKE) return resolve({ ok: true });
    if (!IS_WIN) return resolve({ ok: false, error: 'not Windows' });
    const enc = Buffer.from(script, 'utf16le').toString('base64');
    let out = '';
    let done = false;
    const p = cp.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', enc], {
      windowsHide: true,
      env: Object.assign({}, process.env, env || {})
    });
    const end = (r) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve(r);
    };
    const t = setTimeout(() => {
      try {
        p.kill();
      } catch (e) {}
      end({ ok: false, error: 'timeout' });
    }, ms || 15000);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('error', (e) => end({ ok: false, error: e.message }));
    p.on('close', (code) => end(code === 0 ? { ok: true } : { ok: false, error: (out.trim() || 'exit ' + code).slice(0, 200) }));
  });
}
const fake = (line) => {
  if (FAKE) {
    try {
      fs.appendFileSync(FAKE, line + '\n');
    } catch (e) {}
  }
};

// ---------- sound ----------
async function playSound(name, volume) {
  const vol = Math.round(Math.max(0, Math.min(100, Number(volume) || 70)) / 5) * 5;
  const nm = sounds.SOUNDS[name] ? name : sounds.DEFAULTS.new;
  fake('sound ' + nm + ' ' + vol);
  try {
    fs.mkdirSync(CACHE, { recursive: true });
    const file = path.join(CACHE, nm + '-' + vol + '.wav');
    if (!fs.existsSync(file)) fs.writeFileSync(file, sounds.wav(nm, vol));
    return await ps('$p = New-Object System.Media.SoundPlayer $env:MM_WAV; $p.PlaySync()', { MM_WAV: file }, 12000);
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ---------- Windows notification ----------
const TOAST = [
  "$ErrorActionPreference = 'Stop'",
  "$app = 'Marketplace.WhatsApp'",
  'try {',
  "  $k = 'HKCU:\\SOFTWARE\\Classes\\AppUserModelId\\' + $app",
  '  if (-not (Test-Path $k)) { New-Item -Path $k -Force | Out-Null }',
  "  New-ItemProperty -Path $k -Name DisplayName -Value 'Marketplace WhatsApp' -PropertyType String -Force | Out-Null",
  "  if ($env:MM_ICON -and (Test-Path $env:MM_ICON)) { New-ItemProperty -Path $k -Name IconUri -Value $env:MM_ICON -PropertyType String -Force | Out-Null }",
  "} catch { $app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe' }",
  '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
  '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
  '$t = [Security.SecurityElement]::Escape($env:MM_TITLE)',
  '$b = [Security.SecurityElement]::Escape($env:MM_BODY)',
  '$l = [Security.SecurityElement]::Escape($env:MM_LAUNCH)',
  '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
  "$x.LoadXml('<toast activationType=\"protocol\" launch=\"' + $l + '\"><visual><binding template=\"ToastGeneric\"><text>' + $t + '</text><text>' + $b + '</text></binding></visual><audio silent=\"true\"/></toast>')",
  '$n = New-Object Windows.UI.Notifications.ToastNotification $x',
  '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show($n)'
].join('\n');

async function showToast(title, body, key) {
  fake('toast ' + title + ' | ' + body + ' | ' + (key || ''));
  return ps(TOAST, { MM_TITLE: String(title || '').slice(0, 120), MM_BODY: String(body || '').slice(0, 300), MM_LAUNCH: 'mmwa://open/' + encodeURIComponent(key || ''), MM_ICON: path.join(__dirname, 'icon.png') }, 15000);
}

// the click on a notification starts open.vbs through this address
async function registerProtocol() {
  const cmd = '"' + path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe') + '" "' + path.join(ROOT, 'open.vbs') + '" "%1"';
  fake('register ' + cmd);
  const s = [
    "$ErrorActionPreference = 'Stop'",
    "$k = 'HKCU:\\Software\\Classes\\mmwa'",
    'New-Item -Path $k -Force | Out-Null',
    "Set-ItemProperty -Path $k -Name '(default)' -Value 'URL:Marketplace WhatsApp'",
    "New-ItemProperty -Path $k -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null",
    "New-Item -Path ($k + '\\shell\\open\\command') -Force | Out-Null",
    "Set-ItemProperty -Path ($k + '\\shell\\open\\command') -Name '(default)' -Value $env:MM_CMD"
  ].join('\n');
  return ps(s, { MM_CMD: cmd }, 15000);
}

// ---------- talking to the program ----------
async function getJson(p) {
  const r = await fetch(BASE + p, { signal: AbortSignal.timeout(6000), cache: 'no-store' });
  if (!r.ok) throw new Error('http ' + r.status);
  return r.json();
}
async function postJson(p, body) {
  await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MM-UI': '1' }, body: JSON.stringify(body), signal: AbortSignal.timeout(6000) }).catch(() => {});
}

async function handle(a) {
  const res = {};
  if (a.sound) res.sound = await playSound(a.sound, a.volume);
  if (a.toast) res.toast = await showToast(a.toast.title, a.toast.body, a.key);
  if (a.id) await postJson('/ui/alert-result', { id: a.id, sound: a.sound ? res.sound : undefined, toast: a.toast ? res.toast : undefined });
}

// only one helper per laptop: the second one finds the door taken and stops (the starter script then leaves it alone)
function oneOnly() {
  if (FAKE && !process.env.MMWA_NOTIFIER_PORT) return Promise.resolve(true);
  return new Promise((resolve) => {
    const s = require('net').createServer();
    s.on('error', () => resolve(false));
    s.listen(Number(process.env.MMWA_NOTIFIER_PORT) || 37781, '127.0.0.1', () => resolve(true));
  });
}

async function main() {
  if (!(await oneOnly())) process.exit(3);
  log('helper started (' + MY_VERSION + ')');
  if (IS_WIN || FAKE) {
    const r = await registerProtocol();
    log('click address: ' + (r.ok ? 'registered' : 'not registered: ' + r.error));
  }
  let after = -1;
  let fails = 0;
  for (;;) {
    try {
      const j = await getJson('/ui/alerts?after=' + after + '&v=' + encodeURIComponent(MY_VERSION));
      fails = 0;
      if (j.version && MY_VERSION && j.version !== MY_VERSION) {
        log('the program has a new version: restarting the helper');
        process.exit(0);
      }
      after = j.seq;
      const list = j.alerts || [];
      if (list.length) {
        // one sound for a whole batch (the strongest one), one notification for every alert but at most 3
        const rank = { hot: 3, new: 2, reminder: 1 };
        const loud = list.filter((a) => a.sound).sort((a, b) => (rank[b.kind] || 0) - (rank[a.kind] || 0))[0];
        let shown = 0;
        for (const a of list) {
          if (a.test || a.kind === 'sound') {
            await handle(a);
            continue;
          }
          const b = Object.assign({}, a, { sound: a === loud ? a.sound : '' });
          if (shown >= 3) b.toast = null;
          else if (b.toast) shown++;
          await handle(b);
        }
        if (list.length > 3 && !list.some((a) => a.test)) await showToast('More messages', list.length - 3 + ' more customer message' + (list.length - 3 === 1 ? '' : 's') + ' in the window.', '');
      }
      await sleep(1200);
    } catch (e) {
      fails++;
      if (fails === 1) log('program not reachable: ' + e.message);
      await sleep(Math.min(15000, 2000 * fails));
    }
  }
}
if (require.main === module) main();
module.exports = { playSound, showToast, handle, TOAST };
