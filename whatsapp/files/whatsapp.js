'use strict';
// The linked WhatsApp number. Only messages from the owner's number are ever read;
// every other chat is ignored, and no old history is downloaded.
const fs = require('fs');
const path = require('path');
const { createLogin } = require('./login');

const digits = (jid) => String(jid || '').split('@')[0].split(':')[0];

function createWhatsApp({ authDir, getOwner, onOwnerMessage, log, lib: injected }) {
  const info = { connected: false, linked: false, qr: '', number: '', error: '' };
  let sock = null;
  let lib = injected || null; // the real library is loaded when the first connection starts (the tests hand in a pretend one)
  let stopped = false;
  let timer = null;
  const login = createLogin(authDir, log);
  let restored = false; // running on the safe copy, and WhatsApp has not accepted it yet
  let note = ''; // why a new QR code is shown
  let fails = 0; // connection attempts in a row that did not work: the waiting time grows, so a bad line is not hammered
  const verFile = path.join(path.dirname(authDir), 'wa-version.json');

  const later = (ms) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => connect().catch((e) => fail(e)), ms);
  };
  const fail = (e) => {
    info.error = String((e && e.message) || e);
    log('whatsapp: ' + info.error);
    fails++;
    later(Math.min(30000, 10000 * Math.min(fails, 3)));
  };

  async function connect() {
    lib = lib || (await import('@whiskeysockets/baileys'));
    const pino = (await import('pino')).default;
    const healed = login.heal();
    if (healed === 'restored') restored = true;
    if (healed === 'new') {
      restored = false;
      note = 'The WhatsApp login file on this laptop was damaged (often after a sudden power off). Scan the new QR code with the sending phone. In the phone, log out the old entry of this laptop under Linked devices.';
    }
    const { state, saveCreds } = await lib.useMultiFileAuthState(authDir);
    info.linked = !!state.creds.me;
    // The WhatsApp Web version is looked up at most once a day (it is a big download); every reconnect used to repeat it.
    let version;
    let cached = null;
    try {
      cached = JSON.parse(fs.readFileSync(verFile, 'utf8'));
    } catch (e) {
      /* none yet */
    }
    if (cached && Array.isArray(cached.version) && Date.now() - cached.at < 24 * 3600e3) version = cached.version;
    else {
      try {
        const v = await lib.fetchLatestWaWebVersion({ signal: AbortSignal.timeout(8000) });
        if (v && v.isLatest) {
          version = v.version;
          fs.writeFileSync(verFile, JSON.stringify({ version, at: Date.now() }));
        }
      } catch (e) {
        if (cached && Array.isArray(cached.version)) version = cached.version; // the older one is better than none
      }
    }
    const s = lib.makeWASocket(
      Object.assign(
        {
          auth: state,
          logger: pino({ level: 'silent' }),
          browser: lib.Browsers.windows('Chrome'),
          markOnlineOnConnect: false,
          syncFullHistory: false,
          shouldSyncHistoryMessage: () => false,
          generateHighQualityLinkPreview: false
        },
        version ? { version } : {}
      )
    );
    sock = s;
    s.ev.on('creds.update', async () => {
      try {
        await saveCreds();
        if (s === sock && !stopped) login.keep();
      } catch (e) {
        log('whatsapp: login not saved: ' + e.message);
      }
    });
    s.ev.on('connection.update', (u) => {
      if (s !== sock) return;
      if (u.qr) {
        info.qr = u.qr;
        info.linked = false;
        info.error = note;
      }
      if (u.connection === 'open') {
        fails = 0;
        restored = false;
        note = '';
        login.keep();
        info.connected = true;
        info.linked = true;
        info.qr = '';
        info.error = '';
        info.number = digits(s.user && s.user.id);
        log('whatsapp: connected');
      }
      if (u.connection === 'close') {
        info.connected = false;
        info.qr = '';
        const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output && u.lastDisconnect.error.output.statusCode;
        log('whatsapp: closed ' + (code || ''));
        if (stopped) return;
        if (code === lib.DisconnectReason.loggedOut || (restored && code === lib.DisconnectReason.badSession)) {
          restored = false;
          login.wipe();
          info.linked = false;
          info.number = '';
          info.error = 'WhatsApp was logged out from the phone. Scan the new QR code to link it again.';
          later(1500);
        } else if (code === lib.DisconnectReason.restartRequired) later(500);
        else if (code === lib.DisconnectReason.connectionReplaced) later(30000);
        else {
          if (code === 405) fs.rmSync(verFile, { force: true }); // WhatsApp says the version is too old: look it up again
          info.error = 'Cannot reach WhatsApp. Check the internet and the VPN.';
          fails++;
          later(Math.min(30000, 4000 * 2 ** Math.min(fails - 1, 3))); // 4, 8, 16, 30 seconds, then every 30
        }
      }
    });
    s.ev.on('messages.upsert', async ({ messages }) => {
      for (const m of messages || []) {
        try {
          await incoming(s, m);
        } catch (e) {
          log('whatsapp: message error ' + e.message);
        }
      }
    });
  }

  async function fromOwner(s, key) {
    const owner = getOwner();
    const jids = [key.remoteJid, key.remoteJidAlt].filter(Boolean);
    if (jids.some((j) => j.endsWith('@g.us') || j.endsWith('@broadcast') || j.endsWith('@newsletter'))) return false;
    for (const j of jids) if (j.endsWith('@s.whatsapp.net') && digits(j) === owner) return true;
    for (const j of jids) {
      if (!j.endsWith('@lid')) continue;
      const pn = await s.signalRepository.lidMapping.getPNForLID(j);
      if (pn && digits(pn) === owner) return true;
    }
    return false;
  }

  async function incoming(s, m) {
    if (!m.message || !m.key || m.key.fromMe) return;
    if (!(await fromOwner(s, m.key))) return;
    const c = lib.normalizeMessageContent(m.message) || {};
    if (c.protocolMessage || c.reactionMessage || c.senderKeyDistributionMessage && Object.keys(c).length <= 2) return;
    const ext = c.extendedTextMessage;
    const text = c.conversation || (ext && ext.text) || '';
    const media = !!(c.imageMessage || c.audioMessage || c.videoMessage || c.documentMessage || c.stickerMessage || c.contactMessage || c.locationMessage);
    if (!text && !media) return;
    const ctx = (ext && ext.contextInfo) || (c.imageMessage && c.imageMessage.contextInfo) || (c.audioMessage && c.audioMessage.contextInfo) || {};
    // the words of the swiped message: its first line says which office it came from
    let quotedText = '';
    if (ctx.quotedMessage) {
      const q = lib.normalizeMessageContent(ctx.quotedMessage) || {};
      quotedText = String(q.conversation || (q.extendedTextMessage && q.extendedTextMessage.text) || '').slice(0, 1500);
    }
    onOwnerMessage({ id: m.key.id, text, media: media && !text, quotedId: ctx.stanzaId || '', quotedText, at: Number(m.messageTimestamp || 0) * 1000 });
  }

  return {
    info,
    start() {
      stopped = false;
      connect().catch(fail);
    },
    // A fixed message id for one message: if it has to be sent again after a reconnect (nobody knows whether the first try arrived),
    // WhatsApp sees the same id and does not show a second copy.
    newId() {
      try {
        return lib && lib.generateMessageIDV2 ? lib.generateMessageIDV2(sock && sock.user && sock.user.id) : '';
      } catch (e) {
        return '';
      }
    },
    async send(text, messageId) {
      if (!info.connected) throw new Error('not connected');
      const r = await sock.sendMessage(getOwner() + '@s.whatsapp.net', { text, linkPreview: null }, messageId ? { messageId } : undefined); // no web page is fetched for a preview
      return r && r.key && r.key.id;
    },
    // the link looks stuck (a send got no answer): close it and connect again
    reset() {
      info.connected = false;
      try {
        sock && sock.end(undefined);
      } catch (e) {
        /* already gone */
      }
      log('whatsapp: connecting again');
      later(2000);
    },
    async relink() {
      try {
        if (sock && info.linked) await sock.logout();
      } catch (e) {
        /* already gone */
      }
      clearTimeout(timer);
      const old = sock;
      sock = null;
      try {
        old && old.end(undefined);
      } catch (e) {}
      login.wipe();
      restored = false;
      note = '';
      info.connected = info.linked = false;
      info.qr = info.number = '';
      later(1000);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      try {
        sock && sock.end(undefined);
      } catch (e) {}
    }
  };
}

module.exports = { createWhatsApp };
