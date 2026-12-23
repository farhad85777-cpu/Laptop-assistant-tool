'use strict';
// Reads what a customer wrote, finds the matching ready-made answer, and spots "hot" customers.
// The words and the answers are the same ones as the Reply helper in the Chrome extension (see replies.json).
const DEFAULTS = require('./replies.json');

// What the customer asks -> which answer (same rules as the extension's Reply helper)
const RULES = [
  ['order', /\b(i('ll| will) take|i want (it|one|to buy)|i('d| would) like (it|one|to (buy|order))|(can|how do|how can) i (buy|order|get one)|go ahead|place (an |the )?order|book (it|one)|my address is|send (it|one) to)\b/i],
  ['lastprice', /\b(last|best|lowest|final|cheapest)\s*price\b|\b(discount|cheaper|negotiable|any offer|nego)\b|\bcan you do\b|\bwould you (take|accept)\b|\bwill you take\b|\b(o\.?n\.?o)\b|£\s?\d{2,4}\s*(\?|cash|ok|deal)/i],
  ['price', /\b(how much|price|cost|costs|pricing|how much is it|hm\b)|£/i],
  ['available', /\b(available|still (for sale|have|got|selling)|in stock|is (this|it) still|still there)\b/i],
  ['sizes', /\b(other sizes?|bigger|smaller|what sizes?|which sizes?|any other|range|more powerful)\b/i],
  ['load', /\b(will it run|can it run|run (my|a|the|an)|power (my|a|the)|handle|amps?|\d+\s?a\b|16a|32a|welder|compressor|house|boiler|fridge|freezer|tools?|machine|load|kettle|heater|pump)\b/i],
  ['noise', /\b(noise|noisy|loud|quiet|silent|db|decibels?)\b/i],
  ['specs', /\b(specs?|specification|details|more info|information|phase|voltage|kw|watts?|wattage|tank|weight|rpm|outlets?|sockets?|engine|brand|model|perkins|dimensions?|size of)\b/i],
  ['original', /\b(original|genuine|fake|real one|copy|legit|authentic)\b/i],
  ['warranty', /\b(warrant(y|ee)|guarantee)\b/i],
  ['location', /\b(where are you|location|located|collect|collection|pick ?up|come and see|view(ing)?|based|your address)\b/i],
  ['delivery', /\b(deliver(y|ed)?|shipping|courier|post it|when can|today|tomorrow|postcode|how (long|soon))\b/i],
  ['payment', /\b(pay|payment|cash|card|transfer|bank|finance|paypal|klarna)\b/i],
  ['fuel', /\b(fuel|consum(e|ption)|run ?time|how many hours|hours|economy|litres?|liters?|mpg)\b/i],
  ['start', /\b(ats|auto ?start|automatic|key start|electric start|pull start|recoil|start)\b/i],
  ['oil', /\boil\b/i],
  ['used', /\b(used|second ?hand|part ?ex|swap|trade in)\b/i],
  ['number', /\b(number|phone|call (you|me)|whats ?app|contact|mobile|ring)\b/i],
  ['washer', /\b(pressure washer|jet ?wash|power washer|washer)\b/i],
  ['hello', /^\s*(hi|hello|hey|hiya|good (morning|afternoon|evening)|hii+)\b/i]
];
const SCAM = /\b(advance( payment)?|pay (first|in advance|upfront)|payment first|send (the )?money|deposit|o\.?t\.?p|(verification|security|confirmation|6[- ]digit) code|send (me )?(the )?code|western union|money ?gram|gift ?card|courier charges?|paypal (friends|goods)|click (this|the) link|bit\.ly|tinyurl)\b/i;
// only these are answered by the program itself; everything else is left to the staff
const AUTO_OK = ['available', 'price', 'specs', 'original', 'warranty', 'location', 'delivery', 'payment', 'number', 'order', 'hello'];
const LABEL = { available: 'Available', price: 'Price', specs: 'Specs', original: 'Original', warranty: 'Warranty', location: 'Location', delivery: 'Delivery', payment: 'Payment', number: 'Our number', order: 'How to order', hello: 'Hello' };

const sizeOf = (t) => {
  const m = /(\d{1,2}(?:\.\d)?)\s*-?\s*k\s*v\s*a/i.exec(String(t || ''));
  return m ? Number(m[1]) : 0;
};

function classify(text) {
  const t = String(text || '');
  const found = [];
  const asked = [];
  t.replace(/(\d{1,2}(?:\.\d)?)\s*-?\s*k\s*v\s*a/gi, (m0, n) => asked.push(Number(n)));
  if (asked.length) found.push('sizes'); // a size is mentioned: the staff answer that themselves (not in AUTO_OK)
  for (const r of RULES) if (r[1].test(t) && found.indexOf(r[0]) === -1) found.push(r[0]);
  if (found.length > 1 && found.indexOf('hello') > -1) found.splice(found.indexOf('hello'), 1);
  if (found.indexOf('lastprice') > -1 && found.indexOf('price') > -1) found.splice(found.indexOf('price'), 1);
  return found;
}

// A customer who is about to buy: a phone number, an address / UK postcode, or buying / paying words.
// 'details' = the customer has already given contact or address details; 'intent' = only buying words.
function hotKind(text) {
  const t = String(text || '');
  const digits = t.replace(/£\s?[\d,.]+/g, ' ');
  if (/(?:\+?\d[\s().-]?){9,13}\d/.test(digits) && !/^\s*\d{1,3}(?:,\d{3})*\s*$/.test(digits)) return 'details';
  if (/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(t) && /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/.exec(t)[0].replace(/\s/g, '').length >= 5) return 'details';
  if (/\b(my address|address is|deliver(y)? (it )?to\s+\d|\d+[a-z]?\s+[a-z' -]{2,25}\s+(street|st|road|rd|lane|ln|avenue|ave|close|drive|dr|way|court|gardens|crescent|terrace|place)\b)/i.test(t)) return 'details';
  if (/\b(i('ll| will) take (it|one)|i want (it|one|to buy)|i('d| would) like to (buy|order)|(can|how do|how can) i (buy|order|pay)|go ahead|place (an |the )?order|book (it|one)|ready to (buy|pay|order)|confirm(ed)? (the )?(order|it)|bank (details|transfer)|(deliver|collect)\w* (it )?(today|tomorrow|now|tonight)|buy (it|now))\b/i.test(t)) return 'intent';
  return '';
}

const first = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';

// Decide what to send. cfg: { texts, phone, p85, p26, name }. Returns { text, kinds } or { skip: reason }.
function build(info, cfg) {
  const texts = Object.assign({}, DEFAULTS.texts, (cfg && cfg.texts) || {});
  const text = String(info.text || '');
  if (!text.trim()) return { skip: 'empty' };
  if (text.length > 400) return { skip: 'long' };
  if (SCAM.test(text)) return { skip: 'scam' };
  const kinds = classify(text);
  if (!kinds.length) return { skip: 'unknown' };
  if (kinds.some((k) => AUTO_OK.indexOf(k) === -1)) return { skip: 'staff' }; // something the program should not answer
  const kva = sizeOf(info.title) || sizeOf(info.item);
  const phone = (cfg && cfg.phone) || DEFAULTS.phone;
  const p85 = Number(cfg && cfg.p85) || DEFAULTS.fallbackPrices.p85;
  const p26 = Number(cfg && cfg.p26) || DEFAULTS.fallbackPrices.p26;
  let price = Number(info.price) || 0; // always the price of THIS ad
  if (!price && kva) price = Math.abs(kva - 8.5) < 0.01 ? p85 : kva >= 25 ? p26 : 0;
  const sizes = DEFAULTS.sizes;
  const row = kva ? sizes.find((s) => Math.abs(s.kva - kva) < 0.01) : null;
  const keyFor = (k) => {
    if (!kva) return null;
    if (k === 'price') return kva >= 25 ? 'price_26' : Math.abs(kva - 8.5) < 0.01 ? 'price_85' : row ? 'price_petrol' : null;
    if (k === 'specs') return kva >= 25 ? 'specs_26' : Math.abs(kva - 8.5) < 0.01 ? 'specs_85' : row ? 'specs_petrol' : null;
    return k;
  };
  const parts = [];
  const used = [];
  let needNumber = false;
  for (const k of kinds.slice(0, 2)) {
    let key = k === 'price' || k === 'specs' ? keyFor(k) : k;
    if (key && /^price/.test(key) && !price) key = null; // no price of the ad and no size: never guess
    if (!key) { needNumber = true; continue; }
    parts.push(texts[key] || '');
    used.push(k);
  }
  if (needNumber && used.indexOf('number') === -1) { parts.push(texts.number || DEFAULTS.texts.number); used.push('number'); }
  if (!parts.length || !parts.every(Boolean)) return { skip: 'notext' };
  const fill = (s) => s
    .replace(/\{price\}/g, String(price))
    .replace(/\{price20\}/g, String(Math.max(0, price - 20)))
    .replace(/\{name\}/g, first(info.name))
    .replace(/\{size\}/g, row ? row.size : kva ? kva + 'kVA' : 'generator')
    .replace(/\{kw\}/g, row && row.kw ? row.kw : 'its rated power')
    .replace(/\{item\}/g, info.title || 'generator')
    .replace(/\{phone\}/g, phone);
  let out = parts.map(fill).join('\n\n');
  if (cfg && cfg.name !== false) out += ' @' + first(info.name);
  return { text: out, kinds: used, priceUsed: price, kva };
}

module.exports = { classify, hotKind, build, AUTO_OK, LABEL, DEFAULTS, SCAM, sizeOf };
