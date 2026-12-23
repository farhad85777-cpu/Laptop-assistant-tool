'use strict';
const fs = require('fs');
const path = require('path');
const { createBridge } = require('./server');
const { createWhatsApp } = require('./whatsapp');

const dataDir = process.env.MMWA_DATA || path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });
const logFile = path.join(dataDir, 'log.txt');
// the log holds only connection events, never message texts
const log = (s) => {
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1e6) fs.renameSync(logFile, logFile + '.old');
    fs.appendFileSync(logFile, new Date().toISOString() + ' ' + s + '\n');
  } catch (e) {}
};
process.on('uncaughtException', (e) => {
  log('crash: ' + (e.stack || e.message));
  process.exit(1);
});
process.on('unhandledRejection', (e) => log('error: ' + ((e && e.message) || e)));

const defaults = require('./defaults.json');
const bridge = createBridge({ dataDir, defaults, whatsapp: createWhatsApp, log });
bridge.start().then(
  (port) => {
    log('started on port ' + port);
    // a freshly installed update counts as good once it has been running for a minute and a half
    const t = setTimeout(() => {
      try {
        const f = path.join(dataDir, 'update-state.json');
        const st = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (st.pending) {
          fs.writeFileSync(f, JSON.stringify(Object.assign({}, st, { pending: false, confirmedAt: Date.now() })));
          log('update ' + st.to + ' confirmed');
        }
      } catch (e) {}
    }, 90000);
    if (t.unref) t.unref();
  },
  (e) => {
    log('cannot start: ' + e.message);
    process.exit(e.code === 'EADDRINUSE' ? 3 : 1);
  }
);
