// Listing Helper v5.5 (ads kept in this Chrome profile, no server needed): fills Marketplace's Create listing form, runs batches, shows today's posts, guides renewing.
// It never publishes by itself - you check the listing and press Publish.
(function () {
  if (window.__mmListing) return;
  window.__mmListing = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const ask = (msg) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => {
          void chrome.runtime.lastError;
          resolve(r);
        });
      } catch (e) {
        resolve(null);
      }
    });

  function onCreatePage() {
    return /\/marketplace\/create(\/|$)/.test(location.pathname);
  }

  // ---------- description template ----------
  function money(n) {
    return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  function render(ad, version, loc, template) {
    const v = ad.versions[version] || ad.versions[0] || { title: "", description: "" };
    const tpl = clean(v.description) ? v.description : template || "";
    const vals = { brand: ad.brand, kva: ad.kva, fuel: ad.fuel, warranty: ad.warranty, price: money(ad.price), location: loc, name: ad.name };
    return tpl
      .split("\n")
      .map((line) => {
        let found = 0;
        let filled = 0;
        const out = line.replace(/\{(\w+)\}/g, (m, k) => {
          if (!(k in vals)) return m;
          found++;
          if (clean(vals[k])) filled++;
          return vals[k] || "";
        });
        if (found && !filled) return null;
        return found !== filled ? out.replace(/ {2,}/g, " ") : out;
      })
      .filter((l) => l !== null)
      .join("\n")
      .trim();
  }

  // ---------- finding and filling Facebook's form fields ----------
  // Facebook changes its page often, so every field is found by its visible label (several ways),
  // and every step is written to a small log that "Check form" can copy for support.
  let fillLog = [];
  const log = (t) => {
    fillLog.push(new Date().toISOString().slice(11, 19) + " " + t);
    if (fillLog.length > 300) fillLog.shift();
  };
  const norm = (s) =>
    clean(s)
      .toLowerCase()
      .replace(/[\u2010-\u2015\u2212]/g, "-")
      .replace(/\s*-\s*/g, "-");
  function visible(e) {
    if (!e || !e.isConnected) return false;
    if (e.offsetParent !== null) return true;
    const r = e.getClientRects();
    return r.length > 0 && r[0].width > 0;
  }
  function textOfIds(ids) {
    return String(ids || "")
      .split(/\s+/)
      .map((id) => {
        const t = id && document.getElementById(id);
        return t ? t.innerText || t.textContent || "" : "";
      })
      .join(" ");
  }
  function labelOf(el) {
    const parts = [];
    const lab = el.closest("label");
    if (lab) parts.push(lab.innerText);
    if (el.id) {
      const f = document.querySelector('label[for="' + window.CSS.escape(el.id) + '"]');
      if (f) parts.push(f.innerText);
    }
    parts.push(el.getAttribute("aria-label") || "", el.getAttribute("placeholder") || "", textOfIds(el.getAttribute("aria-labelledby")));
    return norm(parts.join(" "));
  }
  function findInput(names, sel) {
    const els = Array.from(document.querySelectorAll(sel || "input:not([type=file]):not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea")).filter(visible);
    for (const n of names) {
      const hit = els.find((e) => {
        const l = labelOf(e);
        return l === n || l.indexOf(n + " ") === 0 || l.split(" ")[0] === n;
      });
      if (hit) return hit;
    }
    for (const n of names) {
      const hit = els.find((e) => (" " + labelOf(e) + " ").indexOf(" " + n + " ") !== -1);
      if (hit) return hit;
    }
    return null;
  }
  // A click the way a real mouse does it (React listens to pointer/mouse down, not only click).
  function realClick(e) {
    if (!e) return;
    try {
      e.scrollIntoView({ block: "center" });
    } catch (x) {}
    const r = e.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    try {
      e.dispatchEvent(new PointerEvent("pointerdown", Object.assign({ pointerId: 1, isPrimary: true }, o)));
    } catch (x) {}
    e.dispatchEvent(new MouseEvent("mousedown", o));
    try {
      e.dispatchEvent(new PointerEvent("pointerup", Object.assign({ pointerId: 1, isPrimary: true }, o)));
    } catch (x) {}
    e.dispatchEvent(new MouseEvent("mouseup", o));
    e.click();
  }
  function setValue(el, value) {
    el.focus();
    if (el.isContentEditable) {
      document.execCommand("selectAll", false, null);
      document.execCommand("insertText", false, value);
    } else {
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(el, value);
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const ok = norm(el.isContentEditable ? el.innerText : el.value) === norm(value);
    return ok;
  }
  // "More details" holds Description and the meetup choices: open it first.
  async function openMoreDetails() {
    const btn = Array.from(document.querySelectorAll('[role="button"], button, [aria-expanded]')).find((b) => visible(b) && /^more details/i.test(clean(b.innerText || b.getAttribute("aria-label"))));
    if (btn && btn.getAttribute("aria-expanded") !== "true") {
      realClick(btn);
      log("opened More details");
      await sleep(700);
    }
  }
  // Options that appeared after opening a dropdown: anything visible whose own text matches.
  function optionCandidates() {
    const roles = '[role="option"], [role="menuitemradio"], [role="menuitem"], [role="radio"], [role="listbox"] [role="button"], [role="dialog"] [role="button"], [role="menu"] [role="button"]';
    return Array.from(document.querySelectorAll(roles)).filter((o) => visible(o) && clean(o.innerText));
  }
  async function pickOption(text, exclude, tries) {
    const want = norm(text);
    for (let i = 0; i < (tries || 20); i++) {
      await sleep(150);
      const opts = optionCandidates().filter((o) => !exclude || !exclude.contains(o));
      const first = (o) => norm(String(o.innerText || "").split("\n")[0]);
      const hit = opts.find((o) => first(o) === want) || opts.find((o) => norm(o.innerText) === want) || opts.find((o) => first(o).indexOf(want) === 0) || opts.find((o) => norm(o.innerText).indexOf(want) !== -1);
      if (hit) {
        realClick(hit);
        log('picked "' + clean(hit.innerText).slice(0, 50) + '"');
        return true;
      }
      if (i === (tries || 20) - 1) log("options seen: " + opts.slice(0, 25).map((o) => '"' + clean(o.innerText).slice(0, 30) + '"').join(", "));
    }
    return false;
  }
  function findDropdown(name) {
    const n = norm(name);
    const cands = Array.from(document.querySelectorAll('[role="combobox"], label[role="button"], [aria-haspopup="listbox"], [aria-haspopup="menu"], [aria-haspopup="dialog"], [aria-haspopup="true"]')).filter(visible);
    return (
      cands.find((c) => norm(c.innerText || c.getAttribute("aria-label")).indexOf(n) === 0) ||
      cands.find((c) => norm(textOfIds(c.getAttribute("aria-labelledby"))).indexOf(n) === 0) ||
      cands.find((c) => c.tagName !== "INPUT" && norm(c.innerText).indexOf(n) !== -1) ||
      null
    );
  }
  async function fillDropdown(name, value) {
    if (!value) return null;
    const dd = findDropdown(name);
    if (!dd) {
      log(name + ": field not found");
      return false;
    }
    const shown = norm(dd.innerText);
    if (shown.indexOf(norm(value)) !== -1 && shown !== norm(name)) {
      log(name + ": already " + value);
      return true;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      realClick(dd);
      await sleep(400);
      // some lists have a search box: type the value there first
      const search = Array.from(document.querySelectorAll('input[type="search"], [role="dialog"] input[type="text"], [role="listbox"] input')).find((s) => visible(s) && s !== dd && !dd.contains(s));
      if (search) {
        setValue(search, value);
        log(name + ": typed in search box");
      }
      if (await pickOption(value, dd, 15)) {
        await sleep(300);
        log(name + ": now shows " + clean(dd.isConnected ? dd.innerText : "").slice(0, 40));
        return true;
      }
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await sleep(300);
    }
    log(name + ": option " + value + " not found");
    return false;
  }
  // Location: type "Place ki" (Facebook then suggests the right UK place) and pick the suggestion.
  // If you changed the location yourself, the helper never touches it again on this page.
  let locByUser = false;
  document.addEventListener(
    "input",
    (e) => {
      if (e.isTrusted && e.target && e.target.tagName === "INPUT" && labelOf(e.target).indexOf("location") !== -1) locByUser = true;
    },
    true
  );
  function locationSuggestions(input, city) {
    const c = norm(city);
    const sel = '[role="option"], [role="listbox"] li, [role="listbox"] [role="row"], [role="listbox"] [role="button"], ul[role="listbox"] > *, [role="dialog"] [role="button"]';
    return Array.from(document.querySelectorAll(sel)).filter((o) => o !== input && !o.contains(input) && visible(o) && norm(o.innerText).indexOf(c) !== -1);
  }
  async function fillLocation(value) {
    if (!value) return null;
    const el = findInput(["location"]);
    if (!el) {
      log("location: field not found");
      return false;
    }
    if (locByUser) {
      log("location: you set it yourself - left as it is");
      return true;
    }
    const city = value.split(",")[0].trim();
    // Hamid's way: "London ki" makes Facebook suggest the right UK place
    const typed = /\b(ki|uk|united kingdom)$/i.test(city) ? city : city + " ki";
    setValue(el, "");
    await sleep(250);
    setValue(el, typed);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true }));
    log("location: typed " + typed);
    for (let i = 0; i < 30; i++) {
      await sleep(200);
      if (locByUser) return true;
      const opts = locationSuggestions(el, city);
      if (!opts.length) continue;
      const exact = opts.find((o) => norm(String(o.innerText).split("\n")[0]) === norm(city)) || opts.find((o) => norm(o.innerText).indexOf(norm(city)) === 0) || opts[0];
      realClick(exact);
      log('location: picked "' + clean(exact.innerText).slice(0, 60) + '"');
      await sleep(400);
      return true;
    }
    // last try: choose the first suggestion with the keyboard
    el.focus();
    ["ArrowDown", "Enter"].forEach((k) => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: k, code: k, keyCode: k === "Enter" ? 13 : 40, which: k === "Enter" ? 13 : 40, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent("keyup", { key: k, code: k, keyCode: k === "Enter" ? 13 : 40, which: k === "Enter" ? 13 : 40, bubbles: true }));
    });
    await sleep(500);
    log("location: no suggestion list found - tried keyboard (Down + Enter)");
    return false;
  }
  // Meetup preferences are checkboxes / switches next to a text like "Door drop-off".
  async function setToggle(names, on) {
    const wanted = names.map(norm);
    const boxes = Array.from(document.querySelectorAll('input[type="checkbox"], [role="checkbox"], [role="switch"]'));
    for (const b of boxes) {
      let lab = "";
      let node = b;
      for (let up = 0; up < 6 && node && !wanted.some((n) => lab.indexOf(n) !== -1); up++) {
        // stop before a box that holds other checkboxes too (that text belongs to all of them)
        if (up > 0 && node.querySelectorAll && node.querySelectorAll('input[type="checkbox"], [role="checkbox"], [role="switch"]').length > 1) break;
        lab = norm((node.innerText || "") + " " + (node.getAttribute ? node.getAttribute("aria-label") || "" : "") + " " + textOfIds(node.getAttribute && node.getAttribute("aria-labelledby")));
        node = node.parentElement;
      }
      if (!wanted.some((n) => lab.indexOf(n) !== -1)) continue;
      const isOn = () => (b.tagName === "INPUT" ? b.checked : b.getAttribute("aria-checked") === "true");
      if (isOn() !== on) {
        realClick(b.tagName === "INPUT" && b.closest("label") ? b.closest("label") : b);
        await sleep(250);
      }
      log(names[0] + ": " + (isOn() === on ? "on" : "could not switch"));
      return isOn() === on;
    }
    log(names[0] + ": checkbox not found");
    return false;
  }
  let photosPage = ""; // the page that already got its photos (Fill again must not add them twice)
  async function fillPhotos(ids) {
    if (!ids.length) return null;
    if (photosPage === location.href) {
      log("photos: already added on this page");
      return true;
    }
    const input = Array.from(document.querySelectorAll('input[type="file"]')).find((i) => /image/.test(i.accept || "image")) || null;
    if (!input) {
      log("photos: upload field not found");
      return false;
    }
    const dt = new DataTransfer();
    for (let i = 0; i < ids.length; i++) {
      const r = await ask({ type: "adPhoto", id: ids[i] });
      if (!r || !r.ok) continue;
      const blob = await (await fetch(r.dataUrl)).blob();
      dt.items.add(new File([blob], "photo-" + (i + 1) + (ids[i].endsWith(".png") ? ".png" : ".jpg"), { type: blob.type }));
    }
    if (!dt.files.length) return false;
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    photosPage = location.href;
    log("photos: added " + dt.files.length);
    return true;
  }
  // Wait until Facebook has drawn the form (slow internet / VPN).
  async function waitForForm(ms) {
    const end = Date.now() + (ms || 25000);
    while (Date.now() < end) {
      if (findInput(["title"]) && document.querySelector('input[type="file"]')) return true;
      await sleep(400);
    }
    return false;
  }

  // ---------- "Check form": a description of the form (field names only, never what you typed) ----------
  function formReport() {
    const out = [];
    out.push("Marketplace Monitor " + chrome.runtime.getManifest().version + " - form check");
    out.push("page: " + location.pathname + "   window: " + innerWidth + "x" + innerHeight + "   " + new Date().toISOString());
    out.push("");
    out.push("FIELDS");
    const seen = new Set();
    document.querySelectorAll('input, textarea, select, [role="combobox"], [role="checkbox"], [role="switch"], [role="radio"], [contenteditable="true"], [aria-haspopup]').forEach((e) => {
      if (seen.has(e)) return;
      seen.add(e);
      const vis = visible(e);
      if (!vis && e.type !== "file") return;
      const bits = [e.tagName.toLowerCase()];
      ["type", "role", "aria-haspopup", "aria-expanded", "aria-checked", "accept"].forEach((a) => e.getAttribute(a) && bits.push(a + "=" + e.getAttribute(a)));
      if (e.tagName === "INPUT" && e.type === "checkbox") bits.push("checked=" + e.checked);
      bits.push('label="' + labelOf(e).slice(0, 70) + '"');
      if (e.getAttribute("role") === "combobox" || e.getAttribute("aria-haspopup")) bits.push('shows="' + clean(e.innerText).slice(0, 50) + '"');
      if ((e.tagName === "INPUT" || e.tagName === "TEXTAREA") && e.type !== "file" && e.type !== "checkbox") bits.push("filled=" + (e.value ? "yes" : "no"));
      out.push("- " + bits.join("  "));
    });
    out.push("");
    out.push("BUTTONS");
    const texts = new Set();
    document.querySelectorAll('[role="button"], button').forEach((b) => {
      if (!visible(b)) return;
      const t = clean(String(b.innerText || b.getAttribute("aria-label") || "").split("\n")[0]).slice(0, 50);
      if (t) texts.add(t + (b.getAttribute("aria-expanded") ? " [expanded=" + b.getAttribute("aria-expanded") + "]" : ""));
    });
    out.push(Array.from(texts).slice(0, 80).join(" | "));
    const opts = optionCandidates();
    if (opts.length) {
      out.push("");
      out.push("OPEN LIST");
      out.push(opts.slice(0, 40).map((o) => clean(o.innerText).slice(0, 40)).join(" | "));
    }
    out.push("");
    out.push("LAST FILL LOG");
    out.push(fillLog.length ? fillLog.join("\n") : "(nothing filled yet on this page)");
    return out.join("\n");
  }

  // ---------- shared helpers ----------
  function gbp(n) {
    const v = Number(n) || 0;
    const s = (Math.round(v * 100) / 100).toFixed(v % 1 ? 2 : 0);
    return "\u00a3" + s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  function renderTpl(tpl, vals) {
    return String(tpl || "")
      .split("\n")
      .map((line) => {
        let found = 0;
        let filledN = 0;
        const out = line.replace(/\{(\w+)\}/g, (m, k) => {
          if (!(k in vals)) return m;
          found++;
          if (clean(vals[k])) filledN++;
          return vals[k] || "";
        });
        if (found && !filledN) return null;
        return found !== filledN ? out.replace(/ {2,}/g, " ") : out;
      })
      .filter((l) => l !== null)
      .join("\n")
      .trim();
  }
  // Warnings that often get Marketplace listings removed.
  function titleWarnings(title, desc) {
    const w = [];
    const all = (title || "") + " " + (desc || "");
    if (/(\+44\s?7\d{3}|\b07\d{3})\s?\d{3}\s?\d{3}\b/.test(all.replace(/[-.]/g, ""))) w.push("Phone number in the text");
    if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|co\.uk|uk|net|org)\b)/i.test(all)) w.push("Link / website in the text");
    if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(all)) w.push("Email address in the text");
    if (/whats\s?app|call me|text me/i.test(all)) w.push('Words like "WhatsApp" / "call me"');
    const letters = (title || "").replace(/[^A-Za-z]/g, "");
    if (letters.length > 8 && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.6) w.push("Title is mostly CAPITALS");
    if ((title || "").length > 100) w.push("Title is longer than 100 characters");
    return w;
  }
  function fmtTimes(ts) {
    const d = new Date(ts);
    const pk = d.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true });
    let uk = "";
    try {
      uk = d.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Europe/London" });
    } catch (e) {
      uk = "";
    }
    return pk + " PKT" + (uk ? "  \u00b7  " + uk + " UK" : "");
  }
  const ext = (method, path, body) => ask({ type: "ext", method: method, path: path, body: body });
  const openLibrary = (section) => ask({ type: "openLibrary", section: section || "" });
  // Shown when this profile has no ID number yet: pick it here once.
  async function idSetup(body, after) {
    const auto = await ask({ type: "noInfo" }); // 6.9.12: the number comes by itself
    if (auto && auto.state === "wait") {
      body.appendChild(el("div", { class: "warn" }, "This laptop is giving every profile its own ID number by itself. Ready in about " + auto.waitMin + " min. Nothing to do, just come back."));
      return;
    }
    const w = el("div", { class: "warn" }, "Choose this profile's ID number first. Every ID gets its own locations, so two IDs never post the same place.");
    body.appendChild(w);
    const g = el("div", { class: "grid2" });
    const sel = el("select", { "aria-label": "ID number" });
    for (let i = 1; i <= 50; i++) sel.appendChild(el("option", { value: i }, "ID " + i));
    const b = el("button", { class: "go", style: "margin-top:0" }, "Save");
    b.onclick = async () => {
      const r = await ask({ type: "lib", op: "saveSettings", settings: { idNo: Number(sel.value) } });
      if (r && r.ok === false) return void (w.textContent = r.error);
      after();
    };
    g.appendChild(sel);
    g.appendChild(b);
    body.appendChild(g);
  }
  function libraryEmpty(body, text, section) {
    body.appendChild(el("div", { class: "note" }, text));
    const b = el("button", { class: "go" }, "Open Ads Library");
    b.onclick = () => openLibrary(section);
    body.appendChild(b);
  }

  const MEETUPS = [
    ["publicMeetup", "Public meetup", ["public meetup"]],
    ["doorPickup", "Door pickup", ["door pickup", "door pick-up"]],
    ["doorDropoff", "Door drop-off", ["door drop-off", "door dropoff", "door drop off"]]
  ];
  function copyText(t) {
    try {
      navigator.clipboard.writeText(t);
    } catch (e) {
      const ta = document.createElement("textarea");
      ta.value = t;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
  }

  // spec: {photos, title, price, category, condition, description, location, meetup}
  async function fillForm(spec, only) {
    // only: names of the parts to try again (e.g. ["location"]); empty = everything
    if (only && only.length) return fillMissing(spec, only);
    fillLog = [];
    log("fill start: " + spec.title);
    if (!(await waitForForm(25000))) log("form did not appear in 25 s");
    const out = [];
    out.push({ name: "Photo" + (spec.photos.length > 1 ? "s (" + spec.photos.length + ")" : ""), ok: await fillPhotos(spec.photos) });
    await sleep(400);
    const t = findInput(["title"]);
    out.push({ name: "Title", ok: t ? setValue(t, spec.title) : false, copy: spec.title });
    const pr = findInput(["price"]);
    const priceText = String(Number(spec.price) || 0);
    out.push({ name: "Price " + gbp(spec.price), ok: pr ? setValue(pr, priceText) : false, copy: priceText });
    if (!t) log("title: field not found");
    if (!pr) log("price: field not found");
    out.push({ name: "Category: " + spec.category, ok: await fillDropdown("category", spec.category) });
    out.push({ name: "Condition: " + spec.condition, ok: await fillDropdown("condition", spec.condition) });
    await openMoreDetails();
    const d = findInput(["description"], "textarea, input:not([type=file]):not([type=hidden]), [contenteditable=true]");
    if (!d) log("description: field not found");
    out.push({ name: "Description", ok: d ? setValue(d, spec.description) : false, copy: spec.description });
    out.push({ name: "Location", ok: await fillLocation(spec.location), copy: spec.location });
    const m = spec.meetup || {};
    for (const w of MEETUPS) {
      if (m[w[0]]) out.push({ name: w[1], ok: await setToggle(w[2], true) });
    }
    log("fill end: " + out.filter((r) => r.ok === false).length + " problem(s)");
    return out;
  }

  async function fillMissing(spec, only) {
    log("filling again only: " + only.join(", "));
    const out = [];
    for (const part of only) {
      if (part === "category") out.push({ name: "Category: " + spec.category, ok: await fillDropdown("category", spec.category) });
      else if (part === "condition") out.push({ name: "Condition: " + spec.condition, ok: await fillDropdown("condition", spec.condition) });
      else if (part === "description") {
        await openMoreDetails();
        const d = findInput(["description"], "textarea, input:not([type=file]):not([type=hidden]), [contenteditable=true]");
        out.push({ name: "Description", ok: d ? setValue(d, spec.description) : false, copy: spec.description });
      } else if (part === "location") out.push({ name: "Location", ok: await fillLocation(spec.location), copy: spec.location });
      else if (part === "meetup") {
        await openMoreDetails();
        const m = spec.meetup || {};
        for (const w of MEETUPS) if (m[w[0]]) out.push({ name: w[1], ok: await setToggle(w[2], true) });
      }
    }
    return out;
  }
  // which parts of a fill result failed, as names fillMissing understands
  function failedParts(res) {
    const parts = [];
    res.forEach((r) => {
      if (r.ok !== false) return;
      const n = r.name.toLowerCase();
      const p = n.indexOf("category") === 0 ? "category" : n.indexOf("condition") === 0 ? "condition" : n === "description" ? "description" : n === "location" ? "location" : /door|meetup/.test(n) ? "meetup" : "";
      if (p && parts.indexOf(p) === -1) parts.push(p);
    });
    return parts;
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
  let lpos = { fab: null, panel: null }; // where the employee dropped the button and the panel
  function saveL() {
    try {
      chrome.storage.local.set({ mmPosListing: lpos });
    } catch (e) {
      /* extension reloaded */
    }
  }
  function placeFab() {
    const f = root && root.querySelector(".fab");
    if (!f) return;
    f.style.left = f.style.top = f.style.right = f.style.bottom = ""; // 6.9.0: the key always sits in the bottom-right corner (no saved place)
  }
  function placePanel() {
    const p = root && root.querySelector(".panel");
    if (!p) return;
    let q = lpos.panel;
    const f = root.querySelector(".fab");
    if (!q && lpos.fab && f) {
      // the button was moved: the panel opens next to it
      const fr = f.getBoundingClientRect();
      const h = p.offsetHeight;
      q = { x: fr.left + fr.width / 2 < window.innerWidth / 2 ? fr.left : fr.right - 388, y: fr.top - h - 10 < 8 ? fr.bottom + 10 : fr.top - h - 10 };
    }
    if (q) putAt(p, q.x, q.y, window.innerHeight - 24);
    else {
      p.style.left = p.style.top = p.style.right = p.style.bottom = p.style.maxHeight = "";
    }
  }
  function putBack() {
    lpos = { fab: null, panel: null };
    saveL();
    placeFab();
    placePanel();
  }
  window.addEventListener("resize", () => {
    placeFab();
    placePanel();
  });

  // ---------- the floating panel ----------
  let host = null;
  let root = null;
  let data = null;
  let filled = null; // what was filled and waits for the human to press Publish
  let tab = "batch";
  let renew = { on: false, list: [], i: 0, done: 0 };

  const CSS = `
  :host{all:initial}
  *{box-sizing:border-box;font-family:"Segoe UI Variable","Segoe UI",system-ui,-apple-system,sans-serif}
  .fab{position:fixed;right:22px;bottom:22px;z-index:2147483646;display:flex;align-items:center;gap:9px;background:linear-gradient(135deg,#0f1b3d,#1e3a8a);color:#fff;border:1px solid rgba(255,255,255,.14);border-radius:999px;padding:10px 18px 10px 10px;font-size:14px;font-weight:650;box-shadow:0 12px 32px rgba(15,27,61,.38);cursor:pointer;transition:transform .15s}
  .fab:hover{transform:translateY(-2px)}.fab img{width:26px;height:26px;border-radius:7px}
  .fab .bd{background:#f59e0b;color:#111;border-radius:999px;font-size:11px;padding:1px 7px;margin-left:2px}
  .panel{position:fixed;right:22px;bottom:82px;z-index:2147483647;width:388px;max-height:calc(100vh - 110px);display:flex;flex-direction:column;background:#fff;color:#0f172a;border:1px solid #e2e8f0;border-radius:18px;box-shadow:0 24px 60px rgba(15,23,42,.28);overflow:hidden}
  .hd{display:flex;align-items:center;gap:11px;padding:13px 16px;background:linear-gradient(135deg,#0f1b3d,#1e3a8a);color:#fff}
  .hd img{width:34px;height:34px;border-radius:9px}
  .hd b{font-size:15px;display:block}.hd small{color:#c7d2fe;font-size:12px}
  .lib{margin-left:auto;white-space:nowrap;flex:none;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.12);color:#fff;border-radius:9px;padding:6px 10px;font-size:12.5px;font-weight:650;cursor:pointer}.lib:hover{background:rgba(255,255,255,.22)}
  .x{margin-left:6px;border:0;background:rgba(255,255,255,.12);color:#fff;width:30px;height:30px;border-radius:9px;font-size:18px;cursor:pointer}
  .tabs{display:flex;gap:2px;padding:6px;background:#f1f5f9;border-bottom:1px solid #e2e8f0}
  .tabs button{flex:1;border:0;background:transparent;border-radius:9px;padding:7px 4px;font-size:12.5px;font-weight:650;color:#475569;cursor:pointer}
  .tabs button[aria-selected="true"]{background:#fff;color:#1d4ed8;box-shadow:0 1px 3px rgba(15,23,42,.12)}
  .body{padding:14px 16px 16px;overflow:auto}
  .bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px}
  .chip{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:650;border-radius:999px;padding:4px 10px;background:#eef2ff;color:#3730a3}
  .chip.warn{background:#fef3c7;color:#92400e}.chip.ok{background:#dcfce7;color:#166534}.chip.bad{background:#fee2e2;color:#991b1b}
  .sec{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#64748b;margin:14px 0 6px}
  select{width:100%;padding:9px 10px;border:1px solid #cbd5e1;border-radius:10px;font-size:13.5px;background:#fff;color:#0f172a;outline:none}
  select:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.18)}
  .grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .card{display:flex;gap:11px;border:1px solid #e2e8f0;border-radius:13px;padding:9px;margin-top:8px;background:#f8fafc}
  .card img{width:78px;height:78px;border-radius:10px;object-fit:cover;background:#e2e8f0;flex:none}
  .card .t{font-size:13px;font-weight:650;line-height:1.3;max-height:34px;overflow:hidden}
  .card .p{font-size:16px;font-weight:800;color:#1d4ed8;margin-top:3px}
  .card .m{font-size:11.5px;color:#64748b;margin-top:3px;line-height:1.35}
  .pills{display:flex;flex-wrap:wrap;gap:6px}
  .pill{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:999px;padding:6px 11px;font-size:12.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
  .pill[aria-pressed="true"]{background:#1d4ed8;border-color:#1d4ed8;color:#fff}
  .pill .d{width:8px;height:8px;border-radius:50%;background:currentColor;opacity:.45}.pill[aria-pressed="true"] .d{opacity:1}
  .desc{font-size:12px;color:#334155;white-space:pre-wrap;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;padding:8px 10px;max-height:92px;overflow:auto;margin-top:6px}
  .go{width:100%;margin-top:12px;border:0;border-radius:12px;background:#2563eb;color:#fff;font-weight:750;font-size:14.5px;padding:12px;cursor:pointer;box-shadow:0 8px 20px rgba(37,99,235,.3)}
  .go:hover{background:#1d4ed8}.go:disabled{opacity:.55;cursor:default;box-shadow:none}
  .go.green{background:#16a34a;box-shadow:0 8px 20px rgba(22,163,74,.28)}.go.green:hover{background:#15803d}
  .row2{display:flex;gap:8px;margin-top:8px}.row2 .btn{flex:1}
  .btn{border:1px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:11px;padding:9px 10px;font-size:13px;font-weight:650;cursor:pointer}
  .btn:hover{background:#f8fafc}.btn.danger{color:#b91c1c}
  ul{list-style:none;padding:0;margin:10px 0 0;font-size:13px;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden}
  li{padding:7px 10px;display:flex;gap:9px;align-items:center;border-bottom:1px solid #f1f5f9}li:last-child{border-bottom:0}
  li .n{flex:1;min-width:0}.ic{width:20px;height:20px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;flex:none}
  .ok .ic{background:#dcfce7;color:#15803d}.bad .ic{background:#fee2e2;color:#b91c1c}.skip .ic{background:#f1f5f9;color:#94a3b8}
  .k{min-width:96px;flex:none;color:#64748b;font-weight:600;font-size:12px}
  .num{width:26px;height:26px;border-radius:8px;background:#eef2ff;color:#3730a3;font-weight:800;font-size:12px;display:inline-flex;align-items:center;justify-content:center;flex:none}
  .sub{display:block;font-size:11.5px;color:#64748b;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .cp{border:1px solid #cbd5e1;background:#fff;border-radius:8px;font-size:11.5px;font-weight:650;padding:3px 8px;cursor:pointer;color:#1d4ed8}
  .note{font-size:12px;color:#64748b;margin-top:10px;line-height:1.5}
  .warn{background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:11px;padding:9px 11px;font-size:12.5px;margin-top:10px;line-height:1.45}
  .done{background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;border-radius:12px;padding:10px 12px;font-size:13px;margin-top:12px}
  .err{background:#fee2e2;color:#991b1b;border-radius:10px;padding:10px 12px;font-size:13px}
  .prog{height:8px;background:#e2e8f0;border-radius:99px;overflow:hidden;margin:8px 0 2px}.prog i{display:block;height:100%;background:linear-gradient(90deg,#2563eb,#16a34a);border-radius:99px}
  .big{font-size:26px;font-weight:800;letter-spacing:-.02em}
  .foot{font-size:11px;color:#94a3b8;text-align:center;padding:8px;border-top:1px solid #f1f5f9;line-height:1.5}
  .foot a{color:#16a34a;text-decoration:none;font-weight:650}
  .guide{padding:18px 18px 20px;display:flex;flex-direction:column;gap:12px;overflow:auto;background:#fff}
  .guide h3{margin:0;font-size:17px}.guide ol{margin:0;padding-left:20px;font-size:13.5px;line-height:1.6;color:#334155}
  /* 6.3.0: green look */
  .fab{background:#16a34a;border:1px solid rgba(255,255,255,.2);box-shadow:0 12px 28px rgba(22,163,74,.38)}
  .panel{border-color:#eaecf0;box-shadow:0 24px 60px rgba(16,24,40,.24)}
  .hd{background:#fff;color:#101828;border-bottom:1px solid #eaecf0}
  .hd img{box-shadow:0 3px 10px rgba(22,163,74,.28)}
  .hd small{color:#667085}
  .lib{border:1px solid #d0d5dd;background:#fff;color:#344054}.lib:hover{background:#f9fafb}
  .x{background:#f2f4f7;color:#475467}.x:hover{background:#eaecf0}
  .tabs{background:#fff;padding:0 10px;gap:2px;border-bottom:1px solid #eaecf0}
  .tabs button{border-radius:0;border-bottom:2px solid transparent;padding:10px 4px;color:#667085;margin-bottom:-1px}
  .tabs button:hover{color:#101828}
  .tabs button[aria-selected="true"]{background:transparent;color:#16a34a;box-shadow:none;border-bottom-color:#16a34a}
  .chip{background:#f2f4f7;color:#344054}
  .card{background:#f9fafb;border-color:#eaecf0}
  .card .p{color:#067647}
  select:focus{border-color:#16a34a;box-shadow:0 0 0 3px rgba(22,163,74,.18)}
  .pill[aria-pressed="true"]{background:#16a34a;border-color:#16a34a}
  .go{background:#16a34a;box-shadow:0 8px 20px rgba(22,163,74,.3)}.go:hover{background:#15803d}
  .go.green{background:#15803d;box-shadow:0 8px 20px rgba(21,128,61,.28)}.go.green:hover{background:#166534}
  .prog i{background:linear-gradient(90deg,#4ade80,#16a34a)}
  :host{--bk-ink:#222A49; --bk-mut:#545C79; --bk-rock-ink:#363E5C; --bk-price:#142768; --bk-focus:#222A49; --bk-key-1:#2F66E3; --bk-key-2:#1b48c2; --bk-key-edge:#112F86; --bk-plate-1:#F5F9FD; --bk-plate-2:#DDE5F0; --bk-plate-low:#C2CCDB; --bk-bezel:#CFD8E6; --bk-thick:#A4B2C8; --bk-card:#fff; --bk-card-edge:#B9C4D6; --bk-hl:#fff; --bk-track:#CED6E3; --bk-white-1:#fff; --bk-white-2:#E0E8F3; --bk-white-edge:#A6B3C8; --bk-slot-1:#D1DBF1; --bk-slot-2:#DEE5F6; --bk-slot-in:rgba(21,36,88,.38); --bk-lcd-1:#080E26; --bk-lcd-2:#121b47; --bk-lcd-text:#E8EDFF; --bk-lcd-label:#AFBDEE; --bk-lcd-side:#CAD4F5; --bk-ring-1:#D6DEEA; --bk-ring-2:#ABB8CC; --bk-ring-3:#96A5BE; --bk-led-off:#192450; --bk-neon:#4ADE80; --bk-pill:#0C132C; --bk-pill-text:#D2DBFB; --bk-pill-ring:transparent; --bk-off-dot:#8B90A2; --bk-field:#fff; --bk-field-in:rgba(34,44,75,.28); --bk-page-1:#DFE7F2; --bk-page-2:#CAD4E3; --bk-chip-bg:#D6DEF4; --bk-chip-ink:#142768; --bk-chip-edge:#8DA3E6; --bk-next-bg:#FDE68A; --bk-next-ink:#78350F; --bk-next-edge:#D9B545; --bk-ready-bg:#FFE1CB; --bk-ready-ink:#7C2D12; --bk-ready-edge:#E5A98A; --bkx-ok:#14663A; --bkx-bad:#9A3412; --bkx-wait:#78350F; --bkx-red-bg:#FEE2E2; --bkx-red-ink:#7F1D1D;}
  @media (prefers-color-scheme:dark){:host{--bk-ink:#E5E9F7; --bk-mut:#ACB8E1; --bk-rock-ink:#BECBF7; --bk-price:#99AFF7; --bk-focus:#E5E9F7; --bk-plate-1:#232C53; --bk-plate-2:#181f40; --bk-plate-low:#333D66; --bk-bezel:#333D66; --bk-thick:#050813; --bk-card:#212A50; --bk-card-edge:#060A17; --bk-hl:rgba(255,255,255,.16); --bk-track:#090D1C; --bk-white-1:#344070; --bk-white-2:#28325C; --bk-white-edge:#060A17; --bk-slot-1:#0D1227; --bk-slot-2:#161F3C; --bk-slot-in:rgba(0,0,0,.55); --bk-lcd-1:#050815; --bk-lcd-2:#0B122C; --bk-ring-1:#2C345B; --bk-ring-2:#0B0F20; --bk-ring-3:#040710; --bk-led-off:#161e40; --bk-pill:#050813; --bk-pill-ring:rgba(181,193,238,.16); --bk-field:#0B0F21; --bk-field-in:rgba(0,0,0,.55); --bk-page-1:#131E51; --bk-page-2:#060915; --bk-chip-bg:#222E5C; --bk-chip-ink:#CAD4F5; --bk-chip-edge:#060A17; --bk-next-bg:#5C4A0E; --bk-next-ink:#FDE68A; --bk-next-edge:#231A03; --bk-ready-bg:#5A2A14; --bk-ready-ink:#FFD3B0; --bk-ready-edge:#200E06; --bkx-ok:#4ADE80; --bkx-bad:#FDBA74; --bkx-wait:#FDE68A; --bkx-red-bg:#4A1C1C; --bkx-red-ink:#FECACA;}}
  /* 6.9.0: Blue Keys look (colours and raised keys only; nothing here changes what anything does). Light and dark follow the system setting. */
  .fab{right:3px;bottom:3px;left:auto;top:auto;width:26px;height:26px;padding:0;gap:0;justify-content:center;font-size:0;border-radius:8px;color:#fff;background:linear-gradient(180deg,var(--bk-key-1),var(--bk-key-2));border:0;box-shadow:inset 0 1px 0 rgba(255,255,255,.45),0 3px 0 var(--bk-key-edge),0 5px 6px rgba(9,24,76,.35)}
  .fab img{width:20px;height:20px;border-radius:0}.fab:hover{transform:none;filter:brightness(1.08)}.fab:active{transform:translateY(2px);box-shadow:0 1px 0 var(--bk-key-edge)}
  .panel{right:6px;bottom:36px;max-height:calc(100vh - 46px)}
  .panel{font-family:Sora,"Segoe UI",system-ui,sans-serif;color:var(--bk-ink);border:0;border-radius:26px;background:linear-gradient(180deg,var(--bk-plate-1),var(--bk-plate-2));box-shadow:inset 0 3px 0 var(--bk-hl),0 0 0 5px var(--bk-bezel),0 12px 0 5px var(--bk-thick),0 30px 50px rgba(21,34,76,.4)}
  .hd{background:transparent;color:var(--bk-ink);border-bottom:0}
  .hd img{box-shadow:none;border-radius:0}
  .hd small{color:var(--bk-mut);font-weight:600}
  .lib{border:0;background:linear-gradient(180deg,var(--bk-white-1),var(--bk-white-2));color:var(--bk-ink);font-weight:800;border-radius:10px;box-shadow:inset 0 2px 0 var(--bk-hl),0 4px 0 var(--bk-white-edge)}.lib:hover{background:linear-gradient(180deg,var(--bk-white-1),var(--bk-white-2))}
  .lib:active,.x:active{transform:translateY(3px);box-shadow:0 1px 0 var(--bk-white-edge)}
  .x{background:linear-gradient(180deg,var(--bk-white-1),var(--bk-white-2));color:var(--bk-ink);border-radius:10px;box-shadow:inset 0 2px 0 var(--bk-hl),0 3px 0 var(--bk-white-edge)}.x:hover{background:linear-gradient(180deg,var(--bk-white-1),var(--bk-white-2))}
  .tabs{background:var(--bk-track);margin:2px 14px 10px;padding:5px;gap:4px;border-radius:18px;border-bottom:0;box-shadow:inset 0 4px 8px rgba(34,44,75,.4),0 2px 0 var(--bk-hl)}
  .tabs button{border-radius:13px;border-bottom:0;padding:9px 4px;margin-bottom:0;color:var(--bk-rock-ink);font-weight:700}
  .tabs button:hover{color:var(--bk-ink)}
  .tabs button[aria-selected="true"]{color:#fff;background:linear-gradient(180deg,var(--bk-key-1),var(--bk-key-2));border-bottom:0;transform:translateY(-1px);box-shadow:inset 0 2px 0 rgba(255,255,255,.45),inset 0 -4px 6px rgba(0,15,60,.25),0 5px 0 var(--bk-key-edge),0 8px 10px rgba(9,24,76,.3)}
  .chip,.chip.ok{background:var(--bk-chip-bg);color:var(--bk-chip-ink);font-weight:700;border-radius:8px;box-shadow:inset 0 2px 0 rgba(255,255,255,.7),0 3px 0 var(--bk-chip-edge)}
  .chip.warn{background:var(--bk-next-bg);color:var(--bk-next-ink);box-shadow:inset 0 2px 0 rgba(255,255,255,.7),0 3px 0 var(--bk-next-edge)}
  .chip.bad{background:var(--bk-ready-bg);color:var(--bk-ready-ink);box-shadow:inset 0 2px 0 rgba(255,255,255,.7),0 3px 0 var(--bk-ready-edge)}
  .sec,.k,.sub,.note,.card .m{color:var(--bk-mut)}
  .sec{font-weight:700}
  select{border:0;border-radius:11px;background:var(--bk-field);color:var(--bk-ink);font-weight:600;box-shadow:inset 0 3px 6px var(--bk-field-in),0 2px 0 var(--bk-hl)}
  select:focus,input:focus,textarea:focus{border:0;box-shadow:inset 0 3px 6px var(--bk-field-in),0 0 0 3px var(--bk-key-1)}
  .card{background:var(--bk-card);border:0;border-radius:16px;box-shadow:inset 0 2px 0 var(--bk-hl),0 5px 0 var(--bk-card-edge),0 10px 14px rgba(21,34,76,.12)}
  .card img{background:var(--bk-slot-2)}
  .card .p{color:var(--bk-price);font-weight:800}
  .pill{border:0;background:linear-gradient(180deg,var(--bk-white-1),var(--bk-white-2));color:var(--bk-ink);font-weight:700;box-shadow:inset 0 2px 0 var(--bk-hl),0 3px 0 var(--bk-white-edge)}
  .pill[aria-pressed="true"]{background:linear-gradient(180deg,var(--bk-key-1),var(--bk-key-2));color:#fff;box-shadow:inset 0 2px 0 rgba(255,255,255,.45),0 3px 0 var(--bk-key-edge)}
  .desc{background:var(--bk-field);border:0;color:var(--bk-ink);box-shadow:inset 0 3px 6px var(--bk-field-in)}
  .go{background:linear-gradient(180deg,var(--bk-key-1),var(--bk-key-2));color:#fff;border-radius:15px;font-weight:800;box-shadow:inset 0 2px 0 rgba(255,255,255,.45),inset 0 -6px 8px rgba(0,15,60,.25),0 6px 0 var(--bk-key-edge),0 12px 16px rgba(9,24,76,.36)}.go:hover{background:linear-gradient(180deg,var(--bk-key-1),var(--bk-key-2));filter:brightness(1.07)}
  .go:active{transform:translateY(5px);box-shadow:inset 0 2px 0 rgba(255,255,255,.35),0 1px 0 var(--bk-key-edge)}
  .go.green{background:linear-gradient(180deg,var(--bk-key-2),var(--bk-key-edge));box-shadow:inset 0 2px 0 rgba(255,255,255,.4),inset 0 -6px 8px rgba(0,15,60,.28),0 6px 0 #0A1F63,0 12px 16px rgba(9,24,76,.36)}.go.green:hover{background:linear-gradient(180deg,var(--bk-key-2),var(--bk-key-edge));filter:brightness(1.1)}
  .btn{border:0;background:linear-gradient(180deg,var(--bk-white-1),var(--bk-white-2));color:var(--bk-ink);box-shadow:inset 0 2px 0 var(--bk-hl),0 4px 0 var(--bk-white-edge)}.btn:hover{background:linear-gradient(180deg,var(--bk-white-1),var(--bk-white-2))}.btn.danger{color:var(--bkx-bad)}
  ul{border:0;background:var(--bk-card);box-shadow:inset 0 2px 0 var(--bk-hl),0 4px 0 var(--bk-card-edge)}
  li{border-bottom-color:var(--bk-track)}
  .ok .ic{background:var(--bk-chip-bg);color:var(--bkx-ok)}.bad .ic{background:var(--bk-ready-bg);color:var(--bkx-bad)}.skip .ic{background:var(--bk-track);color:var(--bk-mut)}
  .num{background:var(--bk-chip-bg);color:var(--bk-chip-ink);box-shadow:inset 0 2px 0 rgba(255,255,255,.7),0 3px 0 var(--bk-chip-edge)}
  .cp{border:0;background:linear-gradient(180deg,var(--bk-white-1),var(--bk-white-2));color:var(--bk-price);box-shadow:inset 0 2px 0 var(--bk-hl),0 3px 0 var(--bk-white-edge)}
  .prog{background:var(--bk-led-off);box-shadow:inset 0 2px 4px rgba(0,0,0,.6)}
  .prog i{background:linear-gradient(90deg,#99AFF9,#2653E4);box-shadow:0 0 8px rgba(96,129,234,.8)}
  .warn{background:linear-gradient(180deg,#FEF0B0,#FDE68A);border:0;color:#78350F;font-weight:700;box-shadow:inset 0 2px 0 rgba(255,255,255,.8),0 4px 0 #D9B545}
  .done{background:var(--bk-chip-bg);border:0;color:var(--bk-chip-ink);font-weight:700;box-shadow:inset 0 2px 0 rgba(255,255,255,.7),0 4px 0 var(--bk-chip-edge)}
  .err{background:var(--bk-ready-bg);color:var(--bk-ready-ink);font-weight:700}
  .foot{border-top:0;color:var(--bk-mut)}
  .foot a{color:var(--bk-price)}
  .guide{background:transparent}
  .guide ol{color:var(--bk-ink)}
  kbd{background:var(--bk-field);color:var(--bk-ink);border:0;border-bottom:2px solid var(--bk-card-edge);box-shadow:inset 0 2px 3px var(--bk-field-in)}
  .hd{cursor:grab;user-select:none;-webkit-user-select:none}.hd button{cursor:pointer}.fab{cursor:pointer}
  `;

  function el(tag, attrs, text) {
    const e = document.createElement(tag);
    Object.keys(attrs || {}).forEach((k) => (k === "class" ? (e.className = attrs[k]) : e.setAttribute(k, attrs[k])));
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function page() {
    if (/\/marketplace\/create(\/|$)/.test(location.pathname)) return "create";
    if (/\/marketplace\/you(\/|$)/.test(location.pathname)) return "selling";
    if (/\/marketplace(\/|$)/.test(location.pathname)) return "market";
    return "";
  }

  function mount() {
    if (host) return;
    host = el("div", { id: "mm-listing-helper" });
    root = host.attachShadow({ mode: "closed" });
    const st = el("style");
    st.textContent = CSS;
    root.appendChild(st);
    const fab = el("button", { class: "fab", title: "Listing Helper (Alt+Shift+M)" });
    fab.appendChild(el("img", { src: chrome.runtime.getURL("icons/icon48.png"), alt: "" }));
    fab.appendChild(document.createTextNode(page() === "selling" ? "Renew & tasks" : "Listing Helper"));
    fab.addEventListener("click", () => togglePanel());
    root.appendChild(fab);
    fab.setAttribute("aria-label", fab.textContent);
    try {
      chrome.storage.local.get(["mmPosListing"], (s) => {
        if (s && s.mmPosListing) lpos = Object.assign({ fab: null, panel: null }, s.mmPosListing);
        lpos.fab = null; // 6.9.0: an old dropped place of the button is not used any more
        placeFab();
        placePanel();
      });
    } catch (e) {
      /* extension reloaded */
    }
    document.documentElement.appendChild(host);
    // a tab opened by "Open all in tabs": show and fill its own ad
    if (page() === "create")
      (async () => {
        for (let i = 0; i < 4; i++) {
          const m = await ask({ type: "mySlot" });
          if (m && m.ok && m.slot !== null && m.slot !== undefined) return m;
          await sleep(800);
        }
        return null;
      })().then(async (m) => {
        if (!m || !m.ok || m.slot === null || m.slot === undefined || !root) return;
        tabSlot = m.slot;
        tab = "batch";
        chrome.storage.local.set({ mmGuideSeen: true });
        await waitForForm(30000);
        await togglePanel(true);
        const b = root && root.querySelector("[data-act=fill-slot]");
        if (b && !b.disabled) b.click();
      }).catch((e) => console.error("Listing Helper:", e));
    // resume a batch that was waiting for the next listing page
    chrome.storage.local.get(["mmAutoNext"], (s) => {
      if (s.mmAutoNext && page() === "create" && Date.now() - s.mmAutoNext < 120000) {
        chrome.storage.local.remove("mmAutoNext");
        tab = "batch";
        togglePanel(true).then(() => setTimeout(() => {
          const b = root && root.querySelector("[data-act=fill-slot]");
          if (b) b.click();
        }, 2500));
      }
    });
  }
  function unmount() {
    if (host) host.remove();
    host = null;
    root = null;
  }

  async function togglePanel(forceOpen) {
    const old = root.querySelector(".panel");
    if (old && !forceOpen) return old.remove();
    if (old) old.remove();
    const p = el("div", { class: "panel", role: "dialog", "aria-label": "Listing Helper" });
    const hd = el("div", { class: "hd", title: "Drag to move it to the side. Double-click to put it back." });
    hd.addEventListener("dblclick", (e) => {
      if (!(e.target.closest && e.target.closest("button"))) putBack();
    });
    hd.appendChild(el("img", { src: chrome.runtime.getURL("icons/icon48.png"), alt: "" }));
    const t = el("div");
    t.appendChild(el("b", {}, "Listing Helper"));
    t.appendChild(el("small", {}, "Marketplace Monitor by Hamid"));
    hd.appendChild(t);
    const lb = el("button", { class: "lib", title: "Add and edit ads, batches, locations" }, "Ads Library");
    lb.onclick = () => openLibrary();
    hd.appendChild(lb);
    const x = el("button", { class: "x", title: "Close (Esc)", "aria-label": "Close" }, "\u00d7");
    x.onclick = () => {
      chrome.storage.local.set({ mmGuideSeen: true });
      p.remove();
    };
    hd.appendChild(x);
    p.appendChild(hd);
    const tabs = el("div", { class: "tabs", role: "tablist" });
    [["batch", "Post ads"], ["today", "Today"], ["renew", "Renew"], ["score", "My score"]].forEach((tb) => {
      const b = el("button", { role: "tab", "aria-selected": String(tab === tb[0]) }, tb[1]);
      b.onclick = () => {
        tab = tb[0];
        tabs.querySelectorAll("button").forEach((y) => y.setAttribute("aria-selected", String(y === b)));
        paint(body);
      };
      tabs.appendChild(b);
    });
    p.appendChild(tabs);
    const body = el("div", { class: "body" });
    p.appendChild(body);
    const foot = el("div", { class: "foot" });
    foot.appendChild(document.createTextNode("You press Publish / Renew yourself  \u00b7  "));
    const wa = el("a", { href: "https://wa.me/923126293929", target: "_blank", rel: "noopener" }, "WhatsApp Hamid 0312-6293929");
    foot.appendChild(wa);
    foot.appendChild(el("br"));
    foot.appendChild(el("span", {}, "Shortcuts: Alt+Shift+M panel \u00b7 Alt+Shift+F fill \u00b7 Alt+Shift+N next \u00b7 Alt+Shift+S skip \u00b7 Enter renew \u00b7 Esc close"));
    p.appendChild(foot);
    root.appendChild(p);
    placePanel();
    dragify(hd, p, window.innerHeight - 24, null, (pos) => {
      if (!pos) return;
      lpos.panel = pos;
      saveL();
    }, false);
    await paint(body);
    chrome.storage.local.get(["mmGuideSeen"], (s) => {
      if (!s.mmGuideSeen) showGuide(p);
    });
  }

  function showGuide(p) {
    const g = el("div", { class: "guide" });
    g.appendChild(el("h3", {}, "Welcome to the Listing Helper"));
    const body = p.querySelector(".body");
    const tabsEl = p.querySelector(".tabs");
    const ol = el("ol");
    [
      "Ads Library (button at the top): choose the photos, write the titles line by line and the first price. Use Backup there to copy them to your other profiles.",
      "Post ads: choose your ads and press Start. Each ad is filled for you - check it and press Publish yourself, then the next one fills by itself.",
      "Today: see every ad this ID posted today, with times.",
      "Renew: open your Selling page and renew your ads one by one. My score: your rating, rank and attendance today."
    ].forEach((s) => ol.appendChild(el("li", {}, s)));
    g.appendChild(ol);
    const b = el("button", { class: "go" }, "Got it - start");
    b.onclick = () => {
      chrome.storage.local.set({ mmGuideSeen: true });
      g.remove();
      if (body) body.style.display = "";
      if (tabsEl) tabsEl.style.display = "";
    };
    g.appendChild(b);
    // show the guide instead of the tabs until "Got it" is pressed (it can never be cut off)
    if (body) body.style.display = "none";
    if (tabsEl) tabsEl.style.display = "none";
    p.insertBefore(g, p.querySelector(".foot"));
  }

  function resultList(res) {
    const list = el("ul");
    let bad = 0;
    res.forEach((r) => {
      const cls = r.ok === true ? "ok" : r.ok === null ? "skip" : "bad";
      if (r.ok === false) bad++;
      const li = el("li", { class: cls });
      li.appendChild(el("span", { class: "ic" }, r.ok === true ? "\u2713" : r.ok === null ? "\u2013" : "!"));
      li.appendChild(el("span", { class: "n" }, r.name + (r.ok === false ? " - fill by hand" : "")));
      if (r.ok === false && r.copy) {
        const c = el("button", { class: "cp" }, "Copy");
        c.onclick = () => {
          copyText(r.copy);
          c.textContent = "Copied";
        };
        li.appendChild(c);
      }
      list.appendChild(li);
    });
    const done = el("div", { class: "done" }, bad ? "Almost done: fix the " + bad + " item(s) marked !, check the form, then press Publish." : "All filled. Check the form once, then press Publish.");
    return [list, done];
  }

  async function paint(body) {
    body.textContent = "Loading...";
    if (tab === "fill") return paintFill(body);
    if (tab === "batch") return paintBatch(body);
    if (tab === "today") return paintToday(body);
    if (tab === "score") return paintScore(body);
    return paintRenew(body);
  }

  // ----- My score: this laptop's rating, rank and attendance (from the dashboard) -----
  async function paintScore(body) {
    const r = await ask({ type: "myscore" });
    body.textContent = "";
    if (!r || !r.ok) return body.appendChild(el("div", { class: "err" }, (r && r.error) || "The dashboard could not be reached. The main laptop must be on."));
    const t = r.today.score, m = r.month.score, a = r.attendance;
    const grade = (sc) => (sc === null || sc === undefined ? "No data yet" : sc >= 85 ? "Excellent" : sc >= 70 ? "Good" : sc >= 50 ? "Average" : "Weak");
    const stars = (sc) => {
      const n = sc === null || sc === undefined ? 0 : Math.max(1, Math.min(5, Math.round(sc / 20)));
      return "\u2605".repeat(n) + "\u2606".repeat(5 - n);
    };
    const head = el("div", { class: "bar" });
    const left = el("div");
    left.appendChild(el("div", { class: "big" }, t.score === null ? "-" : String(t.score)));
    left.appendChild(el("span", { class: "sub" }, (r.employee ? r.employee + " \u00b7 " : "") + r.laptopName + " \u00b7 today"));
    head.appendChild(left);
    head.appendChild(el("span", { class: "chip" + (t.score !== null && t.score >= 70 ? " ok" : " warn") }, stars(t.score) + "  " + grade(t.score)));
    body.appendChild(head);
    if (r.today.rank) body.appendChild(el("div", { class: "note" }, "Rank today: " + r.today.rank + " of " + r.today.of + (r.today.rank === 1 ? "  \u2014 best of the team!" : "")));
    const fmt = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "-");
    const mins = (x) => (x === null || x === undefined ? "-" : x < 1 ? "under 1 min" : Math.round(x) + " min");
    const rows = [
      ["Ads today", (t.target ? t.ads + " / " + t.target : String(t.ads)) + (t.adsSc === null ? "" : "  (" + t.adsSc + ")")],
      ["Reply speed", t.avg === null ? (t.msgs ? "no reply seen" : "no messages yet") : "avg " + mins(t.avg) + "  (" + t.repSc + ")"],
      ["Activity", t.actOf ? t.actN + " of " + t.actOf + " IDs active  (" + t.actSc + ")" : "-"],
      ["Attendance", a.leave ? "On leave today" : a.first ? "Started " + fmt(a.first) + (a.late ? " \u00b7 late " + a.lateMin + " min" : " \u00b7 on time") + " (duty " + a.dutyStart + ")" : "Not started yet (duty " + a.dutyStart + ")"],
      ["Worked today", a.workedMin ? Math.floor(a.workedMin / 60) + " h " + (a.workedMin % 60) + " min \u00b7 last " + fmt(a.last) : "-"],
      ["Orders today", String(t.orders || 0)],
      ["This month", (m.score === null ? "-" : m.score + "/100 " + grade(m.score)) + (r.month.rank ? " \u00b7 rank " + r.month.rank + " of " + r.month.of : "")]
    ];
    const ul = el("ul");
    rows.forEach((x) => {
      const li = el("li");
      li.appendChild(el("span", { class: "k" }, x[0]));
      li.appendChild(el("span", {}, x[1]));
      ul.appendChild(li);
    });
    body.appendChild(ul);
    body.appendChild(el("div", { class: "note" }, "Score = ads 35% + reply speed 30% + activity 20% + attendance 15%. Updates every minute."));
  }

  // ----- Fill (single ad from the library) -----
  async function paintFill(body) {
    data = await ask({ type: "ads" });
    body.textContent = "";
    if (!data || !data.ok) return body.appendChild(el("div", { class: "err" }, (data && data.error) || "Could not load the Ads Library. Reload this page (F5)."));
    if (page() !== "create") {
      body.appendChild(el("div", { class: "note" }, "Open Marketplace > Create new listing > Item for sale, then press Fill."));
      const b = el("button", { class: "go" }, "Open Create listing");
      b.onclick = () => (location.href = "https://www.facebook.com/marketplace/create/item");
      body.appendChild(b);
      return;
    }
    if (!data.idNo) return idSetup(body, () => paint(body));
    if (!data.ads.length) return libraryEmpty(body, "Your Ads Library is empty. Open it, press + New ad and add your title, description, price and photos.", "ads");
    const over = data.todayForMe >= data.limit || data.fbLimit;
    const bar = el("div", { class: "bar" });
    bar.appendChild(el("span", { class: "chip" + (over ? " warn" : " ok") }, (data.newDay ? "New ID: today " : "Today on this ID: ") + data.todayForMe + " / " + data.limit));
    if (data.newDay) bar.appendChild(el("span", { class: "chip" }, "New ID - day " + data.newDay + " of " + data.newDays));
    body.appendChild(bar);
    if (data.fbLimit) body.appendChild(el("div", { class: "warn" }, "Facebook said \"You've reached your limit\" on this ID today. Stop posting from this ID until tomorrow."));
    else if (over && data.newDay) body.appendChild(el("div", { class: "warn" }, "New ID: only " + data.limit + " ad a day for the first " + data.newDays + " days. Today's ad is done - use another ID."));
    else if (over) body.appendChild(el("div", { class: "warn" }, "This ID reached its daily number. Posting a lot from one ID is risky - consider another ID."));

    body.appendChild(el("div", { class: "sec" }, "1. Ad"));
    const adSel = el("select", { "aria-label": "Ad" });
    data.ads.forEach((a) => adSel.appendChild(el("option", { value: a.id }, a.name + "  -  " + gbp(a.price))));
    body.appendChild(adSel);
    const card = el("div", { class: "card" });
    const img = el("img", { alt: "" });
    const info = el("div");
    const ct = el("div", { class: "t" });
    const cpx = el("div", { class: "p" });
    const cm = el("div", { class: "m" });
    info.appendChild(ct);
    info.appendChild(cpx);
    info.appendChild(cm);
    card.appendChild(img);
    card.appendChild(info);
    body.appendChild(card);
    body.appendChild(el("div", { class: "sec" }, "2. Title and location"));
    const g = el("div", { class: "grid2" });
    const verSel = el("select", { "aria-label": "Title" });
    const locSel = el("select", { "aria-label": "Location" });
    g.appendChild(verSel);
    g.appendChild(locSel);
    body.appendChild(g);
    const warnBox = el("div");
    body.appendChild(warnBox);
    body.appendChild(el("div", { class: "sec" }, "3. Meetup preferences"));
    const pills = el("div", { class: "pills" });
    const meet = {};
    MEETUPS.forEach((mu) => {
      const b = el("button", { class: "pill", type: "button", "aria-pressed": "false" });
      b.appendChild(el("span", { class: "d" }));
      b.appendChild(document.createTextNode(mu[1]));
      b.dataset.k = mu[0];
      b.onclick = () => {
        meet[mu[0]] = !meet[mu[0]];
        b.setAttribute("aria-pressed", String(meet[mu[0]]));
      };
      pills.appendChild(b);
    });
    body.appendChild(pills);
    body.appendChild(el("div", { class: "sec" }, "Description"));
    const desc = el("div", { class: "desc" });
    body.appendChild(desc);
    const go = el("button", { class: "go", "data-act": "fill" }, "Fill the form");
    body.appendChild(go);
    const out = el("div");
    body.appendChild(out);

    const cur = () => data.ads.find((a) => String(a.id) === adSel.value);
    const descFor = (ad, vi, loc) => {
      const v = ad.versions[vi] || ad.versions[0];
      const tpl = clean(v.description) ? v.description : data.template;
      return renderTpl(tpl, { brand: ad.brand, kva: ad.kva, fuel: ad.fuel, warranty: ad.warranty, price: gbp(ad.price).slice(1), location: loc, name: ad.name });
    };
    function paintText() {
      const ad = cur();
      const vi = Number(verSel.value) || 0;
      const v = ad.versions[vi] || ad.versions[0];
      ct.textContent = v.title;
      const text = descFor(ad, vi, locSel.value);
      desc.textContent = text || "(empty)";
      cm.textContent = [ad.condition, locSel.value].filter(Boolean).join("  \u00b7  ");
      warnBox.textContent = "";
      const dup = (ad.duplicateVersions || []).indexOf(vi) !== -1;
      const w = titleWarnings(v.title, text);
      if (dup) warnBox.appendChild(el("div", { class: "warn" }, "Duplicate: this ID already posted this title in the last " + (data.dupDays || 14) + " days. Choose another title or ad."));
      if (w.length) warnBox.appendChild(el("div", { class: "warn" }, "Check before publishing: " + w.join(", ") + "."));
      go.disabled = dup;
    }
    function refresh() {
      const ad = cur();
      verSel.textContent = "";
      ad.versions.forEach((v, i) => verSel.appendChild(el("option", { value: i }, "Title " + (i + 1) + ((ad.duplicateVersions || []).indexOf(i) !== -1 ? " (posted)" : "") + ": " + v.title)));
      const firstFree = ad.versions.findIndex((v, i) => (ad.duplicateVersions || []).indexOf(i) === -1);
      if (firstFree > 0) verSel.value = String(firstFree);
      locSel.textContent = "";
      const mine = data.myLocations || [];
      const all = Array.from(new Set([ad.suggestedLocation].filter(Boolean).concat(mine, ad.locations || [], data.locations || [])));
      all.forEach((l) => locSel.appendChild(el("option", { value: l }, l + (l === ad.suggestedLocation ? "  (next)" : ""))));
      if (!all.length) locSel.appendChild(el("option", { value: "" }, "(no locations set)"));
      cpx.textContent = gbp(ad.price) + "  \u00b7  " + ad.photos.length + " photo" + (ad.photos.length === 1 ? "" : "s");
      const am = ad.meetup || {};
      pills.querySelectorAll(".pill").forEach((b) => {
        meet[b.dataset.k] = !!am[b.dataset.k];
        b.setAttribute("aria-pressed", String(meet[b.dataset.k]));
      });
      img.removeAttribute("src");
      if (ad.photos.length) ask({ type: "adPhoto", id: ad.photos[0] }).then((r) => r && r.ok && (img.src = r.dataUrl));
      paintText();
    }
    adSel.onchange = refresh;
    verSel.onchange = paintText;
    locSel.onchange = paintText;
    refresh();
    go.onclick = async () => {
      const ad = cur();
      const vi = Number(verSel.value) || 0;
      const v = ad.versions[vi] || ad.versions[0];
      go.disabled = true;
      go.textContent = "Filling...";
      out.textContent = "";
      const res = await fillForm({ photos: ad.photos, title: v.title, price: ad.price, category: ad.category || "Tools", condition: ad.condition || "New", description: descFor(ad, vi, locSel.value), location: locSel.value, meetup: Object.assign({}, meet) });
      resultList(res).forEach((n) => out.appendChild(n));
      if (locSel.value) ext("POST", "/api/ext/useloc", { location: locSel.value });
      filled = { kind: "ad", adId: ad.id, version: vi, location: locSel.value, at: Date.now() };
      go.disabled = false;
      go.textContent = "Fill again";
    };
  }

  // ----- Post ads -----
  // Two ways: "Open all in tabs" (one Create listing tab per ad, each filled with its own ad)
  // or one by one in this tab. You always press Publish yourself.
  let tabSlot = null; // this tab's ad number when it was opened by "Open all in tabs"
  let lastFillBad = false;
  let retryParts = null; // parts to try once more when you open the tab (never the whole form)
  function slotCard(body, s, label) {
    body.appendChild(el("div", { class: "sec" }, label));
    const card = el("div", { class: "card" });
    const img = el("img", { alt: "" });
    if (s.photo) ask({ type: "adPhoto", id: s.photo }).then((x) => x && x.ok && (img.src = x.dataUrl));
    const info = el("div");
    info.appendChild(el("div", { class: "t" }, s.title));
    info.appendChild(el("div", { class: "p" }, gbp(s.price)));
    info.appendChild(el("div", { class: "m" }, s.location || "(no location)"));
    card.appendChild(img);
    card.appendChild(info);
    body.appendChild(card);
  }
  function slotText(run, s, r) {
    const tpl = clean(s.description) ? s.description : run.batch.descriptionTemplate || r.template || "";
    return renderTpl(tpl, { price: gbp(s.price).slice(1), location: s.location, name: run.batch.name, brand: "", kva: "", fuel: "", warranty: "" });
  }
  function fillButton(body, run, r, slot, out) {
    const s = run.batch.slots[slot];
    const text = slotText(run, s, r);
    const go = el("button", { class: "go", "data-act": "fill-slot" }, "Fill ad " + (slot + 1));
    go.disabled = page() !== "create";
    go.onclick = async () => {
      const only = go.dataset.only ? go.dataset.only.split(",") : null;
      delete go.dataset.only;
      go.disabled = true;
      go.textContent = "Filling...";
      out.textContent = "";
      const res = await fillForm({ photos: s.photo ? [s.photo] : [], title: s.title, price: s.price, category: run.batch.category || "Tools", condition: run.batch.condition || "New", description: text, location: s.location, meetup: run.batch.meetup || {} }, only);
      const bad = failedParts(res);
      lastFillBad = !only && bad.length > 0; // only the first fill may be retried, once
      retryParts = lastFillBad ? bad : null;
      resultList(res).forEach((n) => out.appendChild(n));
      if (s.location) ext("POST", "/api/ext/useloc", { location: s.location }); // not offered again until all others were used
      filled = { kind: "slot", slot: slot, location: s.location, at: Date.now() };
      go.textContent = "Fill again";
      go.disabled = false;
    };
    return go;
  }
  function checkFormButton() {
    const b = el("button", { class: "btn", style: "width:100%;margin-top:8px" }, "Check form (copy for support)");
    b.onclick = () => {
      const t = formReport();
      copyText(t);
      b.textContent = "Copied - paste it to Claude / Hamid";
      setTimeout(() => (b.textContent = "Check form (copy for support)"), 4000);
    };
    return b;
  }
  async function paintBatch(body) {
    const r = await ext("GET", "/api/ext/batch");
    body.textContent = "";
    if (!r || !r.ok) return body.appendChild(el("div", { class: "err" }, (r && r.error) || "Could not load the Ads Library. Reload this page (F5)."));
    const run = r.run;
    if (!run) {
      tabSlot = null;
      if (!r.idNo) return idSetup(body, () => paint(body));
      if (!r.batches.length) return libraryEmpty(body, "No ads yet. Open the Ads Library > + New ads: choose the photos, write the titles line by line and the first price.", "ads");
      const td = await ext("GET", "/api/ext/today");
      if (td && td.ok) {
        const bar = el("div", { class: "bar" });
        bar.appendChild(el("span", { class: "chip" + (td.todayForMe >= td.limit || td.fbLimit ? " warn" : " ok") }, (td.newDay ? "New ID: today " : "Today on this ID: ") + td.todayForMe + " / " + td.limit));
        if (td.newDay) bar.appendChild(el("span", { class: "chip" }, "Day " + td.newDay + " of " + td.newDays));
        body.appendChild(bar);
        if (td.fbLimit) body.appendChild(el("div", { class: "warn" }, "Facebook said \"You've reached your limit\" on this ID today. Stop posting from this ID until tomorrow."));
        else if (td.newDay && td.todayForMe >= td.limit) body.appendChild(el("div", { class: "warn" }, "New ID: only " + td.limit + " ad a day for the first " + td.newDays + " days. Today's ad is done - use another ID."));
        else if (td.newDay) body.appendChild(el("div", { class: "note" }, "New ID: post only " + td.limit + " ad today (day " + td.newDay + " of " + td.newDays + ")."));
      }
      body.appendChild(el("div", { class: "sec" }, "Choose your ads"));
      const sel = el("select", { "aria-label": "Ads" });
      r.batches.forEach((b) => sel.appendChild(el("option", { value: b.id }, b.name + "  (" + b.count + " ads)")));
      body.appendChild(sel);
      body.appendChild(el("div", { class: "note" }, "Every ad gets its own photo, title, price and location. You check each one and press Publish yourself."));
      const tabsBtn = el("button", { class: "go" }, "Open all in tabs (one tab per ad)");
      tabsBtn.onclick = async () => {
        tabsBtn.disabled = true;
        tabsBtn.textContent = "Opening tabs...";
        const s = await ask({ type: "openTabs", batchId: Number(sel.value) });
        if (!s || !s.ok) {
          tabsBtn.disabled = false;
          tabsBtn.textContent = "Open all in tabs (one tab per ad)";
          return body.appendChild(el("div", { class: "err" }, (s && s.error) || "Could not open the tabs."));
        }
        paint(body);
      };
      body.appendChild(tabsBtn);
      const one = el("button", { class: "btn", style: "width:100%;margin-top:8px" }, "One by one in this tab");
      one.onclick = async () => {
        one.disabled = true;
        const s = await ext("POST", "/api/ext/batch/start", { batchId: Number(sel.value), mode: "one" });
        if (!s || !s.ok) {
          one.disabled = false;
          return body.appendChild(el("div", { class: "err" }, (s && s.error) || "Could not start."));
        }
        if (page() !== "create") {
          chrome.storage.local.set({ mmAutoNext: Date.now() });
          location.href = "https://www.facebook.com/marketplace/create/item";
          return;
        }
        paint(body);
      };
      body.appendChild(one);
      if (page() === "create") body.appendChild(checkFormButton());
      return;
    }
    const slots = run.batch.slots;
    const posted = run.results.filter((x) => x && x.status === "posted").length;
    const doneN = run.results.filter(Boolean).length;
    const bar = el("div", { class: "bar" });
    bar.appendChild(el("b", {}, run.batch.name));
    bar.appendChild(el("span", { class: "chip" }, doneN + " / " + slots.length + " done"));
    body.appendChild(bar);
    const pg = el("div", { class: "prog" });
    const fillBar = el("i");
    fillBar.style.width = Math.round((doneN / slots.length) * 100) + "%";
    pg.appendChild(fillBar);
    body.appendChild(pg);

    // This tab belongs to one ad of "Open all in tabs"
    if (tabSlot !== null && run.mode === "tabs" && slots[tabSlot]) {
      const s = slots[tabSlot];
      const res = run.results[tabSlot];
      slotCard(body, s, "This tab: ad " + (tabSlot + 1) + " of " + slots.length);
      if (res && res.status === "posted") {
        body.appendChild(el("div", { class: "done" }, "Ad " + (tabSlot + 1) + " is posted. You can close this tab."));
        return;
      }
      if (res && res.status === "skipped") {
        body.appendChild(el("div", { class: "note" }, "Ad " + (tabSlot + 1) + " was skipped. You can close this tab."));
        return;
      }
      const w = titleWarnings(s.title, slotText(run, s, r));
      if (s.duplicate) body.appendChild(el("div", { class: "warn" }, "Duplicate: this ID already posted this title recently. Better skip it."));
      if (w.length) body.appendChild(el("div", { class: "warn" }, "Check before publishing: " + w.join(", ") + "."));
      const out = el("div");
      body.appendChild(fillButton(body, run, r, tabSlot, out));
      body.appendChild(out);
      const row = el("div", { class: "row2" });
      const skip = el("button", { class: "btn", "data-act": "skip" }, "Skip this ad");
      skip.onclick = async () => {
        await ext("POST", "/api/ext/batch/step", { action: "skip", slot: tabSlot });
        filled = null;
        paint(body);
      };
      row.appendChild(skip);
      body.appendChild(row);
      body.appendChild(checkFormButton());
      body.appendChild(el("div", { class: "note" }, "Check the form, then press Facebook's Publish. It is counted automatically."));
      return;
    }

    // Overview (the tab you started from, or any other page)
    if (run.mode === "tabs") {
      body.appendChild(el("div", { class: "sec" }, slots.length + " tabs were opened - one per ad"));
      const ul = el("ul");
      slots.forEach((s, i) => {
        const res = run.results[i];
        const li = el("li", { class: res && res.status === "posted" ? "ok" : res ? "skip" : "" });
        li.appendChild(el("span", { class: "num" }, String(i + 1)));
        const n = el("span", { class: "n" });
        n.appendChild(el("b", {}, s.title));
        n.appendChild(el("span", { class: "sub" }, gbp(s.price) + "  \u00b7  " + (s.location || "") + "  \u00b7  " + (res ? (res.status === "posted" ? "posted " + fmtTimes(res.ts) : "skipped") : "waiting for Publish")));
        li.appendChild(n);
        ul.appendChild(li);
      });
      body.appendChild(ul);
      if (doneN >= slots.length) body.appendChild(el("div", { class: "done" }, "All done. " + posted + " ads posted on this ID."));
      const fin = el("button", { class: doneN >= slots.length ? "go" : "btn", style: doneN >= slots.length ? "" : "width:100%;margin-top:10px" }, doneN >= slots.length ? "Finish" : "Stop / finish now");
      fin.onclick = async () => {
        if (doneN < slots.length && !confirm("Stop now? Ads that are not published yet will not be counted.")) return;
        await ext("POST", "/api/ext/batch/stop", {});
        paint(body);
      };
      body.appendChild(fin);
      const rf = el("button", { class: "btn", style: "width:100%;margin-top:8px" }, "Refresh");
      rf.onclick = () => paint(body);
      body.appendChild(rf);
      return;
    }

    // One by one in this tab
    if (run.index >= slots.length) {
      body.appendChild(el("div", { class: "done" }, "All done. " + posted + " ads posted on this ID."));
      const close = el("button", { class: "go" }, "Finish");
      close.onclick = async () => {
        await ext("POST", "/api/ext/batch/stop", {});
        paint(body);
      };
      body.appendChild(close);
      return;
    }
    const s = slots[run.index];
    slotCard(body, s, "Ad " + (run.index + 1) + " of " + slots.length);
    const w = titleWarnings(s.title, slotText(run, s, r));
    if (s.duplicate) body.appendChild(el("div", { class: "warn" }, "Duplicate: this ID already posted this title recently. Press Skip."));
    if (w.length) body.appendChild(el("div", { class: "warn" }, "Check before publishing: " + w.join(", ") + "."));
    const out = el("div");
    body.appendChild(fillButton(body, run, r, run.index, out));
    if (page() !== "create") body.appendChild(el("div", { class: "note" }, "Open Create listing to fill this ad."));
    body.appendChild(out);
    const row = el("div", { class: "row2" });
    const next = el("button", { class: "btn", "data-act": "next" }, "Published - next ad \u2192");
    next.onclick = async () => {
      const fresh = await ext("GET", "/api/ext/batch");
      const already = fresh && fresh.run && fresh.run.results && fresh.run.results[run.index];
      if (!already) await ext("POST", "/api/ext/batch/step", { action: "posted", slot: run.index });
      filled = null;
      chrome.storage.local.set({ mmAutoNext: Date.now() });
      location.href = "https://www.facebook.com/marketplace/create/item";
    };
    const skip = el("button", { class: "btn", "data-act": "skip" }, "Skip");
    skip.onclick = async () => {
      await ext("POST", "/api/ext/batch/step", { action: "skip", slot: run.index });
      filled = null;
      paint(body);
    };
    const stop = el("button", { class: "btn danger" }, "Stop");
    stop.onclick = async () => {
      await ext("POST", "/api/ext/batch/stop", {});
      paint(body);
    };
    row.appendChild(next);
    row.appendChild(skip);
    row.appendChild(stop);
    body.appendChild(row);
    if (page() === "create") body.appendChild(checkFormButton());
    body.appendChild(el("div", { class: "note" }, "After you press Facebook's Publish, the post is counted automatically. If it stops (laptop off, internet down), it continues here from ad " + (run.index + 1) + "."));
  }

  // ----- Today -----
  async function paintToday(body) {
    const r = await ext("GET", "/api/ext/today");
    body.textContent = "";
    if (!r || !r.ok) return body.appendChild(el("div", { class: "err" }, (r && r.error) || "Could not load the Ads Library. Reload this page (F5)."));
    const head = el("div", { class: "bar" });
    const left = el("div");
    left.appendChild(el("div", { class: "big" }, String(r.todayForMe)));
    left.appendChild(el("span", { class: "sub" }, "ads today on this ID (" + (r.profile ? r.profile.name : "this profile") + ")"));
    head.appendChild(left);
    head.appendChild(el("span", { class: "chip" + (r.todayForMe >= r.limit || r.fbLimit ? " warn" : " ok") }, (r.newDay ? "New ID " : "") + "limit " + r.limit + "/day"));
    body.appendChild(head);
    if (r.newDay) body.appendChild(el("div", { class: r.todayForMe >= r.limit ? "warn" : "note" }, "New ID - day " + r.newDay + " of " + r.newDays + ": today " + Math.min(r.todayForMe, 99) + "/" + r.limit + ". From day " + (r.newDays + 1) + " the normal daily number applies."));
    if (r.fbLimit) body.appendChild(el("div", { class: "warn" }, "Facebook said \"You've reached your limit\" on this ID today. Stop posting from this ID until tomorrow."));
    if (r.nextBetterAt && r.nextBetterAt > Date.now()) body.appendChild(el("div", { class: "warn" }, "Next ad from this ID is better after " + fmtTimes(r.nextBetterAt) + "."));
    const listFor = (items, title) => {
      body.appendChild(el("div", { class: "sec" }, title));
      if (!items.length) return body.appendChild(el("div", { class: "note" }, "Nothing yet today."));
      const ul = el("ul");
      items.forEach((e, i) => {
        const li = el("li");
        li.appendChild(el("span", { class: "num" }, "#" + (i + 1)));
        const n = el("span", { class: "n" });
        n.appendChild(el("b", {}, e.title || e.adName));
        n.appendChild(el("span", { class: "sub" }, fmtTimes(e.ts) + "  \u00b7  " + gbp(e.price) + "  \u00b7  " + (e.location || "") + (title.indexOf("laptop") !== -1 ? "  \u00b7  " + e.profile : "")));
        li.appendChild(n);
        ul.appendChild(li);
      });
      body.appendChild(ul);
    };
    listFor(r.mine, "This ID today");
    if (r.laptop) listFor(r.laptop, "Whole laptop today (" + (r.profile ? r.profile.laptopName : "") + ")");
    const all = el("button", { class: "btn", style: "width:100%;margin-top:12px" }, "See all posted ads");
    all.onclick = () => openLibrary("posted");
    body.appendChild(all);
  }

  // ----- Renew & tasks (on Facebook's Selling page) -----
  function renewButtons() {
    return Array.from(document.querySelectorAll('[role="button"], button')).filter((b) => /^renew( listing)?$/i.test(clean(b.innerText || b.getAttribute("aria-label"))) && (b.offsetParent !== null || b.getClientRects().length));
  }
  function cardOf(btn) {
    let elx = btn;
    for (let i = 0; i < 12 && elx; i++) {
      if (elx.querySelector && elx.querySelector("img") && clean(elx.innerText).length > 20) return elx;
      elx = elx.parentElement;
    }
    return btn.parentElement;
  }
  function titleOf(btn) {
    const c = cardOf(btn);
    const lines = String((c && c.innerText) || "").split("\n").map(clean).filter(Boolean);
    return lines.find((l) => l.length > 6 && !/^(renew|share|mark as|\u00a3|\d)/i.test(l)) || lines[0] || "";
  }
  function highlight(btn) {
    document.querySelectorAll("[data-mm-hl]").forEach((e) => {
      e.style.outline = "";
      e.removeAttribute("data-mm-hl");
    });
    if (!btn) return;
    btn.setAttribute("data-mm-hl", "1");
    btn.style.outline = "4px solid #f59e0b";
    btn.style.outlineOffset = "3px";
    btn.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  let lastStats = 0;
  function readStats() {
    if (Date.now() - lastStats < 10 * 60000) return;
    lastStats = Date.now();
    const items = [];
    const seen = new Set();
    document.querySelectorAll('a[href*="/marketplace/item/"]').forEach((a) => {
      const c = cardOf(a) || a;
      const txt = String(c.innerText || "");
      const lines = txt.split("\n").map(clean).filter(Boolean);
      const title = lines.find((l) => l.length > 6 && !/^(\u00a3|\d)/.test(l)) || "";
      if (!title || seen.has(title)) return;
      seen.add(title);
      const clicks = (txt.match(/([\d,]+)\s+clicks?/i) || [])[1];
      const views = (txt.match(/([\d,]+)\s+views?/i) || [])[1];
      items.push({ title: title, clicks: clicks ? Number(clicks.replace(/,/g, "")) : 0, views: views ? Number(views.replace(/,/g, "")) : 0, renewable: /renew/i.test(txt) });
    });
    if (items.length) ext("POST", "/api/ext/stats", { items: items, renewable: renewButtons().length });
  }
  async function paintRenew(body) {
    body.textContent = "";
    if (page() !== "selling") {
      body.appendChild(el("div", { class: "note" }, "Renew works on your Marketplace Selling page."));
      const b = el("button", { class: "go" }, "Open my Selling page");
      b.onclick = () => (location.href = "https://www.facebook.com/marketplace/you/selling");
      body.appendChild(b);
    } else {
      readStats();
      const list = renewButtons();
      renew.list = list;
      const head = el("div", { class: "bar" });
      const left = el("div");
      left.appendChild(el("div", { class: "big" }, String(list.length)));
      left.appendChild(el("span", { class: "sub" }, "ads can be renewed on this ID"));
      head.appendChild(left);
      if (renew.done) head.appendChild(el("span", { class: "chip ok" }, renew.done + " renewed now"));
      body.appendChild(head);
      if (!list.length) body.appendChild(el("div", { class: "note" }, "No Renew buttons visible. Scroll down to load more listings, then press Refresh."));
      if (list.length) {
        if (renew.i >= list.length) renew.i = 0;
        const cur = list[renew.i];
        renew.on = true;
        highlight(cur);
        body.appendChild(el("div", { class: "sec" }, "Now: " + (renew.i + 1) + " of " + list.length));
        body.appendChild(el("div", { class: "card" }, titleOf(cur)));
        const go = el("button", { class: "go green", "data-act": "renew" }, "Renew this one  (Enter)");
        go.onclick = () => renewCurrent(body);
        body.appendChild(go);
        const row = el("div", { class: "row2" });
        const sk = el("button", { class: "btn" }, "Skip");
        sk.onclick = () => {
          renew.i++;
          paint(body);
        };
        const rf = el("button", { class: "btn" }, "Refresh");
        rf.onclick = () => paint(body);
        row.appendChild(sk);
        row.appendChild(rf);
        body.appendChild(row);
        body.appendChild(el("div", { class: "note" }, "Each press renews only the highlighted ad - one at a time, like clicking it yourself."));
      }
    }
    const t = await ext("GET", "/api/ext/tasks");
    if (t && t.ok && t.soldTasks.length) {
      body.appendChild(el("div", { class: "sec" }, "Mark as sold on Facebook (" + t.soldTasks.length + ")"));
      const ul = el("ul");
      t.soldTasks.forEach((s) => {
        const li = el("li");
        li.appendChild(el("span", { class: "n" }, s.title));
        const f = el("button", { class: "cp" }, "Find");
        f.onclick = () => {
          const want = clean(s.title).toLowerCase();
          const btn = Array.from(document.querySelectorAll('[role="button"], button')).find((b) => /mark as sold/i.test(clean(b.innerText || b.getAttribute("aria-label"))) && clean((cardOf(b) || b).innerText).toLowerCase().indexOf(want.slice(0, 30)) !== -1);
          if (btn) {
            highlight(btn);
            f.textContent = "Highlighted";
          } else f.textContent = "Not on screen";
        };
        const d = el("button", { class: "cp" }, "Done");
        d.onclick = async () => {
          await ext("POST", "/api/ext/soldtask/done", { postId: s.postId });
          li.remove();
        };
        li.appendChild(f);
        li.appendChild(d);
        ul.appendChild(li);
      });
      body.appendChild(ul);
    }
  }
  function renewCurrent(body) {
    const btn = renew.list[renew.i];
    if (!btn) return;
    const title = titleOf(btn);
    btn.click(); // one press = one renew of the highlighted ad
    renew.done++;
    ext("POST", "/api/ext/renewed", { title: title });
    setTimeout(() => paint(body), 1200);
  }

  // Count a single ad (Fill tab) when the human presses Facebook's Publish button.
  document.addEventListener(
    "click",
    (e) => {
      const b = e.target && e.target.closest ? e.target.closest('[role="button"], button') : null;
      if (!b) return;
      const label = clean(b.innerText || b.getAttribute("aria-label"));
      if (/^renew( listing)?$/i.test(label) && !b.hasAttribute("data-mm-hl") && page() === "selling") {
        ext("POST", "/api/ext/renewed", { title: titleOf(b) });
        return;
      }
      if (!filled || Date.now() - filled.at > 30 * 60000) return;
      if (/^publish$/i.test(label)) {
        const f = filled;
        filled = null;
        if (f.kind === "ad") ask({ type: "adPosted", adId: f.adId, version: f.version, location: f.location });
        else if (f.kind === "slot") {
          ext("POST", "/api/ext/batch/step", { action: "posted", slot: f.slot, location: f.location }).then(() => {
            if (tabSlot !== null) ask({ type: "slotDone" });
            else chrome.storage.local.set({ mmAutoNext: Date.now() });
          });
        }
      }
    },
    true
  );

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || tabSlot === null || !lastFillBad || !retryParts || !root) return;
    lastFillBad = false;
    const parts = retryParts.filter((p) => !(p === "location" && locByUser));
    retryParts = null;
    const b = root.querySelector("[data-act=fill-slot]");
    if (parts.length && b && !b.disabled) {
      log("tab opened by you: trying once more: " + parts.join(", "));
      b.dataset.only = parts.join(",");
      b.click();
    }
  });

  // Keyboard shortcuts
  document.addEventListener(
    "keydown",
    (e) => {
      if (!host) return;
      const k = (e.key || "").toLowerCase();
      const panel = root && root.querySelector(".panel");
      if (e.altKey && e.shiftKey && k === "m") {
        e.preventDefault();
        togglePanel();
      } else if (e.altKey && e.shiftKey && k === "f") {
        e.preventDefault();
        const b = panel && (panel.querySelector("[data-act=fill]") || panel.querySelector("[data-act=fill-slot]"));
        if (b && !b.disabled) b.click();
      } else if (e.altKey && e.shiftKey && k === "n") {
        e.preventDefault();
        const b = panel && panel.querySelector("[data-act=next]");
        if (b) b.click();
      } else if (e.altKey && e.shiftKey && k === "s") {
        e.preventDefault();
        const b = panel && panel.querySelector("[data-act=skip]");
        if (b) b.click();
      } else if (k === "escape" && panel) {
        panel.remove();
      } else if (k === "enter" && panel && tab === "renew" && renew.on && page() === "selling") {
        const tag = (document.activeElement && document.activeElement.tagName) || "";
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        e.preventDefault();
        const b = panel.querySelector("[data-act=renew]");
        if (b) b.click();
      }
    },
    true
  );

  // Facebook changes pages without reloading: show the helper on Marketplace pages only.
  let lastPage = "";
  function check() {
    const pg = page();
    if (pg !== lastPage) {
      unmount();
      lastPage = pg;
      if (pg === "selling") tab = "renew";
    }
    if (pg) mount();
    if (pg === "selling") readStats();
  }
  setInterval(check, 1000);
  check();
})();
