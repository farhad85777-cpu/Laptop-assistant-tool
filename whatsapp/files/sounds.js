'use strict';
// The notification sounds. Each one is a few notes; the same notes are used to make a small WAV file for Windows
// (played by the helper) and to play a copy in the window if the helper is not running.
// note: f = pitch in Hz, t = start (s), d = length (s), g = loudness (0-1), w = wave
const SOUNDS = {
  chime: { label: 'Chime', note: 'Two clear notes', notes: [{ f: 880, t: 0, d: 0.34, g: 0.9 }, { f: 1175, t: 0.16, d: 0.4, g: 0.9 }] },
  bell: { label: 'Bell', note: 'One long ring', notes: [{ f: 1568, t: 0, d: 1.0, g: 0.8 }, { f: 3136, t: 0, d: 0.5, g: 0.25 }, { f: 2349, t: 0, d: 0.7, g: 0.2 }] },
  dingdong: { label: 'Ding dong', note: 'Door bell', notes: [{ f: 659, t: 0, d: 0.45, g: 0.9 }, { f: 523, t: 0.4, d: 0.65, g: 0.9 }] },
  pop: { label: 'Pop', note: 'Short and light', notes: [{ f: 988, t: 0, d: 0.1, g: 0.9, w: 'triangle' }, { f: 1319, t: 0.09, d: 0.14, g: 0.9, w: 'triangle' }] },
  marimba: { label: 'Marimba', note: 'Three quick notes', notes: [{ f: 523, t: 0, d: 0.22, g: 0.9, w: 'triangle' }, { f: 659, t: 0.13, d: 0.22, g: 0.9, w: 'triangle' }, { f: 784, t: 0.26, d: 0.4, g: 0.9, w: 'triangle' }] },
  beeps: { label: 'Beeps', note: 'Three short beeps', notes: [{ f: 1000, t: 0, d: 0.12, g: 0.55, w: 'square' }, { f: 1000, t: 0.2, d: 0.12, g: 0.55, w: 'square' }, { f: 1000, t: 0.4, d: 0.12, g: 0.55, w: 'square' }] },
  urgent: { label: 'Urgent', note: 'Siren, hard to miss', notes: [{ f: 880, t: 0, d: 0.2, g: 0.7, w: 'square' }, { f: 660, t: 0.2, d: 0.2, g: 0.7, w: 'square' }, { f: 880, t: 0.4, d: 0.2, g: 0.7, w: 'square' }, { f: 660, t: 0.6, d: 0.2, g: 0.7, w: 'square' }, { f: 880, t: 0.8, d: 0.3, g: 0.7, w: 'square' }] },
  soft: { label: 'Soft', note: 'Gentle and slow', notes: [{ f: 440, t: 0, d: 0.6, g: 0.9 }, { f: 554, t: 0.35, d: 0.8, g: 0.9 }] }
};
const DEFAULTS = { new: 'chime', reminder: 'dingdong', hot: 'urgent' };
const RATE = 22050;

function wave(w, ph) {
  if (w === 'square') return Math.sin(ph) >= 0 ? 0.6 : -0.6;
  if (w === 'triangle') return (2 / Math.PI) * Math.asin(Math.sin(ph));
  return Math.sin(ph);
}
// a mono 16-bit WAV file; volume 0-100
function wav(name, volume) {
  const s = SOUNDS[name] || SOUNDS[DEFAULTS.new];
  const vol = Math.max(0, Math.min(100, Number(volume))) / 100;
  const end = Math.max.apply(null, s.notes.map((n) => n.t + n.d)) + 0.05;
  const len = Math.ceil(end * RATE);
  const buf = new Float32Array(len);
  for (const n of s.notes) {
    const a = Math.floor(n.t * RATE);
    const m = Math.floor(n.d * RATE);
    for (let i = 0; i < m && a + i < len; i++) {
      const x = i / RATE;
      const env = Math.min(1, x / 0.012) * Math.exp(-3.4 * (x / n.d));
      buf[a + i] += wave(n.w, 2 * Math.PI * n.f * x) * env * n.g * 0.5;
    }
  }
  const data = Buffer.alloc(len * 2);
  for (let i = 0; i < len; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, buf[i] * vol)) * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
const list = () => Object.keys(SOUNDS).map((id) => ({ id, label: SOUNDS[id].label, note: SOUNDS[id].note, notes: SOUNDS[id].notes }));
module.exports = { SOUNDS, DEFAULTS, wav, list, RATE };
