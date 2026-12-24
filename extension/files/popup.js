// Toolbar pop-up: today's count, the ads of this profile, and shortcuts into the Ads Library.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const ICON = {
    play: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>',
    plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    lib: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/></svg>',
    posted: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16.5 9.5"/></svg>',
    pin: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.2-7-11.2a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.8" r="2.5"/></svg>',
    set: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>',
    bak: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M4 19h16"/></svg>',
    chat: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4z"/></svg>',
    fb: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9l1.5-5h13L20 9M4 9v11h16V9M4 9h16M9 20v-6h6v6"/></svg>',
    upd: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14.5-4.2M4 13a8 8 0 0 0 14.5 4.2M5 4v3.5h3.5M19 20v-3.5h-3.5"/></svg>',
    help: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01"/></svg>'
  };
  let lib = null;
  let lim = { limit: 20, fbLimit: false, newDay: 0, newDays: 0 };
  let tab = "ads";
  let laptop = "";
  let wa = null;
  let no = null; // 6.9.12: is the number given by itself, and what is wrong
  let upd = null; // the update state from the background (and from the Assistant, if it runs)

  function el(tag, attrs, text) {
    const e = document.createElement(tag);
    Object.keys(attrs || {}).forEach((k) => e.setAttribute(k, attrs[k]));
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function gbp(n) {
    const v = Number(n) || 0;
    return "\u00a3" + (Math.round(v * 100) / 100).toFixed(v % 1 ? 2 : 0).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  const send = (m) => new Promise((res) => {
    try {
      chrome.runtime.sendMessage(m, (r) => {
        void chrome.runtime.lastError;
        res(r);
      });
    } catch (e) {
      res(undefined);
    }
  });
  // an ad without a photo: the small 3D generator of Blue Keys sits in the slot
  function noPhoto() {
    const d = el("div", { class: "th bk-slot" });
    d.innerHTML = typeof bkModel === "function" ? bkModel() : "";
    return d;
  }
  function photo(id, cls) {
    const i = el("img", { class: cls || "th", alt: "" });
    if (id) photoGet(id).then((d) => d && (i.src = d)).catch(() => {});
    return i;
  }

  // Opens a page of the extension; an already open Ads Library tab is reused.
  async function openPage(page) {
    const url = chrome.runtime.getURL(page);
    const base = url.split("#")[0];
    if (!/#new$/.test(page) && /library\.html/.test(base)) {
      try {
        const tabs = await chrome.tabs.query({ url: base + "*" });
        if (tabs && tabs.length) {
          await chrome.tabs.update(tabs[0].id, { url: url, active: true });
          if (tabs[0].windowId !== undefined) await chrome.windows.update(tabs[0].windowId, { focused: true });
          return window.close();
        }
      } catch (e) {
        /* fall through: open a new tab */
      }
    }
    await chrome.tabs.create({ url: url });
    window.close();
  }
  async function openUrl(u) {
    await chrome.tabs.create({ url: u });
    window.close();
  }

  async function load() {
    const r = await libAction({ op: "get" }, null);
    lib = r.lib;
    try {
      lim = await idLimitInfo(lib);
    } catch (e) {
      lim = { limit: lib.settings.perDay || 20, fbLimit: false, newDay: 0, newDays: 0 };
    }
  }

  function head() {
    const n = lib.settings.idNo;
    $("sub").textContent = (n ? "ID " + n + " of " + lib.settings.idTotal : "ID not set") + (laptop ? "  \u00b7  " + laptop : "");
    const s = $("state");
    s.className = "state bk-wa";
    if (!n) {
      s.classList.add("warn", "bk-wa--off");
      s.textContent = no && no.state === "wait" ? "ID in " + no.waitMin + " min" : "Set ID";
    } else if (wa === null) {
      s.classList.add("bk-wa--off");
      s.textContent = "Checking...";
    } else if (wa) {
      s.classList.add("ok");
      s.textContent = "WhatsApp on";
    } else {
      s.classList.add("warn", "bk-wa--off");
      s.textContent = "WhatsApp off";
      s.title = "The WhatsApp program (main or backup laptop) was not found.";
    }
  }

  function summary() {
    const box = $("sum");
    box.textContent = "";
    const done = lib.settings.idNo ? todayPosts(lib).length : 0;
    const limit = Math.max(1, lim.limit || 1);
    // 6.9.0 Blue Keys: the LCD screen (label, big number, a short note on the right) and 12 LED segments for the daily limit
    const top = el("div", { class: "top" });
    const left = el("div");
    left.appendChild(el("div", { class: "bk-lcd__label" }, "Posted today"));
    const b = el("div", { class: "bk-lcd__big" }, String(done));
    b.appendChild(el("small", {}, " / " + limit));
    left.appendChild(b);
    top.appendChild(left);
    let t = "";
    let warn = false;
    if (!lib.settings.idNo) {
      t = no && no.state === "wait" ? "The ID number comes by itself in about " + no.waitMin + " min." : "Choose this profile's ID number first (Settings).";
      warn = true;
    } else if (lim.fbLimit) {
      t = "Facebook says the limit is reached on this ID. Stop until tomorrow.";
      warn = true;
    } else if (done >= limit) {
      t = "Today's limit is done" + (lim.newDay ? " (new ID: day " + lim.newDay + " of " + lim.newDays + ")" : "") + ".";
      warn = true;
    } else {
      t = limit - done + (limit - done === 1 ? " ad" : " ads") + " left today" + (lim.newDay ? "  \u00b7  new ID: day " + lim.newDay + " of " + lim.newDays : "");
    }
    const sm = el("div", { class: "bk-lcd__side" + (warn ? " warn" : "") }, t);
    if (!lib.settings.idNo) {
      sm.setAttribute("role", "button");
      sm.onclick = () => openPage("library.html#settings");
    }
    top.appendChild(sm);
    box.appendChild(top);
    const lit = done >= limit ? 12 : Math.max(0, Math.min(12, Math.round((done / limit) * 12)));
    const led = el("div", { class: "bk-led" });
    for (let k = 0; k < 12; k++) led.appendChild(el("i", k < lit ? { class: "on" } : {}));
    box.appendChild(led);
  }

  function tabs() {
    const bar = $("tabs");
    bar.textContent = "";
    const counts = { ads: lib.batches.length, today: lib.settings.idNo ? todayPosts(lib).length : 0 };
    [["ads", "Ads"], ["today", "Today"], ["tools", "More"]].forEach((x) => {
      const b = el("button", { role: "tab", type: "button", "aria-selected": String(tab === x[0]) }, x[1]);
      if (counts[x[0]] !== undefined) b.appendChild(el("span", { class: "n" }, String(counts[x[0]])));
      b.onclick = () => {
        tab = x[0];
        tabs();
        list();
      };
      bar.appendChild(b);
    });
  }

  // 6.9.12: what is wrong with this ID or this laptop, in plain words (the red "!" on the icon)
  function trouble() {
    const box = $("bad");
    box.textContent = "";
    ((no && no.trouble) || []).forEach((x) => {
      const d = el("div", { class: "err" });
      d.appendChild(el("div", {}, x.t));
      d.appendChild(el("small", {}, x.s));
      box.appendChild(d);
    });
  }
  function showErr(msg) {
    const l = $("list");
    const old = l.querySelector(".err");
    if (old) old.remove();
    l.insertBefore(el("div", { class: "err" }, msg), l.firstChild);
    l.scrollTop = 0;
  }

  // The round play button asks twice, so one wrong click never opens ten tabs.
  function playButton(bt) {
    const b = el("button", { class: "go bk-key bk-key--round", type: "button", title: "Open one Facebook tab per ad (you press Publish yourself)" });
    b.innerHTML = ICON.play;
    let armed = false;
    let timer = null;
    const n = Math.min(10, bt.slots.length);
    const reset = () => {
      armed = false;
      b.className = "go bk-key bk-key--round";
      b.innerHTML = ICON.play;
      b.disabled = false;
    };
    b.onclick = async () => {
      if (!lib.settings.idNo) return openPage("library.html#settings");
      if (!armed) {
        armed = true;
        const over = lim.fbLimit || todayPosts(lib).length >= lim.limit;
        b.className = "go bk-key bk-key--round " + (over ? "warn" : "ask");
        b.textContent = over ? "Limit done - open anyway" : "Open " + n + " tabs";
        timer = setTimeout(reset, 4500);
        return;
      }
      clearTimeout(timer);
      b.disabled = true;
      b.textContent = "Opening...";
      const r = await send({ type: "openTabs", batchId: bt.id });
      if (r && r.ok) return window.close();
      reset();
      showErr((r && r.error) || "Could not open the tabs. Try the Ads Library.");
    };
    return b;
  }

  function ago(ts) {
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return m + " min ago";
    const h = Math.round(m / 60);
    return h < 24 ? h + " h ago" : Math.round(h / 24) + " d ago";
  }
  // One line about the automatic update (the Assistant downloads, this extension reloads itself).
  function updateRow() {
    let t = "Checking...";
    let s = "";
    if (upd) {
      const h = upd.helper;
      if (upd.pending) {
        t = "Update " + upd.pending + " is ready";
        s = upd.waiting === "ad" ? "Waiting: an ad is being worked on here. It installs in a few minutes (at most 20) even if the page stays open." : "It installs at a quiet moment (a few minutes, at most 15).";
      } else if (h && h.paused) {
        t = "Auto-update is paused";
        s = "Switched off on this laptop by the admin. Version " + upd.version + ".";
      } else if (upd.updated && Date.now() - upd.updated.at < 36e5 * 24) {
        t = "Updated to " + upd.updated.to;
        s = ago(upd.updated.at) + (h && h.checkedAt ? "  \u00b7  checked " + ago(h.checkedAt) : "");
      } else if (h) {
        t = "Up to date \u00b7 version " + upd.version;
        s = h.checkedAt ? "Auto-update is on  \u00b7  checked " + ago(h.checkedAt) : "Auto-update is on";
      } else {
        t = "Version " + upd.version;
        s = "Auto-update helper not found - the Laptop Assistant must be running.";
      }
    }
    const b = el("div", { class: "link static" });
    const ic = el("span", { class: "ic" });
    ic.innerHTML = ICON.upd;
    b.appendChild(ic);
    const w = el("span");
    w.appendChild(el("b", {}, t));
    w.appendChild(el("small", {}, s));
    b.appendChild(w);
    return b;
  }

  function list() {
    const box = $("list");
    box.textContent = "";
    if (tab === "ads") {
      if (!lib.batches.length) {
        const e = el("div", { class: "empty" });
        e.appendChild(el("b", {}, "No ads yet"));
        e.appendChild(document.createTextNode("Press + New ads: choose the photos, paste the titles and the first price."));
        return box.appendChild(e);
      }
      lib.batches.forEach((bt) => {
        const prices = bt.slots.map((s) => s.price);
        const lo = Math.min.apply(null, prices);
        const hi = Math.max.apply(null, prices);
        const row = el("div", { class: "rw bk-card" });
        row.appendChild(bt.slots[0] && bt.slots[0].photo ? photo(bt.slots[0].photo) : noPhoto());
        const mid = el("div", { class: "mid" });
        mid.appendChild(el("div", { class: "t bk-title" }, bt.name));
        mid.appendChild(el("div", { class: "p" }, gbp(lo) + (hi !== lo ? " - " + gbp(hi) : "")));
        const running = lib.run && lib.run.batchId === bt.id;
        mid.appendChild(el("div", { class: "m" }, bt.slots.length + " ads" + (running ? " \u00b7 posting now" : "")));
        row.appendChild(mid);
        row.appendChild(playButton(bt));
        box.appendChild(row);
      });
    } else if (tab === "today") {
      const mine = lib.settings.idNo ? todayPosts(lib).slice().reverse() : [];
      if (!mine.length) {
        const e = el("div", { class: "empty" });
        e.appendChild(el("b", {}, "Nothing posted yet today"));
        e.appendChild(document.createTextNode("Posted ads show here as soon as you publish them."));
        return box.appendChild(e);
      }
      mine.forEach((p) => {
        const row = el("div", { class: "rw bk-card" });
        row.appendChild(p.photo ? photo(p.photo) : noPhoto());
        const mid = el("div", { class: "mid" });
        mid.appendChild(el("div", { class: "t bk-title" }, p.title || p.adName || "Ad"));
        mid.appendChild(el("div", { class: "p" }, gbp(p.price)));
        const time = new Date(p.ts).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true });
        mid.appendChild(el("div", { class: "m" }, time + (p.location ? " \u00b7 " + p.location : "")));
        row.appendChild(mid);
        if (p.status && p.status !== "active") row.appendChild(el("span", { class: "chip " + (p.status === "sold" ? "ok" : "warn") }, p.status));
        box.appendChild(row);
      });
    } else {
      box.appendChild(updateRow());
      [
        ["lib", "Ads Library", "Add and edit your ads", () => openPage("library.html#ads")],
        ["posted", "Posted ads", "Everything this ID has posted", () => openPage("library.html#posted")],
        ["pin", "Locations", "The places used for ads", () => openPage("library.html#locations")],
        ["set", "Settings and ID", "This profile's ID number and limits", () => openPage("library.html#settings")],
        ["bak", "Backup", "Copy your ads to another profile", () => openPage("library.html#backup")],
        ["chat", "Messages status", "Is the WhatsApp reply connected?", () => openPage("options.html")],
        ["fb", "Facebook Marketplace", "Open it in a new tab", () => openUrl("https://www.facebook.com/marketplace/")],
        ["help", "Help", "WhatsApp Hamid 0312-6293929", () => openUrl("https://wa.me/923126293929")]
      ].forEach((x) => {
        const b = el("button", { class: "link", type: "button" });
        const ic = el("span", { class: "ic" });
        ic.innerHTML = ICON[x[0]];
        b.appendChild(ic);
        const t = el("span");
        t.appendChild(el("b", {}, x[1]));
        t.appendChild(el("small", {}, x[2]));
        b.appendChild(t);
        b.onclick = x[3];
        box.appendChild(b);
      });
    }
  }

  async function init() {
    $("lib").textContent = "Ads Library";
    $("new").innerHTML = ICON.plus + " New ads";
    $("lib").onclick = () => openPage("library.html#ads");
    $("new").onclick = () => openPage("library.html#new");
    await load();
    head();
    summary();
    tabs();
    list();
    send({ type: "info" }).then((i) => {
      if (i && i.laptop) {
        laptop = i.laptop;
        head();
      }
    });
    const checkWa = (again) =>
      send({ type: "waInfo" }).then((w) => {
        wa = !!(w && w.url && Date.now() - w.okAt < 150000);
        head();
        if (!wa && again) setTimeout(() => checkWa(false), 1800); // the first answer may be from before the poll
      });
    checkWa(true);
    send({ type: "noInfo" }).then((i) => {
      no = i;
      head();
      summary();
      trouble();
    });
    send({ type: "updInfo" }).then((u) => {
      upd = u;
      if (tab === "tools") list();
    });
  }
  init().catch((e) => {
    $("list").textContent = "Could not load: " + ((e && e.message) || e);
  });
})();
