// Ads Library page: add / edit ads, batches, locations and settings for this Chrome profile.
(function () {
  const $ = (id) => document.getElementById(id);
  const main = $("main");
  const nav = $("nav");
  let lib = null;
  let mine = [];
  let limInfo = null;
  let profileName = "";
  let section = (location.hash || "#ads").slice(1);
  // "#new" (from the pop-up) opens the ads editor straight away
  function wantNew() {
    if (location.hash !== "#new") return false;
    history.replaceState(null, "", "#ads");
    section = "ads";
    return true;
  }
  const SECTIONS = [
    ["ads", "Ads"],
    ["posted", "Posted"],
    ["locations", "Locations"],
    ["settings", "Settings"],
    ["backup", "Backup"]
  ];
  const CONDITIONS = ["New", "Used - like new", "Used - good", "Used - fair"];
  const MEETUPS = [
    ["doorDropoff", "Door drop-off"],
    ["doorPickup", "Door pickup"],
    ["publicMeetup", "Public meetup"]
  ];

  function el(tag, attrs, text) {
    const e = document.createElement(tag);
    Object.keys(attrs || {}).forEach((k) => {
      if (k === "class") e.className = attrs[k];
      else if (k.indexOf("on") === 0) e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    });
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function add(parent) {
    for (let i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
    return parent;
  }
  function gbp(n) {
    const v = Number(n) || 0;
    return "\u00a3" + (Math.round(v * 100) / 100).toFixed(v % 1 ? 2 : 0).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  function toast(t) {
    const x = el("div", { class: "toast", role: "status" }, t);
    document.body.appendChild(x);
    setTimeout(() => x.remove(), 2600);
  }
  function times(ts) {
    const d = new Date(ts);
    const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    const pk = d.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true });
    let uk = "";
    try {
      uk = d.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Europe/London" });
    } catch (e) {}
    return day + ", " + pk + " PKT" + (uk ? " \u00b7 " + uk + " UK" : "");
  }
  const photoCache = new Map();
  async function photoUrl(id) {
    if (!id) return "";
    if (photoCache.has(id)) return photoCache.get(id);
    const d = await photoGet(id);
    photoCache.set(id, d);
    return d;
  }
  function img(id, alt) {
    const i = el("img", { alt: alt || "" });
    photoUrl(id).then((d) => d && (i.src = d));
    return i;
  }

  // Pictures are made smaller (max 1600 px) so hundreds fit easily.
  function readPhoto(file) {
    return new Promise((resolve, reject) => {
      if (!/^image\//.test(file.type)) return reject(new Error(file.name + " is not a picture"));
      const fr = new FileReader();
      fr.onerror = () => reject(new Error("Could not read " + file.name));
      fr.onload = () => {
        const im = new Image();
        im.onerror = () => reject(new Error("Could not open " + file.name));
        im.onload = () => {
          const max = 1600;
          const s = Math.min(1, max / Math.max(im.width, im.height));
          const c = document.createElement("canvas");
          c.width = Math.round(im.width * s);
          c.height = Math.round(im.height * s);
          const g = c.getContext("2d");
          g.fillStyle = "#fff";
          g.fillRect(0, 0, c.width, c.height);
          g.drawImage(im, 0, 0, c.width, c.height);
          resolve(c.toDataURL("image/jpeg", 0.88));
        };
        im.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }
  async function storePhotos(files) {
    const ids = [];
    for (const f of files) {
      try {
        const d = await readPhoto(f);
        const id = await photoPut(d);
        photoCache.set(id, d);
        ids.push(id);
      } catch (e) {
        toast(e.message);
      }
    }
    return ids;
  }
  function pickFiles(multiple) {
    return new Promise((resolve) => {
      const p = $("filePick");
      p.multiple = !!multiple;
      p.value = "";
      p.onchange = () => resolve(Array.from(p.files || []));
      p.click();
    });
  }
  function dropZone(onFiles, text) {
    const z = el("div", { class: "drop", tabindex: "0", role: "button" }, text);
    z.addEventListener("click", async () => onFiles(await pickFiles(true)));
    z.addEventListener("keydown", async (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onFiles(await pickFiles(true));
      }
    });
    z.addEventListener("dragover", (e) => {
      e.preventDefault();
      z.classList.add("over");
    });
    z.addEventListener("dragleave", () => z.classList.remove("over"));
    z.addEventListener("drop", (e) => {
      e.preventDefault();
      z.classList.remove("over");
      onFiles(Array.from(e.dataTransfer.files || []).filter((f) => /^image\//.test(f.type)));
    });
    return z;
  }
  function meetupPills(m) {
    const box = el("div", { class: "pills" });
    MEETUPS.forEach((mu) => {
      const b = el("button", { class: "pill", type: "button", "aria-pressed": String(!!m[mu[0]]) }, mu[1]);
      b.onclick = () => {
        m[mu[0]] = !m[mu[0]];
        b.setAttribute("aria-pressed", String(m[mu[0]]));
      };
      box.appendChild(b);
    });
    return box;
  }
  function selectOf(options, value, attrs) {
    const s = el("select", attrs || {});
    options.forEach((o) => {
      const opt = el("option", { value: Array.isArray(o) ? o[0] : o }, Array.isArray(o) ? o[1] : o);
      s.appendChild(opt);
    });
    s.value = String(value);
    return s;
  }
  function field(label, input, help) {
    const w = el("div");
    const id = "f" + Math.random().toString(36).slice(2, 8);
    input.id = id;
    const l = el("label", { class: "f", for: id }, label);
    if (help) l.appendChild(el("small", {}, "  " + help));
    return add(w, l, input);
  }
  function modal(title) {
    const m = el("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title });
    const c = el("div", { class: "card" });
    const h = el("div", { class: "mh" });
    add(h, el("h3", {}, title));
    const x = el("button", { class: "btn sm", "aria-label": "Close" }, "Close");
    x.onclick = () => m.remove();
    h.appendChild(x);
    const b = el("div", { class: "mb" });
    const f = el("div", { class: "mf" });
    add(c, h, b, f);
    m.appendChild(c);
    m.addEventListener("keydown", (e) => {
      if (e.key === "Escape") m.remove();
    });
    document.body.appendChild(m);
    return { m: m, body: b, foot: f };
  }

  // 6.9.13: an ad list that is open for editing is not replaced by ads that another profile shares; and new ads are shown here at once
  chrome.runtime.onMessage.addListener((m, s, send) => {
    if (m && m.type === "libBusy" && document.querySelector(".modal")) send(true);
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === "local" && ch.libSetInfo && ch.libSetInfo.newValue && section === "settings" && !document.querySelector(".modal")) {
      render();
      return toast("New settings received" + (ch.libSetInfo.newValue.by ? " from " + ch.libSetInfo.newValue.by : ""));
    }
    if (area !== "local" || !ch.libSyncInfo || !ch.libSyncInfo.newValue || section !== "ads" || document.querySelector(".modal")) return;
    render();
    toast("New ads received" + (ch.libSyncInfo.newValue.by ? " from " + ch.libSyncInfo.newValue.by : ""));
  });
  async function load() {
    const s = await chrome.storage.local.get(["profileName", "detectedName"]);
    profileName = s.profileName || s.detectedName || "";
    const r = await libAction({ op: "get" }, null);
    lib = r.lib;
    mine = r.myLocations;
    try {
      limInfo = await idLimitInfo(lib);
    } catch (e) {
      limInfo = null;
    }
  }
  function header() {
    const n = lib.settings.idNo;
    $("idchip").textContent = n ? "ID " + n + " of " + lib.settings.idTotal + (profileName ? "  \u00b7  " + profileName : "") : "Set this profile's ID number";
    $("idchip").style.background = n ? "" : "#f59e0b";
    $("idchip").style.color = n ? "" : "#111";
    nav.textContent = "";
    const counts = { ads: lib.batches.length, posted: lib.posts.length, locations: lib.locations.length };
    SECTIONS.forEach((s) => {
      const b = el("button", { role: "tab", "aria-selected": String(section === s[0]) }, s[1]);
      if (counts[s[0]] !== undefined) b.appendChild(el("span", { class: "n" }, String(counts[s[0]])));
      b.onclick = () => {
        section = s[0];
        history.replaceState(null, "", "#" + section);
        render();
      };
      nav.appendChild(b);
    });
  }
  $("idchip").onclick = () => {
    section = "settings";
    history.replaceState(null, "", "#settings");
    render();
  };

  async function render() {
    await load();
    header();
    main.textContent = "";
    if (!lib.settings.idNo && section !== "settings") main.appendChild(idBanner());
    ({ ads: renderAds, batches: renderAds, posted: renderPosted, locations: renderLocations, settings: renderSettings, backup: renderBackup }[section] || renderAds)();
  }
  // 6.9.12: the number comes by itself when the Laptop Assistant (1.8.2+) runs
  const noInfo = () => new Promise((res) => chrome.runtime.sendMessage({ type: "noInfo" }, (r) => (void chrome.runtime.lastError, res(r || {}))));
  const noWaitText = (i) => "This laptop is giving every profile its own ID number by itself. Ready in about " + i.waitMin + " min. Nothing to do.";
  function idBanner() {
    const b = el("div", { class: "banner" });
    noInfo().then((i) => {
      if (i.state !== "wait") return;
      b.textContent = "";
      b.appendChild(el("span", {}, noWaitText(i)));
    });
    b.appendChild(el("span", {}, "First choose this profile's ID number. Every ID starts at its own part of the location list and uses all places before repeating one."));
    const opts = [];
    for (let i = 1; i <= lib.settings.idTotal; i++) opts.push([i, "ID " + i]);
    const s = selectOf(opts, 1, { "aria-label": "ID number" });
    const go = el("button", { class: "btn primary" }, "Save");
    go.onclick = async () => {
      const r = await libAction({ op: "saveSettings", settings: { idNo: Number(s.value) } });
      toast(r.ok ? "Saved: this profile is ID " + s.value : r.error);
      render();
    };
    return add(b, s, go);
  }

  // ---------------- Ads (one place: photos + titles line by line + one description) ----------------
  const STEP = 5; // how the list is stored; the price of each ad comes from batchPrices (local.js)
  function renderAds() {
    const bar = el("div", { class: "bar" });
    add(bar, el("h2", {}, "Ads"), el("span", { class: "muted" }, "Choose the photos, write the titles line by line, set the first price. Then post them on Facebook one by one."), el("div", { class: "sp" }));
    if (lib.batches.length) {
      const sb = el("button", { class: "btn" }, "Share with all profiles on this laptop");
      sb.onclick = async () => {
        sb.disabled = true;
        const r = await shareToAll();
        sb.disabled = false;
        toast(r.ok ? "Shared - the other profiles get these ads within a minute" : r.error);
      };
      bar.appendChild(sb);
    }
    bar.appendChild(el("button", { class: "btn primary", onclick: () => editList(null) }, "+ New ads"));
    main.appendChild(bar);
    if (!lib.batches.length) {
      const e = el("div", { class: "card empty" });
      add(e, el("b", {}, "No ads yet"), el("div", {}, "Press + New ads: choose 5, 6 or 10 photos, paste the titles (one per line) and the first price."));
      const b = el("button", { class: "btn primary", style: "margin-top:14px", onclick: () => editList(null) }, "+ New ads");
      e.appendChild(b);
      return main.appendChild(e);
    }
    const g = el("div", { class: "grid" });
    lib.batches.forEach((bt) => {
      const c = el("div", { class: "card ad bk-card bk-card--big" });
      const ph = el("div", { class: "ph bk-slot bk-slot--big" });
      if (bt.slots[0] && bt.slots[0].photo) ph.appendChild(img(bt.slots[0].photo));
      else ph.innerHTML = typeof bkModel === "function" ? '<span style="display:block;transform:scale(1.7)">' + bkModel() + "</span>" : "No photo"; // 6.9.0 Blue Keys: the small 3D generator
      const bd = el("div", { class: "bd" });
      const prices = batchPrices(bt, lib);
      const lo = Math.min.apply(null, prices);
      const hi = Math.max.apply(null, prices);
      add(bd, el("div", { class: "t" }, bt.name), el("div", { class: "p" }, gbp(lo) + (hi !== lo ? " - " + gbp(hi) : "")));
      const running = lib.run && lib.run.batchId === bt.id;
      const posted = running ? lib.run.results.filter((r) => r && r.status === "posted").length : 0;
      add(bd, el("div", { class: "m" }, bt.slots.length + " ads \u00b7 " + bt.condition + " \u00b7 " + bt.category + (running ? " \u00b7 posting now (" + posted + " done)" : "")));
      const act = el("div", { class: "act" });
      add(act, el("button", { class: "btn sm", onclick: () => editList(bt) }, "Edit"));
      const del = el("button", { class: "btn sm danger" }, "Delete");
      del.onclick = async () => {
        if (!confirm('Delete "' + bt.name + '"?')) return;
        await libAction({ op: "deleteBatch", id: bt.id });
        toast("Deleted");
        render();
      };
      act.appendChild(del);
      bd.appendChild(act);
      add(c, ph, bd);
      g.appendChild(c);
    });
    main.appendChild(g);
    main.appendChild(el("div", { class: "help", style: "margin-top:14px" }, "To post: open Facebook Marketplace in this profile, open the Listing Helper > Post ads, choose the ads and press Start. Each ad is filled for you - you check it and press Publish yourself."));
  }

  function editList(x) {
    const today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    const st = {
      id: x ? x.id : 0,
      name: x ? x.name : "Ads " + today,
      photos: x ? x.slots.map((s) => s.photo).filter(Boolean) : [],
      titles: x ? x.slots.map((s) => s.title).join("\n") : "",
      start: x && x.slots[0] ? x.slots[0].price : "",
      condition: x ? x.condition : "New",
      meetup: x ? Object.assign({}, x.meetup) : { doorDropoff: true },
      desc: x && x.descriptionTemplate ? x.descriptionTemplate : lib.template
    };
    const md = modal(x ? "Edit ads" : "New ads");
    const b = md.body;

    // 1. photos
    add(b, el("label", { class: "f" }, "1. Photos  "), el("div", { class: "help" }, "Choose all photos at once (up to 10). Every ad gets a different photo. Number of ads = number of photos."));
    const thumbs = el("div", { class: "thumbs" });
    const dz = dropZone(async (files) => {
      const room = 10 - st.photos.length;
      if (room <= 0) return toast("10 photos is the most");
      dz.textContent = "Adding photos...";
      st.photos = st.photos.concat(await storePhotos(files.slice(0, room)));
      dz.textContent = "Drop photos here or click to choose (you can select many at once)";
      paint();
    }, "Drop photos here or click to choose (you can select many at once)");
    add(b, dz, thumbs);

    // 2. titles
    const ta = el("textarea", { style: "min-height:190px;line-height:1.7", placeholder: "Title for ad 1\nTitle for ad 2\nTitle for ad 3\n..." });
    ta.value = st.titles;
    ta.oninput = () => {
      st.titles = ta.value;
      paint();
    };
    add(b, field("2. Titles - one per line (line 1 = ad 1, line 2 = ad 2 ...)", ta));

    // 3. price + condition
    const start = el("input", { type: "number", min: "0", step: "1", placeholder: "e.g. 1100" });
    start.value = st.start;
    start.oninput = () => {
      st.start = start.value;
      paint();
    };
    const cond = selectOf(CONDITIONS, st.condition);
    cond.onchange = () => (st.condition = cond.value);
    const r = el("div", { class: "row" });
    add(r, field("3. First price (\u00a3)", start, "every ad and every ID gets its own price: this one up to \u00a3" + PRICE_SPREAD + " more"), field("Condition", cond));
    b.appendChild(r);

    // preview
    const sumBox = el("div");
    const table = el("table", { class: "list", style: "margin-top:10px" });
    const tw = el("div", { class: "card tw", style: "margin-top:10px;box-shadow:none" });
    tw.appendChild(table);
    add(b, el("label", { class: "f" }, "Preview" + (lib.settings.idNo ? " (prices of ID " + lib.settings.idNo + ", other IDs get others)" : "")), sumBox, tw);

    // 4. description
    const desc = el("textarea", { style: "min-height:200px;font-size:13px" });
    desc.value = st.desc;
    desc.oninput = () => (st.desc = desc.value);
    add(b, field("4. Description (the same in every ad)", desc, "your default from Settings is filled in"));
    add(b, el("label", { class: "f" }, "Meetup  \u00b7  Category: Tools"), meetupPills(st.meetup));
    const err = el("div");
    b.appendChild(err);

    const titles = () => st.titles.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const count = () => Math.min(st.photos.length, titles().length);
    function paint() {
      thumbs.textContent = "";
      st.photos.forEach((p, i) => {
        const t = el("div", { class: "th" });
        t.appendChild(img(p, "Photo " + (i + 1)));
        t.appendChild(el("span", { class: "cov" }, "Ad " + (i + 1)));
        const xb = el("button", { title: "Remove", "aria-label": "Remove photo " + (i + 1) }, "\u00d7");
        xb.onclick = () => {
          st.photos.splice(i, 1);
          paint();
        };
        t.appendChild(xb);
        thumbs.appendChild(t);
      });
      const tl = titles();
      const n = count();
      sumBox.textContent = "";
      const chip = el("span", { class: "chip" + (n ? " ok" : " warn") }, st.photos.length + " photos \u00b7 " + tl.length + " titles = " + n + " ads");
      sumBox.appendChild(chip);
      if (tl.length > st.photos.length && st.photos.length) sumBox.appendChild(el("span", { class: "chip warn", style: "margin-left:8px" }, (tl.length - st.photos.length === 1 ? "Title " + tl.length + " is" : "Titles " + (st.photos.length + 1) + "-" + tl.length + " are") + " not used (no photo)"));
      if (st.photos.length > tl.length && tl.length) sumBox.appendChild(el("span", { class: "chip warn", style: "margin-left:8px" }, "Write " + (st.photos.length - tl.length) + " more title(s) to use all photos"));
      table.textContent = "";
      const hr = el("tr");
      ["#", "Photo", "Title", "Price"].forEach((h) => hr.appendChild(el("th", {}, h)));
      table.appendChild(hr);
      const base = Number(st.start) || 0;
      const mineP = pricesFrom(base, n, st.id || lib.nextId, lib.settings.idNo);
      for (let i = 0; i < n; i++) {
        const tr = el("tr");
        const ph = el("td");
        const im = img(st.photos[i]);
        im.style.cssText = "width:44px;height:44px;border-radius:8px;object-fit:cover;display:block";
        ph.appendChild(im);
        add(tr, el("td", {}, String(i + 1)), ph, el("td", {}, tl[i]), el("td", { style: "font-weight:700;white-space:nowrap" }, base ? gbp(mineP[i]) : "-"));
        table.appendChild(tr);
      }
      if (!n) {
        const tr = el("tr");
        tr.appendChild(el("td", { colspan: "4", class: "muted" }, "Choose photos and write titles to see the ads here."));
        table.appendChild(tr);
      }
    }
    paint();

    const cancel = el("button", { class: "btn" }, "Cancel");
    cancel.onclick = () => md.m.remove();
    const save = el("button", { class: "btn primary" }, "Save ads");
    save.onclick = async () => {
      err.textContent = "";
      const tl = titles();
      const n = count();
      const base = Number(st.start) || 0;
      const fail = (t) => err.appendChild(el("div", { class: "err" }, t));
      if (!st.photos.length) return fail("Choose the photos first.");
      if (!tl.length) return fail("Write the titles, one per line.");
      if (!base) return fail("Enter the first price.");
      const slots = [];
      for (let i = 0; i < n; i++) slots.push({ title: tl[i], price: base + STEP * i, photo: st.photos[i], description: "" });
      const sameAsDefault = st.desc.trim() === String(lib.template || "").trim();
      const res = await libAction({ op: "saveBatch", batch: { id: st.id, name: st.name, condition: st.condition, category: "Tools", meetup: st.meetup, descriptionTemplate: sameAsDefault ? "" : st.desc, slots: slots } });
      if (!res.ok) return fail(res.error);
      md.m.remove();
      toast(n + " ads saved");
      render();
    };
    add(md.foot, cancel, save);
  }

  // ---------------- Posted ----------------
  function renderPosted() {
    const t0 = new Date();
    t0.setHours(0, 0, 0, 0);
    const today = lib.posts.filter((p) => p.ts >= t0.getTime());
    const week = lib.posts.filter((p) => p.ts >= Date.now() - 7 * 864e5);
    const stats = el("div", { class: "stats" });
    [
      [today.length + " / " + (limInfo ? limInfo.limit : lib.settings.perDay), limInfo && limInfo.newDay ? "today - new ID, day " + limInfo.newDay + " of " + limInfo.newDays : limInfo && limInfo.fbLimit ? "today - Facebook limit reached" : "posted today on this ID"],
      [week.length, "posted in the last 7 days"],
      [lib.posts.filter((p) => p.status === "active").length, "active ads"],
      [lib.renewable || 0, "can be renewed (last check)"]
    ].forEach((s) => stats.appendChild(add(el("div", { class: "card stat" }), el("b", {}, String(s[0])), el("span", {}, s[1]))));
    main.appendChild(stats);
    const bar = el("div", { class: "bar" });
    add(bar, el("h2", {}, "Posted ads"), el("span", { class: "muted" }, "Counted automatically when you press Publish on Facebook."));
    main.appendChild(bar);
    if (!lib.posts.length) {
      const e = el("div", { class: "card empty" });
      add(e, el("b", {}, "Nothing posted yet"), el("div", {}, "Fill a listing with the Listing Helper on Facebook and press Publish."));
      return main.appendChild(e);
    }
    const c = el("div", { class: "card tw" });
    const tb = el("table", { class: "list" });
    const hr = el("tr");
    ["When", "Title", "Price", "Location", "Renewed", "Status", ""].forEach((h) => hr.appendChild(el("th", {}, h)));
    tb.appendChild(hr);
    lib.posts.slice(0, 500).forEach((p) => {
      const tr = el("tr");
      add(tr, el("td", { style: "white-space:nowrap" }, times(p.ts)), el("td", {}, p.title), el("td", {}, gbp(p.price)), el("td", {}, p.location || ""), el("td", {}, String((p.renews || []).length)));
      const st = selectOf([["active", "Active"], ["sold", "Sold"], ["removed", "Removed"]], p.status, { "aria-label": "Status" });
      st.style.width = "auto";
      st.onchange = async () => {
        await libAction({ op: "postStatus", id: p.id, status: st.value });
        toast(st.value === "sold" ? "Marked sold - it shows under Renew & tasks to mark sold on Facebook" : "Saved");
      };
      const td = el("td");
      td.appendChild(st);
      tr.appendChild(td);
      const d = el("button", { class: "btn sm danger", title: "Delete this line" }, "Delete");
      d.onclick = async () => {
        if (!confirm("Delete this line from the list?")) return;
        await libAction({ op: "postStatus", id: p.id, status: "delete" });
        render();
      };
      tr.appendChild(add(el("td"), d));
      tb.appendChild(tr);
    });
    c.appendChild(tb);
    main.appendChild(c);
  }

  // ---------------- Locations ----------------
  function renderLocations() {
    const bar = el("div", { class: "bar" });
    add(bar, el("h2", {}, "Locations"), el("span", { class: "muted" }, lib.locations.length + " places - every ID uses all of them before any place comes again"));
    main.appendChild(bar);
    const c1 = el("div", { class: "card pad" });
    c1.appendChild(el("b", {}, lib.settings.idNo ? "This profile (ID " + lib.settings.idNo + ") goes through all " + mine.length + " places in this order:" : "Set the ID number in Settings to see this profile's places."));
    if (lib.settings.idNo) {
      const ol = el("ol", { class: "loclist" });
      mine.forEach((l) => ol.appendChild(el("li", {}, l)));
      c1.appendChild(ol);
    }
    main.appendChild(c1);
    const c2 = el("div", { class: "card pad", style: "margin-top:14px" });
    const ta = el("textarea", { style: "min-height:320px;font-size:13px", "aria-label": "All locations, one per line" });
    ta.value = lib.locations.join("\n");
    add(c2, el("b", {}, "All locations (one per line)"), el("div", { class: "help" }, "Every ID goes through the whole list. A place comes again only after all the others have been used."), ta);
    const row = el("div", { class: "bar", style: "margin:12px 0 0" });
    const save = el("button", { class: "btn primary" }, "Save locations");
    save.onclick = async () => {
      await libAction({ op: "saveLocations", locations: ta.value.split(/\r?\n/) });
      toast("Locations saved");
      render();
    };
    const reset = el("button", { class: "btn" }, "Reset to the 223 UK places");
    reset.onclick = async () => {
      if (!confirm("Replace the list with the original 223 UK places?")) return;
      await libAction({ op: "resetLocations" });
      toast("List reset");
      render();
    };
    add(row, save, reset);
    c2.appendChild(row);
    main.appendChild(c2);
  }

  // ---------------- Settings ----------------
  function renderSettings() {
    const s = lib.settings;
    const c = el("div", { class: "card pad" });
    c.appendChild(el("h2", { style: "margin:0 0 4px;font-size:18px" }, "Settings for this profile"));
    const total = el("input", { type: "number", min: "1", max: "100" });
    total.value = s.idTotal;
    const idOpts = [[0, "Not set"]];
    for (let i = 1; i <= Math.max(s.idTotal, 1); i++) idOpts.push([i, "ID " + i]);
    const idNo = selectOf(idOpts, s.idNo);
    const shownNo = s.idNo; // only a number that was really changed here is asked for
    const r1 = el("div", { class: "row" });
    add(r1, field("This profile's ID number", idNo, "each profile on a laptop gets a different number"), field("IDs on this laptop", total));
    const per = el("input", { type: "number", min: "1", max: "100" });
    per.value = s.perDay;
    const brk = el("input", { type: "number", min: "0", max: "600" });
    brk.value = s.breakMin;
    const dup = el("input", { type: "number", min: "0", max: "90" });
    dup.value = s.dupDays;
    const r2 = el("div", { class: "row3" });
    add(r2, field("Ads per ID per day (reminder)", per), field("Break between ads (minutes)", brk), field("Block same title for (days)", dup));
    const tpl = el("textarea", { style: "min-height:130px" });
    tpl.value = lib.template;
    add(c, r1, r2, field("Default description", tpl, "{price}, {location} and {name} are filled in automatically"));
    const save = el("button", { class: "btn primary", style: "margin-top:16px" }, "Save settings");
    const all = el("button", { class: "btn", style: "margin:16px 0 0 10px" }, "Save to all profiles on this laptop");
    const doSave = async (every) => {
      const r = await libAction({ op: "saveSettings", settings: { idNo: Number(idNo.value) === shownNo ? undefined : Number(idNo.value), idTotal: Number(total.value), perDay: Number(per.value), breakMin: Number(brk.value), dupDays: Number(dup.value) }, template: tpl.value });
      if (!r.ok || !every) toast(r.ok ? "Settings saved" : r.error);
      else {
        all.disabled = true;
        const a = await settingsToAll();
        toast(a.ok ? "Saved - every profile on this laptop gets these settings within a minute" : a.error);
      }
      render();
    };
    save.onclick = () => doSave(false);
    all.onclick = () => doSave(true);
    add(c, save, all, el("div", { class: "help" }, "\"Save to all profiles\" gives these settings and the default description to every profile on this laptop. The ID number, ads and posted list of each profile stay its own."));
    main.appendChild(c);
    renderNumbers();
  }
  // 6.9.12: who has which number on this laptop. A number of a profile that no longer exists can be freed here (it is freed by itself after 30 days)
  async function renderNumbers() {
    const c = el("div", { class: "card pad", id: "numbers", style: "margin-top:14px" });
    const i = await noInfo();
    if (i.state === "wait") c.appendChild(el("div", { class: "help", style: "margin:0" }, noWaitText(i)));
    if (i.state !== "ok" && i.state !== "wait") return;
    if (section !== "settings" || $("numbers")) return;
    main.appendChild(c);
    if (i.state === "wait") return;
    const r = await noAsk({ a: "list" });
    if (!r || !r.list) return c.remove();
    c.appendChild(el("h2", { style: "margin:0 0 4px;font-size:18px" }, "ID numbers on this laptop"));
    c.appendChild(el("div", { class: "help", style: "margin:0 0 8px" }, "Every profile gets its number by itself, never two the same. The number of a deleted profile is free again after 30 days, or at once with the button."));
    const old = (m) => (m < 15 ? "open now" : m < 120 ? m + " min ago" : m < 2880 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " days ago");
    r.list.forEach((x) => {
      const row = el("div", { style: "display:flex;gap:10px;align-items:center;padding:5px 0" });
      add(row, el("b", { style: "min-width:52px" }, "ID " + x.no), el("span", { style: "flex:1;min-width:0;overflow-wrap:anywhere" }, (x.name || "Profile") + (x.me ? " (this profile)" : "")), el("span", { class: "muted" }, x.me ? "open now" : old(x.agoMin)));
      if (!x.me && x.agoMin >= 15) {
        const b = el("button", { class: "btn sm" }, "Free this number");
        b.onclick = async () => {
          if (!confirm("Free number " + x.no + " (" + (x.name || "Profile") + ")? Only when this profile does not exist any more.")) return;
          const a = await noAsk({ a: "free", no: x.no });
          toast(a && a.ok ? "Number " + x.no + " is free" : "Not freed: the profile is in use or the Laptop Assistant does not answer");
          render();
        };
        row.appendChild(b);
      }
      c.appendChild(row);
    });
  }

  // ---------------- Backup ----------------
  function renderBackup() {
    // ---- Send to the other profiles (through the main laptop) ----
    const sc = el("div", { class: "card pad", style: "margin-bottom:14px" });
    sc.appendChild(el("h2", { style: "margin:0 0 6px;font-size:18px" }, "Send these ads to your other profiles"));
    sc.appendChild(el("div", { class: "help", style: "margin-top:0" }, "Share with all profiles on this laptop: one click, the Laptop Assistant passes the ads on. Within about a minute every open profile gets the same ads, photos, locations and description, and keeps its own ID number and posted list. No main laptop needed. Only this laptop gets them - other laptops never do."));
    const srow = el("div", { class: "bar", style: "margin:14px 0 0" });
    const out = el("div", { class: "help" });
    const sendBtn = (which, label, cls) => {
      const b = el("button", { class: "btn " + (cls || "") }, label);
      b.onclick = async () => {
        b.disabled = true;
        out.textContent = "Sending...";
        const r = await shareToAll();
        b.disabled = false;
        out.textContent = r.ok ? "Sent " + new Date(r.at).toLocaleTimeString() + ". The other profiles pick it up within about a minute (Chrome must be open there)." : "Not sent: " + r.error;
        out.style.color = r.ok ? "var(--ok)" : "var(--bad)";
      };
      return b;
    };
    add(srow, sendBtn("laptop", "Share with all profiles on this laptop", "primary"));
    const get = el("button", { class: "btn" }, "Get the latest now");
    get.onclick = async () => {
      get.disabled = true;
      out.textContent = "Checking...";
      const r = await new Promise((res) => chrome.runtime.sendMessage({ type: "pullLib" }, (x) => res(x || { ok: false, error: "No answer" })));
      get.disabled = false;
      out.style.color = r.ok ? "var(--ok)" : "var(--bad)";
      out.textContent = !r.ok ? "Could not check: " + r.error : r.imported ? "Updated: " + r.ads + " ad lists received" + (r.by ? " from " + r.by : "") + "." : "You already have the latest ads.";
      if (r.imported) setTimeout(render, 800);
    };
    srow.appendChild(get);
    add(sc, srow, out);
    chrome.storage.local.get(["libSyncInfo", "libAutoSync"], (x) => {
      if (x.libSyncInfo && x.libSyncInfo.at && !out.textContent) out.textContent = "Last received " + new Date(x.libSyncInfo.at).toLocaleString() + (x.libSyncInfo.by ? " from " + x.libSyncInfo.by : "") + ".";
      const lab = el("label", { style: "display:flex;gap:8px;align-items:center;margin-top:12px;font-size:13px" });
      const cb = el("input", { type: "checkbox" });
      cb.checked = x.libAutoSync !== false;
      cb.onchange = () => chrome.storage.local.set({ libAutoSync: cb.checked });
      add(lab, cb, el("span", {}, "Take ads sent from other profiles automatically"));
      sc.appendChild(lab);
    });
    main.appendChild(sc);

    const c = el("div", { class: "card pad" });
    c.appendChild(el("h2", { style: "margin:0 0 6px;font-size:18px" }, "Or copy them with a file (no main laptop needed)"));
    const ol = el("ol", { class: "steps" });
    ["In this profile press Export. A file is saved in Downloads.", "Open the next Chrome profile, click the M icon (Ads Library) > Backup > Import, and choose that file.", "Choose that profile's ID number. Done - about 10 seconds per profile."].forEach((t) => ol.appendChild(el("li", {}, t)));
    c.appendChild(ol);
    c.appendChild(el("div", { class: "help" }, "Import replaces the ads, batches, locations and default description of that profile. Its ID number and its posted list stay as they are."));
    const row = el("div", { class: "bar", style: "margin:16px 0 0" });
    const ex = el("button", { class: "btn primary" }, "Export library");
    ex.onclick = async () => {
      ex.disabled = true;
      const r = await libAction({ op: "export" });
      ex.disabled = false;
      const blob = new Blob([JSON.stringify(r.file)], { type: "application/json" });
      const a = el("a", { href: URL.createObjectURL(blob), download: "Ads-Library-" + new Date().toISOString().slice(0, 10) + ".json" });
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast("Exported: " + r.file.ads.length + " ads, " + r.file.batches.length + " batches, " + Object.keys(r.file.photos).length + " photos");
    };
    const imIn = el("input", { type: "file", accept: ".json,application/json", hidden: "" });
    const im = el("button", { class: "btn" }, "Import library");
    im.onclick = () => imIn.click();
    imIn.onchange = async () => {
      const f = imIn.files && imIn.files[0];
      if (!f) return;
      let file;
      try {
        file = JSON.parse(await f.text());
      } catch (e) {
        return toast("This file cannot be read");
      }
      if (!confirm("Replace the ads, batches and locations of this profile with the ones in " + f.name + "?")) return;
      const r = await libAction({ op: "import", file: file });
      imIn.value = "";
      if (!r.ok) return toast(r.error);
      photoCache.clear();
      toast("Imported: " + r.ads + " ads, " + r.batches + " batches, " + r.locations + " locations");
      section = lib.settings.idNo ? "ads" : "settings";
      render();
    };
    add(row, ex, im, imIn);
    c.appendChild(row);
    main.appendChild(c);
  }

  $("ver").textContent = "Version " + chrome.runtime.getManifest().version;
  window.addEventListener("hashchange", () => {
    const nw = wantNew();
    if (!nw) section = (location.hash || "#ads").slice(1);
    render().then(() => nw && editList(null));
  });
  const nw0 = wantNew();
  render().then(() => nw0 && editList(null));
})();
