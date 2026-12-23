// Reply helper: shows Hamid's ready answers next to a Facebook chat. The employee clicks one, checks it and
// presses Enter. Nothing is ever sent by the extension itself.
(function () {
  if (window.top !== window) return;

  // Built-in copy of the answers, used only until the dashboard has been reached once.
  const FALLBACK = {
    texts: {
      available: "Yes, it's available. The generator is brand new and comes with a 1-year warranty.",
      price_26: "The brand-new 26kVA diesel silent generator is £{price}, including doorstep delivery. You can also inspect the generator before making payment, and we provide warranty, invoice and after-sales support.",
      price_85: "The brand-new 8.5kVA silent petrol automatic start generator is available for £{price}. It comes with doorstep delivery, doorstep inspection and cash on delivery, so you can inspect the generator before making payment. We also provide a 1-year warranty and after-sales support.",
      price_petrol: "The brand-new {size} petrol generator is available for £{price}. It comes with doorstep delivery, doorstep inspection and cash on delivery, so you can inspect the generator before making payment. We also provide a 1-year warranty and after-sales support.",
      lastprice: "The advertised price is £{price}, but for you we can do £{price20}. That includes doorstep delivery, inspection before payment and a 1-year warranty. Shall we arrange it?",
      sizeask: "Yes, we have the {asksize} {askfuel} generator for £{askprice}. Brand new with a 1-year warranty, doorstep delivery and cash on delivery after inspection.",
      sizes: "Yes, we have that too! Our brand-new range: 2.5kVA petrol £260, 5kVA petrol £300, 8.5kVA silent petrol £330 and 26kVA silent diesel £1200. All come with a 1-year warranty, doorstep delivery and cash on delivery after inspection. Which one would you like?",
      specs_26: "Brand: Perkins\n• Type: Silent Canopy / Soundproof Diesel Generator\n• Power Output: 26kVA (Approx. 20.8kW continuous)\n• Fuel: Diesel\n• Voltage: 240V / 380V\n• Phase: Three Phase\n• Frequency: 50/60Hz\n• Speed: 1500 RPM\n• Start: Electric Start\n• Cooling System: Intercooler with 4 Cooling Fans\n• Weight: 180kg",
      specs_85: "Key Specifications\n• Max Power: 8500W (8.5 kVA)\n• Fuel Type: Petrol / Gasoline\n• Engine: 4-stroke, single-cylinder, air-cooled (OHV)\n• Fuel Tank Capacity: 15 Liters\n• Runtime: Up to 12-13 hours on a full tank\n• Outlets: 3x 230V AC sockets, 1x 380V three-phase socket, 1x 12V DC outlet\n• Starting System: Recoil pull start and key start options\n• Weight: Approx. 38 kg (net)",
      specs_petrol: "Brand-new {size} petrol generator: powerful 4-stroke engine, electric / push start, copper winding alternator, stable voltage, wheels and handle. Runs about 12-14 hours on a full tank depending on the load. 1-year warranty and after-sales support.",
      load_petrol: "Yes, it will run it. It's a heavy-duty generator. The {size} gives up to about {kw} of continuous power, so it handles household appliances, power tools and most 16A equipment within that range. If you tell me the wattage of your machine, I'll confirm for you.",
      load_diesel: "Yes, it will run it. This is a heavy-duty Perkins diesel generator with about 20.8kW continuous power, three-phase and single-phase. It easily runs workshops, sites, farms and heavy 16A or three-phase machinery, and it's built for continuous operation.",
      noise_petrol: "The generator produces about 57-69 dB depending on the load, which is quiet enough for home and garden use.",
      noise_diesel: "This is a silent canopy generator, fully soundproofed. It produces about 64-77 dB depending on the load, which is very low for a 26kVA diesel. It's ideal for sites, farms and businesses where noise matters.",
      original: "Yes, it's a 100% original, brand-new generator in its sealed box. It comes with an invoice and a 1-year warranty, and you can inspect it at your door before you pay.",
      warranty: "The generator comes with a 1-year warranty covering manufacturing defects and faults with major components, including the engine, alternator and electrical system, subject to the warranty terms. It also includes after-sales support, so if you experience any issues, we're here to help.",
      location: "We are based in Leeds. If you can come for pickup, that would be the best option. Otherwise, we can deliver it to your doorstep with cash on doorstep delivery. Would you prefer delivery or collection?",
      delivery: "We can deliver it to you today or tomorrow, it totally depends on your postcode. What's your postcode?",
      payment: "Cash on doorstep delivery. You inspect the generator first, then pay.",
      fuel: "On a full tank it runs about 12-14 hours, depending on your load.",
      ats_26: "Yes, the 26kVA comes with ATS, so it starts automatically when the mains power goes off. It has both auto start and key start.",
      start_petrol: "It has both auto start and key start.",
      oil: "The generator comes without oil. Please add engine oil before the first start.",
      used: "Sorry, we only sell brand-new generators, all with a 1-year warranty and invoice.",
      number: "You can call or WhatsApp us on +44 7828 779676.",
      washer: "Yes, it's available. Please call or WhatsApp us on +44 7828 779676 for models and prices.",
      order: "If you'd like to go ahead, just send us your delivery address and contact number. One of our representatives will get in touch with you to confirm the details and arrange delivery at a time that suits you best. Thank you!",
      orderdone: "Thank you for placing your order! Shortly our manager will contact you, so please make sure to answer his call. Thank you!",
      followup: "Hi {name}, are you still interested in the generator? We can deliver it to your door today or tomorrow.",
      hello: "Hi {name}! Thanks for your message. Yes, the generator is available. Would you like the price, specs or delivery details?"
    },
    sizes: [
      { size: "2.5kVA", kva: 2.5, fuel: "petrol", price: 260, kw: "2kW" },
      { size: "5kVA", kva: 5, fuel: "petrol", price: 300, kw: "4kW" },
      { size: "8.5kVA", kva: 8.5, fuel: "petrol", price: 330, kw: "6.8kW" },
      { size: "26kVA", kva: 26, fuel: "diesel", price: 1200, kw: "20.8kW" }
    ],
    followMin: 5,
    orderPhone: "923126293929"
  };

  // What the customer asks -> which answer. First match wins the top place.
  const RULES = [
    ["order", /\b(i('ll| will) take|i want (it|one|to buy)|i('d| would) like (it|one|to (buy|order))|(can|how do|how can) i (buy|order|get one)|go ahead|place (an |the )?order|book (it|one)|my address is|send (it|one) to)\b/i],
    ["lastprice", /\b(last|best|lowest|final|cheapest)\s*price\b|\b(discount|cheaper|negotiable|any offer|nego)\b|\bcan you do\b|\bwould you (take|accept)\b|\bwill you take\b|\b(o\.?n\.?o)\b|£\s?\d{2,4}\s*(\?|cash|ok|deal)/i],
    ["price", /\b(how much|price|cost|costs|pricing|how much is it|hm\b)|£/i],
    ["available", /\b(available|still (for sale|have|got|selling)|in stock|is (this|it) still|still there)\b/i],
    ["sizes", /\b(other sizes?|bigger|smaller|what sizes?|which sizes?|any other|range|more powerful)\b/i],
    ["load", /\b(will it run|can it run|run (my|a|the|an)|power (my|a|the)|handle|amps?|\d+\s?a\b|16a|32a|welder|compressor|house|boiler|fridge|freezer|tools?|machine|load|kettle|heater|pump)\b/i],
    ["noise", /\b(noise|noisy|loud|quiet|silent|db|decibels?)\b/i],
    ["specs", /\b(specs?|specification|details|more info|information|phase|voltage|kw|watts?|wattage|tank|weight|rpm|outlets?|sockets?|engine|brand|model|perkins|dimensions?|size of)\b/i],
    ["original", /\b(original|genuine|fake|real one|copy|legit|authentic)\b/i],
    ["warranty", /\b(warrant(y|ee)|guarantee)\b/i],
    ["location", /\b(where are you|location|located|collect|collection|pick ?up|come and see|view(ing)?|based|your address)\b/i],
    ["delivery", /\b(deliver(y|ed)?|shipping|courier|post it|when can|today|tomorrow|postcode|how (long|soon))\b/i],
    ["payment", /\b(pay|payment|cash|card|transfer|bank|finance|paypal|klarna)\b/i],
    ["fuel", /\b(fuel|consum(e|ption)|run ?time|how many hours|hours|economy|litres?|liters?|mpg)\b/i],
    ["start", /\b(ats|auto ?start|automatic|key start|electric start|pull start|recoil|start)\b/i],
    ["oil", /\boil\b/i],
    ["used", /\b(used|second ?hand|part ?ex|swap|trade in)\b/i],
    ["number", /\b(number|phone|call (you|me)|whats ?app|contact|mobile|ring)\b/i],
    ["washer", /\b(pressure washer|jet ?wash|power washer|washer)\b/i],
    ["hello", /^\s*(hi|hello|hey|hiya|good (morning|afternoon|evening)|hii+)\b/i]
  ];
  const LABEL = {
    order: "How to order", lastprice: "Last price (−£20)", price: "Price", available: "Available", sizes: "All sizes", sizeask: "Asked size",
    load: "Will it run?", noise: "Noise", specs: "Specs", original: "Original", warranty: "Warranty", location: "Location", delivery: "Delivery",
    payment: "Payment", fuel: "Fuel", start: "Start / ATS", oil: "Oil", used: "Second hand", number: "Our number", washer: "Pressure washer",
    hello: "Hi / other", followup: "Follow-up", orderdone: "Order thank you"
  };
  const ALL = ["available", "price", "lastprice", "specs", "delivery", "location", "warranty", "load", "noise", "fuel", "start", "payment", "original", "sizes", "oil", "used", "number", "washer", "order", "followup", "hello"];
  const SCAM = /\b(advance( payment)?|pay (first|in advance|upfront)|payment first|send (the )?money|deposit|o\.?t\.?p|(verification|security|confirmation|6[- ]digit) code|send (me )?(the )?code|western union|money ?gram|gift ?card|courier charges?|paypal (friends|goods)|click (this|the) link|bit\.ly|tinyurl)\b/i;

  let data = FALLBACK;
  let host = null, root = null, ui = {};
  let cur = null; // the chat being helped: { box, composer, name, first, item, price, size, fuel, kva, url, lastIn }
  let lastKey = "";
  // 6.6.21: the helper is NOT open when a customer's chat is opened: only the small "Reply helper" button shows, at the side. It opens when it is
  // clicked (and stays open for that customer). The tick "Open the Reply helper by itself" on the status page brings the old behaviour back.
  let collapsed = true;
  let autoOpen = false;
  let openNext = false; // a follow-up reminder asked for the panel
  let want = {};

  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const ask = (msg) => new Promise((res) => {
    try {
      chrome.runtime.sendMessage(msg, (r) => res(chrome.runtime.lastError ? null : r));
    } catch (e) {
      res(null);
    }
  });
  async function load(force) {
    const r = await ask({ type: "rh", force: !!force });
    if (r && r.texts) data = { texts: Object.assign({}, FALLBACK.texts, r.texts), sizes: r.sizes && r.sizes.length ? r.sizes : FALLBACK.sizes, followMin: r.followMin || 5, orderPhone: r.orderPhone || FALLBACK.orderPhone, offline: !!r.offline };
  }

  // ---------- reading the chat ----------
  function isComposer(el) {
    if (!el || !el.getAttribute || el.getAttribute("contenteditable") !== "true") return false;
    const lab = (el.getAttribute("aria-label") || "") + " " + (el.getAttribute("aria-placeholder") || "") + " " + (el.getAttribute("data-placeholder") || "");
    if (/comment|reply to|write a public|search|status|on your mind/i.test(lab)) return false;
    return /message|aa\b|^\s*$/i.test(lab) || el.getAttribute("role") === "textbox";
  }
  // The conversation that a message box belongs to: the nearest "Messages in conversation with ..." list.
  function chatOf(composer) {
    let el = composer;
    for (let i = 0; i < 25 && el; i++) {
      el = el.parentElement;
      if (!el) break;
      const list = el.querySelector('[aria-label^="Messages in conversation"]');
      if (list) return { box: el, list: list };
    }
    return null;
  }
  function parseRow(t) {
    t = clean(t).replace(/^enter\s*,?\s*/i, "");
    let m = /^(?:message\s+)?sent\s+[\s\S]{0,40}?\s+by\s+([^:]{1,60}):\s*([\s\S]*)$/i.exec(t);
    if (m) return { you: /^you$/i.test(clean(m[1])), text: clean(m[2]) };
    m = /^you(?:\s+sent)?\s*:\s*([\s\S]*)$/i.exec(t);
    if (m) return { you: true, text: clean(m[1]) };
    return null;
  }
  // Messages in the open conversation, oldest first: { you, text }.
  function messagesOf(list) {
    const out = [];
    const rows = list.querySelectorAll('[role="row"]');
    rows.forEach((row) => {
      const lab = row.getAttribute("aria-label") || "";
      let pm = lab ? parseRow(lab) : null;
      const texts = Array.from(row.querySelectorAll('[dir="auto"]')).map((x) => clean(x.innerText)).filter(Boolean);
      const text = texts.length ? texts[texts.length - 1] : "";
      if (!pm) {
        const you = row.getAttribute("data-mm-you") === "1" || /^(you sent|you:)/i.test(clean(row.innerText)) || !!row.querySelector('[data-scope="messages_table"][aria-label^="You"]');
        pm = { you: you, text: text };
      }
      if (pm.text) out.push(pm);
    });
    if (!out.length) {
      Array.from(list.querySelectorAll('[dir="auto"]')).forEach((x) => {
        const t = clean(x.innerText);
        if (t) out.push({ you: false, text: t });
      });
    }
    return out;
  }
  function itemOf(box) {
    const a = box.querySelector('a[href*="/marketplace/item/"]');
    if (!a) return { title: "", price: 0 };
    const all = clean(a.innerText || a.getAttribute("aria-label") || "");
    const pm = /£\s?([\d,]+(?:\.\d{1,2})?)/.exec(all) || /£\s?([\d,]+(?:\.\d{1,2})?)/.exec(clean((a.parentElement || a).innerText));
    let title = "";
    clean(a.innerText).split(/\s*[·\n]\s*/).forEach((part) => {
      if (!title && part.length >= 3 && !/^£/.test(part) && !/^\d+$/.test(part)) title = part;
    });
    if (!title) title = clean((a.getAttribute("aria-label") || "").split(" · ")[0]);
    return { title: title.slice(0, 120), price: pm ? Math.round(Number(pm[1].replace(/,/g, ""))) : 0 };
  }
  function threadUrl() {
    return /\/(messages\/t|marketplace\/t|t)\//.test(location.pathname) ? location.href.split("#")[0] : "";
  }
  const sizeOf = (t) => {
    const m = /(\d{1,2}(?:\.\d)?)\s*-?\s*k\s*v\s*a/i.exec(String(t || ""));
    return m ? Number(m[1]) : 0;
  };
  function readChat(composer) {
    const c = chatOf(composer);
    if (!c) return null;
    const label = c.list.getAttribute("aria-label") || "";
    let name = clean(label.replace(/^Messages in conversation\s*(with|titled)?\s*/i, ""));
    const it = itemOf(c.box);
    if (!name) name = "";
    // "John Smith · Generator 8.5kVA" style titles
    if (name.indexOf(" · ") > 0) name = name.split(" · ")[0];
    const msgs = messagesOf(c.list);
    const incoming = msgs.filter((m) => !m.you);
    const kva = sizeOf(it.title);
    const fuel = /diesel/i.test(it.title) || kva >= 15 ? "diesel" : kva ? "petrol" : "";
    return { box: c.box, list: c.list, composer: composer, name: name, first: name.split(" ")[0] || "", item: it.title, price: it.price, kva: kva, fuel: fuel, url: threadUrl(), msgs: msgs, lastIn: incoming.length ? incoming[incoming.length - 1].text : "", lastWasYou: msgs.length ? msgs[msgs.length - 1].you : false, recentIn: incoming.slice(-3).map((m) => m.text).join(" \n ") };
  }

  // ---------- choosing the answer ----------
  function sizeRow(kva) {
    return data.sizes.find((s) => Math.abs(Number(s.kva) - kva) < 0.01) || null;
  }
  function keyFor(cat) {
    const k = cur ? cur.kva : 0;
    const diesel = cur && cur.fuel === "diesel";
    if (cat === "price") return k >= 25 || (diesel && !k) ? "price_26" : Math.abs(k - 8.5) < 0.01 ? "price_85" : "price_petrol";
    if (cat === "specs") return k >= 25 || (diesel && !k) ? "specs_26" : Math.abs(k - 8.5) < 0.01 ? "specs_85" : "specs_petrol";
    if (cat === "load") return diesel ? "load_diesel" : "load_petrol";
    if (cat === "noise") return diesel ? "noise_diesel" : "noise_petrol";
    if (cat === "start") return diesel ? "ats_26" : "start_petrol";
    return cat;
  }
  function suggest(text) {
    const found = [];
    const t = String(text || "");
    // a size other than the ad's: answer for that size
    const asked = [];
    t.replace(/(\d{1,2}(?:\.\d)?)\s*-?\s*k\s*v\s*a/gi, (m0, n) => asked.push(Number(n)));
    if (asked.length && cur && asked.some((n) => Math.abs(n - cur.kva) > 0.01)) found.push(asked.every((n) => sizeRow(n)) ? "sizeask" : "sizes");
    RULES.forEach((r) => {
      if (r[1].test(t) && found.indexOf(r[0]) === -1) found.push(r[0]);
    });
    if (found.length > 1 && found.indexOf("hello") > -1) found.splice(found.indexOf("hello"), 1);
    if (found.indexOf("lastprice") > -1 && found.indexOf("price") > -1) found.splice(found.indexOf("price"), 1);
    if (!found.length) return ["available", "price", "hello"];
    return found.slice(0, 3);
  }
  function fill(cat, opts) {
    const key = keyFor(cat);
    let t = data.texts[key] || FALLBACK.texts[key] || "";
    const price = Number(ui.price && ui.price.value) || 0;
    const row = cur && cur.kva ? sizeRow(cur.kva) : null;
    const asked = [];
    String(cur ? cur.recentIn : "").replace(/(\d{1,2}(?:\.\d)?)\s*-?\s*k\s*v\s*a/gi, (m0, n) => asked.push(Number(n)));
    const ask1 = asked.map(sizeRow).filter((x) => x && (!cur || Math.abs(x.kva - cur.kva) > 0.01))[0];
    const needPrice = /\{price(20)?\}/.test(t);
    if (needPrice && !price) return { error: "Price not found on this chat. Type the ad's price in the £ box first." };
    const firstName = (ui.name && ui.name.value.trim().split(" ")[0]) || (cur && cur.first) || "";
    t = t
      .replace(/\{price20\}/g, String(Math.max(0, price - 20)))
      .replace(/\{price\}/g, String(price))
      .replace(/\{name\}/g, firstName || "there")
      .replace(/\{item\}/g, (cur && cur.item) || "generator")
      .replace(/\{size\}/g, row ? row.size : cur && cur.kva ? cur.kva + "kVA" : "generator")
      .replace(/\{kw\}/g, row && row.kw ? row.kw : "its rated power")
      .replace(/\{asksize\}/g, ask1 ? ask1.size : "")
      .replace(/\{askprice\}/g, ask1 ? String(ask1.price) : "")
      .replace(/\{askfuel\}/g, ask1 ? ask1.fuel : "");
    return { text: t, mention: firstName && !(opts && opts.noMention) ? firstName : "" };
  }

  // ---------- writing into Facebook's message box (never sends) ----------
  function placeCaretEnd(el) {
    el.focus();
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    sel.removeAllRanges();
    sel.addRange(r);
  }
  function selectAllIn(el) {
    el.focus();
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(r);
  }
  function typeText(el, text) {
    const lines = String(text).split("\n");
    lines.forEach((line, i) => {
      if (i > 0) {
        // a new line inside the message (not Enter, which would send)
        if (!document.execCommand("insertLineBreak")) document.execCommand("insertParagraph");
      }
      if (line) document.execCommand("insertText", false, line);
    });
  }
  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }
  // "@John" then pick John from Facebook's list, like Shift+2 by hand.
  async function mention(el, first) {
    document.execCommand("insertText", false, " @" + first);
    for (let i = 0; i < 12; i++) {
      await sleep(150);
      const opts = Array.from(document.querySelectorAll('[role="option"], [role="listbox"] li, [data-mm-mention]')).filter((o) => o.offsetParent !== null && clean(o.innerText).toLowerCase().indexOf(first.toLowerCase()) > -1);
      if (opts.length) {
        const o = opts[0];
        ["mousedown", "mouseup", "click"].forEach((type) => o.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })));
        return true;
      }
    }
    return false; // "@John" stays typed; the employee can pick the name from Facebook's list
  }
  async function insert(cat, opts) {
    if (!cur || !document.contains(cur.composer)) return note("Click in the chat's message box first.", true);
    const f = fill(cat, opts);
    if (f.error) {
      note(f.error, true);
      if (ui.price) ui.price.classList.add("need");
      return;
    }
    selectAllIn(cur.composer);
    document.execCommand("delete");
    typeText(cur.composer, f.text);
    lastKey = cat;
    let ok = true;
    if (f.mention) ok = await mention(cur.composer, f.mention);
    placeCaretEnd(cur.composer);
    note(ok ? "Ready - check it and press Enter to send." : "Ready - pick " + f.mention + " from Facebook's list if it shows, then press Enter.", false);
  }

  // ---------- 6.4.0: drag a panel to the side; it stays there ----------
  function putAt(node, x, y, cap) {
    const w = node.offsetWidth, h = node.offsetHeight;
    x = Math.round(Math.max(4, Math.min(window.innerWidth - w - 4, x)));
    y = Math.round(Math.max(4, Math.min(window.innerHeight - (cap ? Math.min(h, 200) : h) - 4, y)));
    node.style.left = x + "px";
    node.style.top = y + "px";
    node.style.right = "auto";
    node.style.bottom = "auto";
    if (cap) node.style.maxHeight = Math.max(160, Math.min(cap, window.innerHeight - y - 8)) + "px";
    return { x: x, y: y };
  }
  // handle = what you grab, node = what moves. A buttons-only handle (anyTarget) is for the round buttons themselves.
  function dragify(handle, node, cap, onStart, onEnd, anyTarget) {
    handle.style.touchAction = "none";
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (!anyTarget && e.target !== handle && e.target.closest && e.target.closest("button,input,textarea,select,a")) return;
      e.preventDefault(); // no text selection, the message box keeps the caret
      const r = node.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top, sx = e.clientX, sy = e.clientY;
      let moved = false, last = null;
      try {
        handle.setPointerCapture(e.pointerId);
      } catch (x) {}
      const move = (ev) => {
        if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 5) return;
        if (!moved) {
          moved = true;
          if (onStart) onStart();
        }
        last = putAt(node, ev.clientX - dx, ev.clientY - dy, cap);
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        if (moved) {
          const stop = (ev) => {
            ev.stopPropagation();
            ev.preventDefault();
          };
          handle.addEventListener("click", stop, true); // dropping is not a click
          setTimeout(() => handle.removeEventListener("click", stop, true), 80);
        }
        if (onEnd) onEnd(moved ? last : null);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    });
  }
  let userPos = null; // where the employee dropped the panel: {x, y}
  let dragging = false;
  let repaintLater = false;
  function savePos() {
    try {
      if (userPos) chrome.storage.local.set({ mmPosReply: userPos });
      else chrome.storage.local.remove("mmPosReply");
    } catch (e) {
      /* extension reloaded */
    }
  }
  try {
    chrome.storage.local.get(["mmPosReply", "rhAutoOpen"], (s) => {
      if (s && s.mmPosReply && !userPos) {
        userPos = s.mmPosReply;
        if (cur && !dragging) paint();
      }
      autoOpen = !!(s && s.rhAutoOpen === true);
      if (autoOpen && !cur) collapsed = false;
    });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === "local" && ch && ch.rhAutoOpen) {
        autoOpen = ch.rhAutoOpen.newValue === true;
        if (autoOpen) {
          collapsed = false;
          if (cur && !dragging) paint();
        }
      }
    });
  } catch (e) {
    /* extension reloaded */
  }
  function dragEnd(pos) {
    dragging = false;
    if (pos) {
      userPos = pos;
      savePos();
    }
    if (repaintLater) {
      repaintLater = false;
      paint();
    }
  }
  function resetPos() {
    userPos = null;
    savePos();
    paint();
  }

  // ---------- the panel ----------
  const CSS = `:host{all:initial}
  .p{position:fixed;z-index:2147483000;width:316px;max-height:min(560px,calc(100vh - 24px));overflow:auto;background:#fff;color:#14213D;border:1px solid #E4DDCB;border-radius:14px;box-shadow:0 16px 40px rgba(14,26,51,.25);font:13px/1.4 "Segoe UI",system-ui,Arial,sans-serif}
  .h{display:flex;align-items:center;gap:8px;padding:9px 10px 9px 12px;background:#0E1A33;color:#fff;border-radius:13px 13px 0 0;position:sticky;top:0;z-index:2}
  .h b{flex:1;font-size:13px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.h small{color:#D9B45B;font-weight:600;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase}
  .h button{border:0;background:rgba(255,255,255,.12);color:#fff;border-radius:7px;width:24px;height:24px;cursor:pointer;font:inherit}
  .b{padding:10px 12px}
  .row{display:flex;gap:6px;align-items:center;margin-bottom:8px}
  .row input{flex:1;min-width:0;height:28px;border:1px solid #E4DDCB;border-radius:8px;padding:0 8px;font:inherit;color:#14213D;background:#FAF8F3}
  .row input.pr{flex:0 0 76px}.row input.need{border-color:#C9302C;background:#FAE5E3}
  .it{font-size:12px;color:#767C8B;margin:-2px 0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .q{font-size:12px;background:#F4F1E9;border-radius:9px;padding:7px 9px;margin-bottom:8px;color:#3D4860;max-height:58px;overflow:hidden}
  .scam{background:#FAE5E3;color:#97201C;border-radius:9px;padding:7px 9px;margin-bottom:8px;font-weight:600;font-size:12px}
  .sec{font-size:10.5px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#767C8B;margin:10px 0 6px}
  .sug{display:flex;flex-direction:column;gap:6px}
  .sug button{display:block;text-align:left;border:1px solid #E5CF95;background:#FBF4E2;border-radius:10px;padding:7px 9px;cursor:pointer;font:inherit;color:#14213D}
  .sug button b{display:block;font-size:12.5px}.sug button span{display:block;color:#5c6273;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sug button:hover,.chips button:hover{border-color:#B8892B}
  .chips{display:flex;flex-wrap:wrap;gap:5px}
  .chips button{border:1px solid #E4DDCB;background:#fff;border-radius:14px;padding:4px 9px;cursor:pointer;font:inherit;font-size:12px;color:#14213D}
  .fu{display:block;width:100%;margin-bottom:8px;border:0;border-radius:10px;padding:9px;background:linear-gradient(180deg,#E8C979,#C9A24A);color:#1B1406;font:inherit;font-weight:700;cursor:pointer}
  .st{display:flex;gap:5px}.st button{flex:1;border:1px solid #E4DDCB;background:#fff;border-radius:8px;padding:5px 4px;cursor:pointer;font:inherit;font-size:11.5px;color:#14213D}
  .st button.on{background:#0E1A33;color:#fff;border-color:#0E1A33}
  .go{display:block;width:100%;margin-top:8px;border:0;border-radius:10px;padding:9px;background:#1F3A73;color:#fff;font:inherit;font-weight:650;cursor:pointer}
  .form{display:none;margin-top:8px;border-top:1px solid #EEE9DC;padding-top:8px}.form.open{display:block}
  .form label{display:block;font-size:11.5px;font-weight:600;color:#3D4860;margin:6px 0 3px}
  .form input,.form textarea{width:100%;box-sizing:border-box;border:1px solid #E4DDCB;border-radius:8px;padding:6px 8px;font:inherit;color:#14213D;background:#FAF8F3}
  .form textarea{height:52px;resize:vertical}
  .two{display:flex;gap:6px}.two>div{flex:1}
  .wa{display:inline-block;margin-top:6px;color:#0B6643;font-weight:700;text-decoration:none}
  .msg{margin-top:8px;font-size:12px;border-radius:8px;padding:6px 8px;background:#E2F3EA;color:#0B6643}.msg.bad{background:#FAE5E3;color:#97201C}.msg:empty{display:none}
  .ft{font-size:11px;color:#767C8B;margin-top:8px}
  .pill{position:fixed;z-index:2147483000;border:0;border-radius:18px;padding:7px 12px;background:#0E1A33;color:#fff;font:600 12.5px "Segoe UI",system-ui,Arial,sans-serif;box-shadow:0 8px 22px rgba(14,26,51,.3);cursor:pointer}
  .pill i{display:inline-block;width:8px;height:8px;border-radius:50%;background:#D9B45B;margin-right:6px}
  /* 6.3.0: green look */
  .p{border-color:#eaecf0;box-shadow:0 16px 40px rgba(16,24,40,.22);color:#101828}
  .h{background:#fff;color:#101828;border-bottom:1px solid #eaecf0}
  .h small{color:#16a34a}
  .h button{background:#f2f4f7;color:#475467}
  .row input,.form input,.form textarea{border-color:#d0d5dd;background:#fff;color:#101828}
  .q{background:#f9fafb;color:#344054}
  .sug button{border-color:#abefc6;background:#ecfdf3;color:#101828}
  .sug button:hover,.chips button:hover{border-color:#16a34a}
  .chips button,.st button{border-color:#d0d5dd;color:#101828}
  .fu{background:#16a34a;color:#fff}
  .st button.on{background:#16a34a;border-color:#16a34a;color:#fff}
  .go{background:#16a34a}
  .form{border-top-color:#eaecf0}
  .wa{color:#067647}.msg{background:#ecfdf3;color:#067647}
  .pill{background:#16a34a;box-shadow:0 8px 22px rgba(22,163,74,.35)}.pill i{background:#fff}
  :host{--bk-ink:#222A49; --bk-mut:#545C79; --bk-rock-ink:#363E5C; --bk-price:#142768; --bk-focus:#222A49; --bk-key-1:#2F66E3; --bk-key-2:#1b48c2; --bk-key-edge:#112F86; --bk-plate-1:#F5F9FD; --bk-plate-2:#DDE5F0; --bk-plate-low:#C2CCDB; --bk-bezel:#CFD8E6; --bk-thick:#A4B2C8; --bk-card:#fff; --bk-card-edge:#B9C4D6; --bk-hl:#fff; --bk-track:#CED6E3; --bk-white-1:#fff; --bk-white-2:#E0E8F3; --bk-white-edge:#A6B3C8; --bk-slot-1:#D1DBF1; --bk-slot-2:#DEE5F6; --bk-slot-in:rgba(21,36,88,.38); --bk-lcd-1:#080E26; --bk-lcd-2:#121b47; --bk-lcd-text:#E8EDFF; --bk-lcd-label:#AFBDEE; --bk-lcd-side:#CAD4F5; --bk-ring-1:#D6DEEA; --bk-ring-2:#ABB8CC; --bk-ring-3:#96A5BE; --bk-led-off:#192450; --bk-neon:#4ADE80; --bk-pill:#0C132C; --bk-pill-text:#D2DBFB; --bk-pill-ring:transparent; --bk-off-dot:#8B90A2; --bk-field:#fff; --bk-field-in:rgba(34,44,75,.28); --bk-page-1:#DFE7F2; --bk-page-2:#CAD4E3; --bk-chip-bg:#D6DEF4; --bk-chip-ink:#142768; --bk-chip-edge:#8DA3E6; --bk-next-bg:#FDE68A; --bk-next-ink:#78350F; --bk-next-edge:#D9B545; --bk-ready-bg:#FFE1CB; --bk-ready-ink:#7C2D12; --bk-ready-edge:#E5A98A; --bkx-ok:#14663A; --bkx-bad:#9A3412; --bkx-wait:#78350F; --bkx-red-bg:#FEE2E2; --bkx-red-ink:#7F1D1D;}
  @media (prefers-color-scheme:dark){:host{--bk-ink:#E5E9F7; --bk-mut:#ACB8E1; --bk-rock-ink:#BECBF7; --bk-price:#99AFF7; --bk-focus:#E5E9F7; --bk-plate-1:#232C53; --bk-plate-2:#181f40; --bk-plate-low:#333D66; --bk-bezel:#333D66; --bk-thick:#050813; --bk-card:#212A50; --bk-card-edge:#060A17; --bk-hl:rgba(255,255,255,.16); --bk-track:#090D1C; --bk-white-1:#344070; --bk-white-2:#28325C; --bk-white-edge:#060A17; --bk-slot-1:#0D1227; --bk-slot-2:#161F3C; --bk-slot-in:rgba(0,0,0,.55); --bk-lcd-1:#050815; --bk-lcd-2:#0B122C; --bk-ring-1:#2C345B; --bk-ring-2:#0B0F20; --bk-ring-3:#040710; --bk-led-off:#161e40; --bk-pill:#050813; --bk-pill-ring:rgba(181,193,238,.16); --bk-field:#0B0F21; --bk-field-in:rgba(0,0,0,.55); --bk-page-1:#131E51; --bk-page-2:#060915; --bk-chip-bg:#222E5C; --bk-chip-ink:#CAD4F5; --bk-chip-edge:#060A17; --bk-next-bg:#5C4A0E; --bk-next-ink:#FDE68A; --bk-next-edge:#231A03; --bk-ready-bg:#5A2A14; --bk-ready-ink:#FFD3B0; --bk-ready-edge:#200E06; --bkx-ok:#4ADE80; --bkx-bad:#FDBA74; --bkx-wait:#FDE68A; --bkx-red-bg:#4A1C1C; --bkx-red-ink:#FECACA;}}
  /* 6.9.0: Blue Keys look (colours and raised keys only; nothing here changes what anything does). Light and dark follow the system setting. */
  .p{scrollbar-width:thin;scrollbar-color:var(--bk-card-edge) transparent;font-family:Sora,"Segoe UI",system-ui,sans-serif;border:0;border-radius:24px;background:linear-gradient(180deg,var(--bk-plate-1),var(--bk-plate-2));color:var(--bk-ink);box-shadow:inset 0 3px 0 var(--bk-hl),0 0 0 5px var(--bk-bezel),0 11px 0 5px var(--bk-thick),0 28px 46px rgba(21,34,76,.38)}
  .h{background:transparent;color:var(--bk-ink);border-bottom:0;border-radius:24px 24px 0 0}
  .h small{color:var(--bk-price);font-weight:700}
  .h button{background:linear-gradient(180deg,var(--bk-white-1),var(--bk-white-2));color:var(--bk-ink);border-radius:8px;box-shadow:inset 0 2px 0 var(--bk-hl),0 3px 0 var(--bk-white-edge)}
  .h button:active{transform:translateY(2px);box-shadow:0 1px 0 var(--bk-white-edge)}
  .row input,.form input,.form textarea{border:0;border-radius:11px;background:var(--bk-field);color:var(--bk-ink);font-weight:600;box-shadow:inset 0 3px 6px var(--bk-field-in),0 2px 0 var(--bk-hl)}
  .row input.need{background:var(--bk-ready-bg);color:var(--bk-ready-ink)}
  .q{background:var(--bk-card);color:var(--bk-ink);border-radius:12px;font-weight:600;box-shadow:inset 0 2px 0 var(--bk-hl),0 3px 0 var(--bk-card-edge)}
  .scam{background:var(--bk-ready-bg);color:var(--bk-ready-ink);font-weight:700}
  .it,.sec,.ft{color:var(--bk-mut);font-weight:700}
  .sug button{border:0;background:var(--bk-card);color:var(--bk-ink);border-radius:13px;box-shadow:inset 0 2px 0 var(--bk-hl),0 4px 0 var(--bk-card-edge)}
  .sug button:hover,.chips button:hover{filter:brightness(1.04)}
  .sug button span{color:var(--bk-mut);font-weight:600}
  .chips button,.st button{border:0;background:linear-gradient(180deg,var(--bk-white-1),var(--bk-white-2));color:var(--bk-ink);font-weight:700;box-shadow:inset 0 2px 0 var(--bk-hl),0 3px 0 var(--bk-white-edge)}
  .chips button:active,.st button:active{transform:translateY(2px);box-shadow:0 1px 0 var(--bk-white-edge)}
  .fu,.go{border-radius:13px;background:linear-gradient(180deg,var(--bk-key-1),var(--bk-key-2));color:#fff;font-weight:800;box-shadow:inset 0 2px 0 rgba(255,255,255,.45),inset 0 -5px 7px rgba(0,15,60,.25),0 5px 0 var(--bk-key-edge),0 10px 14px rgba(9,24,76,.32)}
  .fu:active,.go:active{transform:translateY(4px);box-shadow:inset 0 2px 0 rgba(255,255,255,.35),0 1px 0 var(--bk-key-edge)}
  .st button.on{background:linear-gradient(180deg,var(--bk-key-1),var(--bk-key-2));color:#fff;box-shadow:inset 0 2px 0 rgba(255,255,255,.45),0 3px 0 var(--bk-key-edge)}
  .form{border-top-color:var(--bk-track)}
  .form label{color:var(--bk-ink)}
  .wa{color:var(--bk-price)}
  .msg{background:var(--bk-chip-bg);color:var(--bk-chip-ink);font-weight:700}.msg.bad{background:var(--bk-ready-bg);color:var(--bk-ready-ink)}
  .pill{background:linear-gradient(180deg,var(--bk-key-1),var(--bk-key-2));width:26px;height:26px;padding:0;border-radius:8px;display:flex;align-items:center;justify-content:center;box-shadow:inset 0 1px 0 rgba(255,255,255,.45),0 3px 0 var(--bk-key-edge),0 5px 6px rgba(9,24,76,.35)}.pill:active{transform:translateY(2px);box-shadow:0 1px 0 var(--bk-key-edge)}.pill svg{display:block}
  .h{cursor:grab;user-select:none;-webkit-user-select:none}.h button{cursor:pointer}.pill{cursor:pointer}
  `;

  function el(tag, attrs, text) {
    const e = document.createElement(tag);
    Object.keys(attrs || {}).forEach((k) => e.setAttribute(k, attrs[k]));
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function keepFocus(btn) {
    btn.addEventListener("mousedown", (e) => e.preventDefault()); // the message box keeps the caret
    return btn;
  }
  function note(t, bad) {
    if (!ui.msg) return;
    ui.msg.textContent = t;
    ui.msg.className = "msg" + (bad ? " bad" : "");
  }
  function mount() {
    if (host) return;
    host = el("div", { id: "mm-reply-helper" });
    root = host.attachShadow({ mode: "open" });
    const st = el("style");
    st.textContent = CSS;
    root.appendChild(st);
    document.documentElement.appendChild(host);
  }
  function position(node) {
    if (!cur) return;
    if (userPos) {
      putAt(node, userPos.x, userPos.y, 560);
      return;
    }
    const r = cur.composer.getBoundingClientRect();
    const w = 316;
    let left = r.left - w - 12;
    if (left < 8) left = Math.min(window.innerWidth - w - 8, r.right + 12);
    if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8);
    node.style.left = Math.round(left) + "px";
    node.style.bottom = Math.max(8, Math.round(window.innerHeight - r.bottom)) + "px";
    if (node.getBoundingClientRect().top < 8) {
      node.style.top = "8px";
      node.style.bottom = "auto";
      node.style.maxHeight = Math.max(160, window.innerHeight - 16) + "px";
    }
  }
  async function statusClick(st) {
    const r = await ask({ type: "rhStatus", customer: ui.name.value.trim() || cur.name, status: st });
    if (r && r.ok) {
      ui.st.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.s === r.status));
      note(r.status ? "Saved on the dashboard." : "Status removed.", false);
    } else note((r && r.error) || "The dashboard could not be reached.", true);
  }
  function parseOrder() {
    const txt = (cur.msgs || []).filter((m) => !m.you).map((m) => m.text).join("\n");
    const pc = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i.exec(txt);
    const ph = /(\+?44\s?7\d{3}|\(?07\d{3}\)?)[\s-]?\d{3}[\s-]?\d{3}/.exec(txt);
    let addr = "";
    (cur.msgs || []).filter((m) => !m.you).forEach((m) => {
      if ((pc && m.text.toUpperCase().indexOf(pc[0].toUpperCase()) > -1) || /\d+\s+[a-z].*\b(road|rd|street|st|avenue|ave|lane|ln|close|drive|dr|way|court|place|crescent|grove|gardens|terrace|hill|park|view|walk)\b/i.test(m.text)) addr = m.text;
    });
    return { postcode: pc ? (pc[1] + " " + pc[2]).toUpperCase() : "", phone: ph ? ph[0].replace(/[\s-]/g, "") : "", address: addr.slice(0, 300) };
  }
  async function saveOrder() {
    const o = {
      customer: ui.oName.value.trim() || ui.name.value.trim() || cur.name,
      phone: ui.oPhone.value.trim(),
      postcode: ui.oPc.value.trim(),
      address: ui.oAddr.value.trim(),
      item: cur.item,
      size: cur.kva ? cur.kva + "kVA" : "",
      price: Number(ui.price.value) || 0,
      chatUrl: cur.url || location.href
    };
    if (!o.customer || (!o.phone && !o.address)) return note("Write the customer's phone number or address first.", true);
    ui.oSave.disabled = true;
    const r = await ask({ type: "rhOrder", order: o });
    ui.oSave.disabled = false;
    if (!r || !r.ok) return note((r && r.error) || "The dashboard could not be reached. Try again.", true);
    ui.st.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.s === "deal"));
    const text = "New order #" + r.order.id + "\nCustomer: " + o.customer + "\nPhone: " + (o.phone || "-") + "\nPostcode: " + (o.postcode || "-") + "\nAddress: " + (o.address || "-") + "\nItem: " + (o.item || o.size || "-") + "\nPrice: £" + (o.price || "-") + "\nBy: " + (r.order.employee || r.order.laptop) + " (" + r.order.profile + ")";
    ui.wa.href = "https://wa.me/" + String(r.orderPhone || data.orderPhone).replace(/\D/g, "") + "?text=" + encodeURIComponent(text);
    ui.wa.style.display = "inline-block";
    await insert("orderdone");
    note("Order #" + r.order.id + " saved on the dashboard. The thank-you message is ready - press Enter.", false);
  }
  function paint() {
    if (dragging) {
      repaintLater = true;
      return;
    }
    mount();
    root.querySelectorAll(".p,.pill").forEach((n) => n.remove());
    if (!cur) return;
    if (collapsed) {
      // 6.9.0: a tiny key (icon only) in the very bottom-left corner of the page: it never sits over the messages or the message box
      const pill = keepFocus(el("button", { class: "pill", "aria-label": "Reply helper" }));
      pill.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>';
      pill.onclick = () => {
        collapsed = false;
        paint();
      };
      root.appendChild(pill);
      pill.title = "Reply helper - click to open";
      pill.style.left = "3px";
      pill.style.top = "auto";
      pill.style.right = "auto";
      pill.style.bottom = "3px";
      return;
    }
    const p = el("div", { class: "p", role: "dialog", "aria-label": "Reply helper" });
    const h = el("div", { class: "h", title: "Drag to move it to the side. Double-click to put it back." });
    h.addEventListener("dblclick", (e) => {
      if (!(e.target.closest && e.target.closest("button"))) resetPos();
    });
    const hb = el("b", {}, "Reply helper");
    h.appendChild(hb);
    h.appendChild(el("small", {}, data.offline ? "offline copy" : "by Hamid"));
    const x = keepFocus(el("button", { title: "Make small", "aria-label": "Make small" }, "–"));
    x.onclick = () => {
      collapsed = true;
      paint();
    };
    h.appendChild(x);
    p.appendChild(h);
    dragify(h, p, 560, () => (dragging = true), dragEnd, false);
    const b = el("div", { class: "b" });
    // customer and price
    const r1 = el("div", { class: "row" });
    ui.name = el("input", { "aria-label": "Customer name", placeholder: "Customer name" });
    ui.name.value = cur.name;
    ui.price = el("input", { class: "pr", "aria-label": "Price in pounds", placeholder: "£ price", inputmode: "numeric" });
    ui.price.value = cur.price ? String(cur.price) : "";
    if (!cur.price) ui.price.classList.add("need");
    ui.price.oninput = () => ui.price.classList.toggle("need", !Number(ui.price.value));
    r1.appendChild(ui.name);
    r1.appendChild(ui.price);
    b.appendChild(r1);
    b.appendChild(el("div", { class: "it", title: cur.item }, (cur.item ? cur.item : "Item not found in this chat") + (cur.price ? "" : " · price not found - type it")));
    if (cur.lastIn) b.appendChild(el("div", { class: "q", dir: "auto" }, "“" + cur.lastIn.slice(0, 200) + "”"));
    if (SCAM.test(cur.recentIn)) b.appendChild(el("div", { class: "scam" }, "Careful: this looks like a scam (advance payment, codes or links). Never send money or codes."));
    // follow-up wanted for this customer
    const wk = (ui.name.value || cur.name).toLowerCase();
    if (want[wk]) {
      const fu = keepFocus(el("button", { class: "fu" }, "Send follow-up (no reply for " + data.followMin + " min)"));
      fu.onclick = () => insert("followup");
      b.appendChild(fu);
    }
    b.appendChild(el("div", { class: "sec" }, "Suggested"));
    const sug = el("div", { class: "sug" });
    // the newest message decides first; the two before it fill the rest
    const top = cur.lastIn ? suggest(cur.lastIn) : [];
    const more = suggest(cur.recentIn || cur.lastIn);
    const picks = (cur.lastIn && RULES.some((r) => r[1].test(cur.lastIn)) ? top : []).concat(more).filter((x, i, a) => a.indexOf(x) === i).slice(0, 3);
    picks.forEach((cat) => {
      const f = fill(cat, { noMention: true });
      const btn = keepFocus(el("button"));
      btn.appendChild(el("b", {}, LABEL[cat] || cat));
      btn.appendChild(el("span", {}, f.error ? "needs the price" : f.text));
      btn.onclick = () => insert(cat);
      sug.appendChild(btn);
    });
    b.appendChild(sug);
    b.appendChild(el("div", { class: "sec" }, "All replies"));
    const chips = el("div", { class: "chips" });
    ALL.forEach((cat) => {
      const c = keepFocus(el("button", {}, LABEL[cat]));
      c.onclick = () => insert(cat);
      chips.appendChild(c);
    });
    b.appendChild(chips);
    b.appendChild(el("div", { class: "sec" }, "Customer"));
    ui.st = el("div", { class: "st" });
    [["interested", "Interested"], ["deal", "Deal done"], ["not", "Not interested"]].forEach((s) => {
      const btn = keepFocus(el("button", { "data-s": s[0] }, s[1]));
      btn.onclick = () => statusClick(btn.classList.contains("on") ? "" : s[0]);
      ui.st.appendChild(btn);
    });
    b.appendChild(ui.st);
    const og = keepFocus(el("button", { class: "go" }, "Save order"));
    const form = el("div", { class: "form" });
    og.onclick = () => {
      const po = parseOrder();
      ui.oName.value = ui.name.value.trim() || cur.name;
      if (!ui.oPhone.value) ui.oPhone.value = po.phone;
      if (!ui.oPc.value) ui.oPc.value = po.postcode;
      if (!ui.oAddr.value) ui.oAddr.value = po.address;
      form.classList.toggle("open");
    };
    b.appendChild(og);
    const fld = (label, node) => {
      const d = el("div");
      d.appendChild(el("label", {}, label));
      d.appendChild(node);
      return d;
    };
    ui.oName = el("input");
    ui.oPhone = el("input", { inputmode: "tel" });
    ui.oPc = el("input");
    ui.oAddr = el("textarea");
    form.appendChild(fld("Customer", ui.oName));
    const two = el("div", { class: "two" });
    two.appendChild(fld("Phone", ui.oPhone));
    two.appendChild(fld("Postcode", ui.oPc));
    form.appendChild(two);
    form.appendChild(fld("Address", ui.oAddr));
    ui.oSave = el("button", { class: "go" }, "Save order + thank-you message");
    ui.oSave.onclick = saveOrder;
    form.appendChild(ui.oSave);
    ui.wa = el("a", { class: "wa", target: "_blank", rel: "noopener" }, "Send on WhatsApp to the manager");
    ui.wa.style.display = "none";
    form.appendChild(ui.wa);
    b.appendChild(form);
    ui.msg = el("div", { class: "msg", role: "status" });
    b.appendChild(ui.msg);
    b.appendChild(el("div", { class: "ft" }, "You check and press Enter yourself. Nothing is sent automatically."));
    p.appendChild(b);
    root.appendChild(p);
    position(p);
  }

  // ---------- following the open chat ----------
  let sig = "";
  async function refresh(force) {
    const a = document.activeElement;
    let comp = isComposer(a) ? a : cur && document.contains(cur.composer) ? cur.composer : null;
    if (!comp) {
      if (cur) {
        cur = null;
        paint();
      }
      return;
    }
    const c = readChat(comp);
    if (!c) return;
    const before = cur;
    // the customer wrote after our last answer: no follow-up reminder for him
    if (before && before.name === c.name && c.lastIn && c.lastIn !== before.lastIn && !c.lastWasYou) ask({ type: "rhSpoke", name: c.name });
    if (!c.price && c.item) {
      const lp = await ask({ type: "rhLibPrice", title: c.item });
      if (lp && lp.price) c.price = lp.price;
    }
    const s = [c.name, c.item, c.price, c.lastIn, c.msgs.length].join("|");
    const w = await ask({ type: "rhWant" });
    const wantSig = JSON.stringify((w && w.want) || {});
    if (!force && s === sig && wantSig === JSON.stringify(want) && cur && cur.composer === comp) {
      cur = Object.assign(cur, { composer: comp });
      return;
    }
    // keep what the employee typed in the panel for the same customer
    const keepName = cur && cur.name === c.name && ui.name ? ui.name.value : null;
    const keepPrice = cur && cur.name === c.name && ui.price ? ui.price.value : null;
    sig = s;
    want = (w && w.want) || {};
    // a different customer's chat: the helper starts closed again (unless it was asked for by a reminder or the tick is on)
    if (!autoOpen && (!before || before.name !== c.name)) collapsed = !openNext;
    openNext = false;
    cur = c;
    paint();
    if (keepName !== null && ui.name) ui.name.value = keepName;
    if (keepPrice && ui.price) {
      ui.price.value = keepPrice;
      ui.price.classList.toggle("need", !Number(keepPrice));
    }
  }
  document.addEventListener("focusin", (e) => {
    if (isComposer(e.target)) refresh(true);
  });
  // Enter in a message box = the employee sent a message: start the follow-up clock for this customer.
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Enter" || e.shiftKey || !e.isTrusted || !isComposer(e.target)) return;
      if (!clean(e.target.innerText)) return;
      const c = cur && cur.composer === e.target ? cur : readChat(e.target);
      if (!c || !c.name) return;
      ask({ type: "rhSent", name: (ui.name && ui.name.value.trim()) || c.name, url: c.url, followup: lastKey === "followup" });
      lastKey = "";
      setTimeout(() => refresh(true), 1500);
    },
    true
  );
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === "rhFollowup") {
        collapsed = false;
        openNext = true;
        setTimeout(async () => {
          await refresh(true);
          if (cur && cur.name.toLowerCase() === String(msg.name || "").toLowerCase()) insert("followup");
        }, 800);
      }
    });
  } catch (e) {
    /* extension reloaded */
  }
  window.addEventListener("resize", () => cur && paint());
  setInterval(() => refresh(false).catch(() => {}), 3000);
  load(false);
  setInterval(() => load(false), 5 * 60000);
})();
