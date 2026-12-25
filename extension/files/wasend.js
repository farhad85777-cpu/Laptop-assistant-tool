// Types the owner's WhatsApp answer into the right chat and sends it. Runs only when the background asks.
(function () {
  if (window.top !== window) return;
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const low = (s) => clean(s).toLowerCase();
  // letters and digits only: Facebook may draw emojis as pictures and split lines
  const squash = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const sleep = (ms) =>
    new Promise((r) => {
      setTimeout(r, ms);
      // 6.9.3: in a tab that is long in the background Chrome's clock ticks once a minute: the worker's clock helps
      if (document.hidden) {
        try {
          Promise.resolve(chrome.runtime.sendMessage({ type: "waSleep", ms: ms })).then((x) => x && x.ok && r(), () => {});
        } catch (e) {
          /* the page's own clock does it */
        }
      }
    });
  const visible = (e) => e.getClientRects().length > 0;

  function isComposer(el) {
    const lab = (el.getAttribute("aria-label") || "") + " " + (el.getAttribute("aria-placeholder") || "") + " " + (el.getAttribute("data-placeholder") || "");
    if (/comment|reply to|write a public|search|status|on your mind/i.test(lab)) return false;
    return /message|aa\b|^\s*$/i.test(lab) || el.getAttribute("role") === "textbox";
  }
  const composers = () => Array.from(document.querySelectorAll('[contenteditable="true"]')).filter((e) => isComposer(e) && visible(e));
  function listOf(composer) {
    let el = composer;
    for (let i = 0; i < 25 && el; i++) {
      el = el.parentElement;
      if (!el) break;
      const lists = el.querySelectorAll('[aria-label^="Messages in conversation"]');
      if (lists.length === 1) return lists[0];
      if (lists.length > 1) return null; // two chats share this box: not safe to guess
    }
    return null;
  }
  const nameOf = (list) => clean((list.getAttribute("aria-label") || "").replace(/^Messages in conversation\s*(with|titled)?\s*/i, "")).split(" \u00b7 ")[0];
  const threadId = (u) => {
    const m = /\/t\/([^/?#]+)/.exec(String(u || ""));
    return m ? m[1] : "";
  };

  // the listing of this customer is named in this text ("Hamid \u00b7 26 kva generator asap")
  function sameItem(job, text) {
    // it may have been cut, and it may carry the price ("26 kva generator \u00a31,100")
    const want = squash(String(job.item || "").replace(/\u00a3\s?\d[\d,.]*/g, " ").replace(/(\u2026|\.\.\.)\s*$/, ""));
    return want.length > 3 && squash(text).includes(want);
  }
  // 6.9.1: the address says it is this chat, but the title names somebody else entirely (no word in common) and the customer's message is not in it: not this chat
  function otherPerson(job, list) {
    const title = nameOf(list);
    if (!title || !job.name) return false;
    const words = (t) => low(t).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
    const mine = words(job.name);
    if (!mine.length || !words(title).length || squash(title) === squash(job.name)) return false;
    // only a part of the name fits ("Hamid" / "Hamid Mehmood"): the listing or the customer's own message must be there too
    if (words(title).some((w) => mine.includes(w))) {
      if (!job.item && !job.customerText) return false;
      const pane = list.closest('[role="main"]') || list;
      if (!piecesOf(job).length && (sameItem(job, list.getAttribute("aria-label")) || sameItem(job, pane.innerText))) return false;
    }
    return !piecesOf(job).some((t) => customerSaid(list, t));
  }
  function findChat(job, direct) {
    const boxes = composers();
    const named = [];
    const want = squash(job.name);
    boxes.forEach((c) => {
      const list = listOf(c);
      if (list && job.name && proven(job, list) && (low(nameOf(list)) === low(job.name) || (want && squash(nameOf(list)) === want))) named.push({ composer: c, list: list });
    });
    if (named.length) {
      const c = named.find((x) => x.composer.closest('[role="main"]')) || named[0];
      const here = threadId(location.href);
      const inMain = !!c.composer.closest('[role="main"]');
      if (!inMain || !here || here === threadId(job.url)) return c;
      // 6.9.1: the name fits but this is not the customer's own address (or none is known). With two customers of this name in the list the name alone proves nothing:
      // it is taken only when no address is known and the listing in the title is the customer's listing. Never a guess.
      const ids = new Set(rowsNamed(job.name).map((a) => threadId(a.getAttribute("href"))));
      if (ids.size < 2) return c;
      if (!threadId(job.url) && sameItem(job, c.list.getAttribute("aria-label"))) return c;
      return null;
    }
    // 6.8.0: the exact conversation address is proof enough, also when the name on the page is written differently (or no name is known):
    // Facebook puts the conversation's own number in the address of the page when that chat is open in the main part of the screen
    const tid = threadId(job.url);
    if (tid && threadId(location.href) === tid) {
      const main = boxes.filter((c) => c.closest('[role="main"]'));
      if (main.length === 1) {
        const list = listOf(main[0]) || main[0].closest('[role="main"]');
        if (list && !otherPerson(job, list) && proven(job, list)) return { composer: main[0], list: list };
      }
    }
    // 6.9.2: the row of this customer was pressed and the open chat carries exactly the same title ("name \u00b7 listing")
    if (job.pickedTitle && (!job.pickedId || threadId(location.href) === job.pickedId)) {
      const main = boxes.filter((c) => c.closest('[role="main"]'));
      if (main.length === 1) {
        const m = main[0].closest('[role="main"]');
        if (!otherPerson(job, listOf(main[0]) || m) && proven(job, listOf(main[0]) || m) && squash(m.innerText).includes(squash(job.pickedTitle))) return { composer: main[0], list: listOf(main[0]) || m };
      }
    }
    return null;
  }

  // the chat list: open the customer's conversation by name
  function rowsNamed(name) {
    return Array.from(document.querySelectorAll('a[href*="/t/"]')).filter((a) => {
      const first = String(a.innerText || "").split("\n").map(clean).filter(Boolean)[0] || "";
      return low(first.split(" \u00b7 ")[0]) === low(name);
    });
  }
  // 6.8.0: rows of the chat list by the conversation's own number (the safest way to pick the customer)
  function rowsById(id) {
    if (!id) return [];
    return Array.from(document.querySelectorAll('a[href*="/t/"]')).filter((a) => threadId(a.getAttribute("href")) === id && visible(a) && !isMarketplaceWord(a));
  }
  // 6.9.1: the "Marketplace" folder of Messenger. On the real page it is a ROW at the top of the chat list (the word Marketplace, a small shop picture and the time),
  // and the real link is INSIDE that row. 6.9.0 found the row (the outer box) and clicked the box, which does nothing: the click must go to the link inside.
  // So: all things on the LEFT side of the page that are called "Marketplace" are collected, the real link / button is preferred to a box around it,
  // and the click is a whole press (pointer down, up, click) at the middle of the thing, like a hand does it.
  const CLICKABLE = 'a, button, [role="button"], [role="tab"], [role="link"], [role="menuitem"], [role="option"], [role="radio"], [role="row"], [role="listitem"], [role="gridcell"]';
  const INNER = 'a[href], [role="link"], [role="button"], [role="tab"], button';
  const leftSide = (e) => {
    const r = e.getBoundingClientRect();
    const vw = window.innerWidth || 1200;
    return r.width > 0 && r.height > 0 && r.right > 0 && r.left + r.width / 2 < Math.min(480, vw * 0.4);
  };
  const rankOf = (e) => {
    const role = e.getAttribute("role") || "";
    if (e.tagName === "A" && e.getAttribute("href")) return 0;
    if (role === "link") return 1;
    if (e.tagName === "BUTTON" || /^(button|tab|menuitem|option|radio)$/.test(role)) return 2;
    return 3; // a box around the real thing (row, list item, cell)
  };
  const isMarketplaceWord = (e) => {
    const lab = clean(e.getAttribute("aria-label") || "");
    const txt = String(e.innerText || "");
    if (txt.length > 80) return false; // a big box with many things in it
    const head = clean(txt.split("\n")[0]).split(/\s*[\u00b7\u2022]\s*/)[0];
    return /^marketplace$/i.test(lab) || /^marketplace$/i.test(head);
  };
  // every Marketplace folder candidate, the best first
  function marketplaceCands() {
    let all = [];
    try {
      all = Array.from(document.querySelectorAll(CLICKABLE)).filter((e) => {
        if (!visible(e) || e.closest('[role="banner"]') || !leftSide(e)) return false;
        const href = e.getAttribute("href") || "";
        if (href) {
          try {
            const u = new URL(href, location.href);
            if (u.origin !== location.origin || /\/marketplace\/(item|category|you|create|search)/i.test(u.pathname)) return false; // a listing or the Marketplace itself: leaves Messenger
          } catch (e2) {
            return false;
          }
        }
        return isMarketplaceWord(e);
      });
    } catch (e) {
      return [];
    }
    // a box that holds a better candidate is dropped (the link inside it is the thing to press)
    const keep = all.filter((c) => !all.some((o) => o !== c && c.contains(o) && rankOf(o) <= rankOf(c)));
    return keep.sort((x, y) => rankOf(x) - rankOf(y));
  }
  const marketplaceButton = () => marketplaceCands()[0] || null;
  // what is really pressed: the link / button inside a box
  function pressTarget(el) {
    if (!el) return null;
    if (rankOf(el) < 3) return el;
    const inner = Array.from(el.querySelectorAll(INNER)).find((x) => visible(x));
    return inner || el;
  }
  // a whole press at the middle of the thing: pointer down, up, click. Never both this and a plain click (that would press twice).
  function press(el) {
    if (!el) return false;
    try {
      try {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch (e) {
        /* fine */
      }
      const r = el.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2);
      const y = Math.round(r.top + r.height / 2);
      const top = document.elementFromPoint(x, y);
      const tgt = top && (top === el || el.contains(top)) ? top : el; // the thing under the finger, when it belongs to this link
      const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: 1, detail: 1 };
      const ptr = Object.assign({ pointerId: 1, pointerType: "mouse", isPrimary: true }, base);
      const fire = (type, ev, init) => tgt.dispatchEvent(new ev(type, Object.assign({}, init)));
      fire("pointerover", PointerEvent, Object.assign({}, ptr, { buttons: 0 }));
      fire("mouseover", MouseEvent, Object.assign({}, base, { buttons: 0 }));
      fire("pointerdown", PointerEvent, ptr);
      fire("mousedown", MouseEvent, base);
      try {
        el.focus({ preventScroll: true });
      } catch (e) {
        /* fine */
      }
      fire("pointerup", PointerEvent, Object.assign({}, ptr, { buttons: 0 }));
      fire("mouseup", MouseEvent, Object.assign({}, base, { buttons: 0 }));
      fire("click", MouseEvent, Object.assign({}, base, { buttons: 0 }));
      return true;
    } catch (e) {
      try {
        el.click();
        return true;
      } catch (e2) {
        return false;
      }
    }
  }
  // 6.9.2: the customer's rows in the list on screen, whatever they are made of (a link, or a box / button without any address): "Hamid \u00b7 26 kva generator asap".
  // Only rows with the listing in the title count here (that is how Marketplace chats are written), so a friend with the same name is never taken.
  // the lines of a row: what is seen, the label, and every little text in it (a background tab may not have drawn the row yet)
  function linesOf(e) {
    const out = String(e.innerText || "").split("\n");
    [e].concat(Array.from(e.querySelectorAll("[aria-label]"))).forEach((x) => x.getAttribute("aria-label") && out.push(x.getAttribute("aria-label")));
    e.querySelectorAll('[dir="auto"], span').forEach((x) => out.push(x.textContent));
    return Array.from(new Set(out.map(clean).filter(Boolean))).slice(0, 60);
  }
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ONLYTIME = /^(now|just now|active.*|\d+\s*[a-z]{1,3})$/i;
  // "name . listing" of this row, or "". Words in front of the name ("Unread message:") do not matter.
  function titleOf(e, name) {
    const nm = clean(name);
    if (!nm) return "";
    const re = new RegExp("(?:^|[^\\p{L}\\p{N}])(" + esc(nm).replace(/ /g, "\\s+") + "\\s*[\\u00b7\\u2022\\u2027\\u22c5]\\s*(.+))$", "iu");
    const lines = linesOf(e);
    for (const l of lines) {
      const m = re.exec(l);
      if (m && !ONLYTIME.test(m[2]) && m[1].length < 160) return clean(m[1]);
    }
    // the name, the dot and the listing on lines of their own
    const seen = String(e.innerText || e.textContent || "").split("\n").map(clean).filter(Boolean);
    for (let i = 0; i < Math.min(4, seen.length); i++) {
      if (squash(seen[i]) !== squash(nm) || !/^[\u00b7\u2022]/.test(seen[i + 1] || "")) continue;
      const rest = clean(seen[i + 1].replace(/^[\u00b7\u2022]\s*/, "") || seen[i + 2]);
      if (rest && !ONLYTIME.test(rest)) return seen[i] + " \u00b7 " + rest;
    }
    return "";
  }
  const textOf = (e) => String(e.innerText || "") || String(e.textContent || "");
  const inChatPane = (e) => {
    const m = e.closest('[role="main"]');
    return !!m && m.getBoundingClientRect().left > 150; // the chat itself, not the list
  };
  // all the rows of the list on screen (without the Marketplace row itself)
  function listRows() {
    const all = Array.from(document.querySelectorAll(CLICKABLE)).filter(
      (e) => visible(e) && leftSide(e) && !e.closest('[role="banner"]') && !inChatPane(e) && !/\/marketplace\//.test(e.getAttribute("href") || "") && textOf(e).length > 2 && textOf(e).length < 500 && !isMarketplaceWord(e)
    );
    return all.filter((c) => !all.some((o) => o !== c && ((c.contains(o) && rankOf(o) <= rankOf(c) && squash(textOf(o)).length * 2 > squash(textOf(c)).length) || (o.contains(c) && rankOf(o) < rankOf(c)))));
  }
  function customerRows(job, byText) {
    if (!job.name) return [];
    const list = listRows();
    let rows = list.map((e) => ({ el: e, title: titleOf(e, job.name) })).filter((x) => x.title);
    if (!rows.length && byText) {
      // the title is written in a way we do not know: the row that names the customer AND shows the listing or his own message
      const nm = new RegExp("(^|[^\\p{L}\\p{N}])" + esc(clean(job.name)).replace(/ /g, "\\s+") + "($|[^\\p{L}\\p{N}])", "iu");
      const said = squash(job.customerText).slice(0, 25);
      rows = list
        .filter((e) => {
          // the title is written in the usual way but with another name ("Jack Smith \u00b7 ..." for "Jack"): somebody else
          const m = /^(.+?)\s*[\u00b7\u2022]\s*(.+)$/.exec(clean(String(e.innerText || "").split("\n")[0]));
          if (m && !ONLYTIME.test(m[2]) && squash(m[1]) !== squash(job.name)) return false;
          const t = linesOf(e).join(" | ");
          return nm.test(t) && (sameItem(job, t) || (said.length > 5 && squash(t).includes(said)));
        })
        .map((e) => ({ el: e, title: "" }));
    }
    if (rows.length > 1) {
      const it = rows.filter((x) => sameItem(job, x.title || textOf(x.el)));
      if (it.length) rows = it;
    }
    if (rows.length > 1) {
      // still two: the one whose last message in the list is his
      const his = rows.filter((x) => piecesOf(job).some((t) => linesOf(x.el).some((l) => { const w = squash(bare(l.replace(/\s*[\u00b7\u2022]\s*[^\u00b7\u2022]{1,14}$/, ""), job.name)); return w === t || (t.length >= 10 && w.startsWith(t)); })));
      if (his.length === 1) rows = his;
    }
    return rows;
  }
  // for the status page: how each row looks to the program (N = name in it, D = "name . listing" title, I = listing, T = his message). No names, no texts.
  function shape(job) {
    try {
      return listRows().slice(0, 8).map((e) => {
        const t = linesOf(e).join(" | ");
        const said = squash(job.customerText).slice(0, 25);
        return describe(e).replace(/@.*$/, "@") + (squash(t).includes(squash(job.name)) ? "N" : "") + (titleOf(e, job.name) ? "D" : "") + (sameItem(job, t) ? "I" : "") + (said && squash(t).includes(said) ? "T" : "") + String(e.innerText || "").split("\n").length;
      }).join(",");
    } catch (e) {
      return "?";
    }
  }
  // one row is pressed in another way each time
  function pressRow(el, n) {
    const t = pressTarget(el);
    if (n % 3 === 1) {
      try {
        t.click();
      } catch (e) {
        /* fine */
      }
      return "click";
    }
    if (n % 3 === 2) {
      try {
        t.focus({ preventScroll: true });
      } catch (e) {
        /* fine */
      }
      pressEnter(t);
      return "enter";
    }
    press(t);
    return "press";
  }
  // short, harmless description of an element (no names, no texts): tag, role, where its link goes
  function describe(el) {
    if (!el) return "none";
    const h = String(el.getAttribute("href") || "").replace(/^https?:\/\/[^/]+/, "");
    const role = el.getAttribute("role");
    return el.tagName.toLowerCase() + (role ? "[" + role + "]" : "") + (h ? "@" + h.slice(0, 26) : "");
  }
  // the list of rows on screen as one short fingerprint: it changes when another list (the Marketplace folder) is shown
  const rowSig = () =>
    location.pathname.slice(0, 40) + "#" + Array.from(document.querySelectorAll('a[href*="/t/"]')).slice(0, 14).map((a) => (a.getAttribute("href") || "").slice(0, 40)).join(",");
  // where the Marketplace folder itself leads (a full address), when it is a link
  function folderHref() {
    const el = marketplaceCands().map(pressTarget).find((x) => x && x.getAttribute && x.getAttribute("href"));
    if (!el) return "";
    try {
      const u = new URL(el.getAttribute("href"), location.href);
      return u.origin === location.origin && u.href !== location.href ? u.href : "";
    } catch (e) {
      return "";
    }
  }
  // nudge the chat list down, so that a customer further down is drawn (the list loads more when it is scrolled)
  function scrollList() {
    try {
      const a = document.querySelector('a[href*="/t/"]');
      for (let el = a && a.parentElement; el && el !== document.body; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
          el.scrollTop += Math.max(200, Math.round(el.clientHeight * 0.8));
          return true;
        }
      }
    } catch (e) {
      /* fine */
    }
    return false;
  }
  // "This page isn't available" and the like. Only counted when no chat box is on the page at all.
  const NOTFOUND = /this (page|content) isn.t available|link you followed may be broken|page not found|content not found|content isn.t available/i;
  function notFound() {
    if (composers().length) return false;
    const main = document.querySelector('[role="main"]') || document.body;
    return NOTFOUND.test(clean(document.title) + " " + clean((main && main.innerText) || "").slice(0, 600));
  }
  // what the page looked like: shown on the status page, so that a chat that cannot be opened can be understood. No names, no message texts.
  // the rows of the list with a listing in the title: how many, and what the first one is made of (no names)
  function leftRows() {
    const r = Array.from(document.querySelectorAll(CLICKABLE)).filter((e) => visible(e) && leftSide(e) && !e.closest('[role="banner"], [role="main"]') && /\S\s*[\u00b7\u2022]\s*\S/.test(String(e.innerText || "").split("\n")[0]));
    return r.length + (r[0] ? "/" + describe(r[0]) : "");
  }
  function look() {
    try {
      const rail = Array.from(document.querySelectorAll('a, button, [role="button"], [role="tab"], [role="link"]'))
        .filter((e) => visible(e) && !e.closest('[role="banner"]') && leftSide(e) && !/\/t\//.test(e.getAttribute("href") || ""))
        .map((e) => clean(e.getAttribute("aria-label") || String(e.innerText || "").split("\n")[0]).slice(0, 12))
        .filter(Boolean);
      return (
        "path=" + location.pathname.slice(0, 40) + " boxes=" + composers().length + " rows=" + document.querySelectorAll('a[href*="/t/"]').length +
        " main1=" + (document.querySelector('[role="main"] [contenteditable="true"]') ? 1 : 0) + " dots=" + leftRows() + " nf=" + (notFound() ? 1 : 0) + " mk=" + describe(marketplaceButton()) + " lists=" + document.querySelectorAll('[aria-label^="Messages in conversation"]').length +
        " main=" + (document.querySelector('[role="main"]') ? 1 : 0) + " left=" + Array.from(new Set(rail)).slice(0, 10).join("|")
      );
    } catch (e) {
      return "";
    }
  }

  // ---------- reading the conversation ----------
  function parseRow(t) {
    t = clean(t).replace(/^enter\s*,?\s*/i, "");
    let m = /^(?:message\s+)?sent\s+[\s\S]{0,40}?\s+by\s+([^:]{1,60}):\s*([\s\S]*)$/i.exec(t);
    if (m) return { you: /^you$/i.test(clean(m[1])), text: clean(m[2]) };
    m = /^you(?:\s+sent)?\s*:\s*([\s\S]*)$/i.exec(t);
    if (m) return { you: true, text: clean(m[1]) };
    return null;
  }
  // 6.9.7: the messages of a chat as pieces of the page: the rows, or (when the page has no rows) every element that holds text itself
  const ownText = (e) => Array.from(e.childNodes).some((n) => n.nodeType === 3 && clean(n.nodeValue));
  function unitsOf(list) {
    const rows = Array.from(list.querySelectorAll('[role="row"]'));
    if (rows.length) return rows;
    const autos = Array.from(list.querySelectorAll('[dir="auto"]'));
    return autos.length ? autos : Array.from(list.querySelectorAll("div, span, p")).filter(ownText);
  }
  // the texts of one message: marked ones first, else every little text in it
  function textsOf(unit) {
    const see = (x) => clean(x.innerText || x.textContent);
    let t = Array.from(unit.querySelectorAll('[dir="auto"]')).map(see).filter(Boolean);
    if (!t.length) t = Array.from(unit.querySelectorAll("div, span, p")).filter(ownText).map(see).filter(Boolean);
    return t.length ? t : [see(unit)].filter(Boolean);
  }
  function messagesOf(list) {
    const out = [];
    unitsOf(list).forEach((row) => {
      const texts = textsOf(row);
      let pm = null;
      for (const s of [row.getAttribute("aria-label") || ""].concat(texts)) {
        pm = s ? parseRow(s) : null;
        if (pm) break;
      }
      if (!pm) pm = { you: /^you sent/i.test(clean(row.innerText)), text: texts.length ? texts[texts.length - 1] : "" };
      if (pm.text) out.push(pm);
    });
    return out;
  }
  function employeeAnswer(list, job) {
    const msgs = messagesOf(list);
    const want = piecesOf(job).pop() || "";
    let at = -1;
    for (let i = msgs.length - 1; i >= 0 && want; i--) {
      const have = squash(msgs[i].text);
      if (!msgs[i].you && have && (have.startsWith(want) || (have.length >= 8 && want.startsWith(have)))) {
        at = i;
        break;
      }
    }
    const after = at >= 0 ? msgs.slice(at + 1) : msgs.slice(-1);
    const ours = (job.ownSent || []).map(squash);
    const mine = after.filter((m) => m.you && ours.indexOf(squash(m.text)) === -1);
    return mine.length ? mine[mine.length - 1].text : "";
  }
  const count = (hay, needle) => (needle ? hay.split(needle).length - 1 : 0);

  // ---------- writing and sending ----------
  function selectIn(el) {
    el.focus();
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(r);
  }
  function type(el, text) {
    selectIn(el);
    window.getSelection().collapseToEnd();
    String(text).split("\n").forEach((line, i) => {
      if (i > 0 && !document.execCommand("insertLineBreak")) document.execCommand("insertParagraph");
      if (line) document.execCommand("insertText", false, line);
    });
  }
  function empty(el) {
    selectIn(el);
    document.execCommand("delete");
  }
  const left = (el) => clean(el.innerText);
  function pressEnter(el) {
    el.focus();
    ["keydown", "keypress", "keyup"].forEach((t) => el.dispatchEvent(new KeyboardEvent(t, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true })));
  }
  function sendButton(composer) {
    let el = composer;
    for (let i = 0; i < 8 && el; i++) {
      el = el.parentElement;
      const b = el && el.querySelector('[aria-label="Press enter to send" i], [aria-label="Send" i], [aria-label="Send message" i]');
      if (b) return b;
    }
    return null;
  }
  async function waitFor(fn, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(300);
    }
    return fn();
  }

  // bring the customer's own conversation on screen
  // 6.8.0: a page that says "not available" is given up at once (the next address is tried). The messages are in the MARKETPLACE folder of Messenger, so
  // that folder is opened first, the moment Messenger shows; the customer is then picked from it by the conversation's own number, or else by name.
  // The normal search of Messenger is never used.
  // 6.9.1: the folder is a row of the chat list: the link INSIDE it is pressed (a whole press, see press()). When the list does not change after a press, the next way is
  // tried (another press, a plain click); after three tries the folder's own address is handed back ("folder"), so that the program opens it as a page. Every try is noted in "trail".
  async function openChat(job, direct, ms) {
    const start = Date.now();
    let chat = null;
    let clicked = 0;
    let gone = 0;
    let tries = 0; // presses on the folder
    let sigBefore = ""; // the list before the last press
    let lastEl = null; // the thing pressed last
    let opened = 0; // when the folder showed its own list
    let gap = 1500; // a click on a row needs time to open the chat; the folder shows its list sooner
    const trail = [];
    const tid = threadId(job.url);
    let rowTries = 0; // presses on the customer's row
    let picked = ""; // the address of the customer's row
    const fail = (reason) => ({ reason: reason, detail: "trail=" + (trail.join(",") || "-") + " shape=" + shape(job) + " " + look(), folder: picked || folderHref(), picked: picked });
    const pick = (el, title, how) => {
      const id = threadId(el.getAttribute("href"));
      if (title) job.pickedTitle = title;
      job.pickedId = id;
      if (id) {
        picked = new URL(el.getAttribute("href"), location.href).href;
        job.url = picked; // from now on this is the customer's address
      }
      trail.push(how + "-" + pressRow(el, rowTries++) + ":" + describe(el));
      gap = 4000;
    };
    while (Date.now() - start < ms) {
      if (/\/(checkpoint|login|recover)/i.test(location.pathname) || document.querySelector('input[name="pass"]')) return { reason: "login" };
      chat = findChat(job, direct);
      if (chat) break;
      if (Date.now() - start > 2500) {
        if (notFound()) {
          gone = gone || Date.now();
          if (Date.now() - gone > 1500) return fail("notfound");
        } else gone = 0;
      }
      if ((job.name || tid) && Date.now() - start > (direct ? 6000 : 1000) && Date.now() - clicked > gap) {
        const byId = rowsById(tid);
        const mine = byId.length ? [] : customerRows(job, !!(opened || !marketplaceCands().length));
        const heading = () => Array.from(document.querySelectorAll('h1, h2, [role="heading"]')).some((e) => visible(e) && leftSide(e) && /^marketplace$/i.test(clean(e.innerText)));
        const cands = marketplaceCands();
        // 6.9.2: any change of the list after a press means that the folder is open. The Marketplace row may stay in the page behind it (seen on the real page), and pressing
        // it again would shut the folder. It is only pressed again when the customer did not show up for 8 seconds.
        if (sigBefore && !opened && (rowSig() !== sigBefore || heading() || !cands.length)) {
          opened = Date.now();
          trail.push("open@" + tries);
        } else if (opened && cands.length && !heading() && Date.now() - opened > 8000 && !rowTries) {
          opened = 0;
          sigBefore = "";
        }
        if (byId.length) {
          pick(byId[0], titleOf(byId[0], job.name), "id"); // the conversation's own number: exact
        } else if (mine.length === 1) {
          pick(mine[0].el, mine[0].title, "row");
        } else if (mine.length > 1 && (opened || !cands.length)) {
          return { reason: "samename" };
        } else if (cands.length && !opened) {
          // the folder is not open yet: press it (again, in another way, when the list did not change)
          const el = cands[0];
          const target = pressTarget(el);
          lastEl = el;
          sigBefore = rowSig();
          tries++;
          let how = "press";
          if (tries % 3 === 2) {
            how = "box";
            press(el); // the box around it
          } else if (tries % 3 === 0) {
            how = "click";
            try {
              target.click();
            } catch (e) {
              /* fine */
            }
          } else press(target);
          trail.push(how + ":" + describe(target));
          if (tries >= 3 && folderHref()) return fail("nochat"); // pressing does not help: the program opens the folder's address itself
          gap = 3500;
        } else {
          // by name, in the list that is on screen (after the folder was opened, or when this Messenger has no such folder to open)
          let rows = job.name && (opened || !cands.length) ? rowsNamed(job.name) : [];
          const idsOf = (r) => new Set(r.map((a) => threadId(a.getAttribute("href"))));
          if (idsOf(rows).size > 1) rows = rows.filter((a) => sameItem(job, String(a.innerText || "").split("\n")[0])); // two customers of this name: the one who asked about this listing
          if (idsOf(rows).size > 1 || (!rows.length && idsOf(rowsNamed(job.name)).size > 1 && (opened || !cands.length))) return { reason: "samename" };
          if (rows[0]) {
            pick(rows[0], "", "name");
          } else {
            if (opened && Date.now() - opened > 3000 && scrollList()) trail.push("scroll");
            gap = 1500;
          }
        }
        clicked = Date.now();
        if (rowTries >= 4 && picked) {
          await sleep(3000);
          chat = findChat(job, direct);
          if (chat) break;
          return fail("nochat"); // the program opens the customer's own address as a page
        }
      }
      await sleep(500);
    }
    return chat ? { chat: chat } : fail("nochat");
  }

  // 6.9.9: what the customer wrote since our last answer, oldest first. Only rows that Facebook itself labels "Message sent ... by <his name>: ..." count: a notice of
  // Facebook ("started this chat", "Rate ...") is never taken for his words. Nothing labelled = nothing said here (the last message comes from the list as before).
  // 6.9.11: { said: [words], saidAt: [the time Facebook writes with each, as it stands there: "15:45", "Today at 3:45 PM"] }
  function saidSince(list, name) {
    const none = { said: [], saidAt: [] };
    try {
      const first = squash(clean(name).split(" ")[0]);
      if (!first) return none;
      let out = [];
      unitsOf(list).forEach((row) => {
        const texts = [row.getAttribute("aria-label") || ""].concat(Array.from(row.querySelectorAll("[aria-label]")).slice(0, 6).map((e) => e.getAttribute("aria-label")), textsOf(row)).filter(Boolean);
        if (texts.some((t) => /^you sent/i.test(clean(t)) || (parseRow(t) || {}).you) || /^you sent/i.test(clean(row.innerText))) {
          out = [];
          return;
        }
        for (const t of texts) {
          const m = /^(?:message\s+)?sent\s+([\s\S]{0,40}?)\s+by\s+([^:]{1,60}):\s*([\s\S]*)$/i.exec(clean(t).replace(/^enter\s*,?\s*/i, ""));
          if (!m || squash(m[2].split(" ")[0]) !== first || !clean(m[3])) continue;
          out.push({ t: clean(m[3]).slice(0, 600), w: clean(m[1]).slice(0, 40) });
          break;
        }
      });
      out = out.slice(-8);
      return { said: out.map((x) => x.t), saidAt: out.map((x) => x.w) };
    } catch (e) {
      return none;
    }
  }
  window.mmSaid = saidSince; // used by content.js

  // ---------- 6.9.9: the customers' chats are in the Marketplace FOLDER of Messenger: it is opened and its rows are read ----------
  const mkUnreadRow = (el) => !!el && (/unread|\bnew message/i.test(textOf(el)) || !!el.querySelector('[aria-label="Mark as read" i], [aria-label^="Unread" i]'));
  // "Sam \u00b7 26 kva generator": a row of a customer
  const customerRow = (e) => {
    const m = /^(.+?)\s+[\u00b7\u2022]\s+(.+)$/.exec(clean(String(e.innerText || "").split("\n").map(clean).filter((l) => l && !/^unread message:?$/i.test(l))[0]));
    return !!m && !ONLYTIME.test(m[2]);
  };
  // minutes since the last message of a row (from its little time "3m", "now"); 9999 = older or not written
  function minutesOf(e) {
    for (const l of linesOf(e)) {
      const m = /(?:^|[\u00b7\u2022]\s*)(now|just now|(\d{1,2})\s*(?:m|min|mins))$/i.exec(l);
      if (m) return m[2] ? Number(m[2]) : 0;
    }
    return 9999;
  }
  // a narrow window draws the chat list over the whole width: then "the left side" says nothing, and the links of the list are taken as they are
  const wideRows = () => Array.from(document.querySelectorAll('a[href*="/t/"]')).filter((a) => visible(a) && !inChatPane(a) && !a.closest('[role="banner"]'));
  const folderCands = () => {
    const c = marketplaceCands();
    return c.length ? c : wideRows().filter(isMarketplaceWord);
  };
  function rowsNow() {
    const out = [];
    let list = listRows();
    if (!list.length) list = wideRows().filter((a) => !isMarketplaceWord(a));
    list.forEach((e) => {
      const t = pressTarget(e);
      const href = (t && t.getAttribute && t.getAttribute("href")) || "";
      const r = window.mmChatRow ? window.mmChatRow(e, /\/t\//.test(href) ? new URL(href, location.href).href : "") : null;
      if (r) out.push(Object.assign(r, { min: minutesOf(e), cust: customerRow(e) }));
    });
    return out;
  }
  async function readFolder(inside) {
    const start = Date.now();
    const trail = [];
    const heading = () => Array.from(document.querySelectorAll('h1, h2, [role="heading"]')).some((e) => visible(e) && leftSide(e) && /^marketplace$/i.test(clean(e.innerText)));
    let plain = [];
    let mkUnread = false;
    let state = inside ? "open" : "";
    let tries = 0;
    let pressedAt = 0;
    let sig = "";
    while (!state && Date.now() - start < 26000) {
      if (/\/(checkpoint|login|recover)/i.test(location.pathname) || document.querySelector('input[name="pass"]')) return { type: "folder", state: "login", rows: [], chats: [] };
      const cands = folderCands();
      const rows = rowsNow();
      if (!tries) {
        if (rows.length) plain = rows;
        mkUnread = mkUnread || cands.some(mkUnreadRow);
        if (rows.some((r) => r.cust) && heading()) state = "open"; // the page came up inside the folder
        else if (cands.length && Date.now() - start > 1500) {
          // fall through: press it
        } else {
          if (!cands.length && rows.length && Date.now() - start > 7000) state = "none"; // this Messenger has no such folder: all chats are in the one list
          await sleep(500);
          continue;
        }
      } else if (rowSig() !== sig || (heading() && !cands.length)) state = "open";
      if (state) break;
      if (tries && Date.now() - pressedAt < 3500) {
        await sleep(300);
        continue;
      }
      if (tries >= 3 || !cands.length) break;
      const target = pressTarget(cands[0]);
      sig = rowSig();
      tries++;
      pressedAt = Date.now();
      if (tries === 2) press(cands[0]);
      else if (tries === 3) {
        try {
          target.click();
        } catch (e) {
          /* fine */
        }
      } else press(target);
      trail.push(tries + ":" + describe(target));
      await sleep(600);
    }
    const all = new Map();
    const take = () => rowsNow().forEach((r) => all.set((r.url || r.name + "|" + r.item).toLowerCase(), r));
    if (state === "open") {
      // the rows arrive a moment later: wait until the list is there and stands still
      let last = "";
      let still = 0;
      for (let i = 0; i < 24 && still < 3; i++) {
        await sleep(500);
        const now = rowsNow().map((r) => r.url + r.name + r.text).join("|");
        still = now && now === last ? still + 1 : 0;
        last = now;
      }
      take();
      // more than one screen of unread chats: go on down while the bottom rows are still unread
      for (let i = 0; i < 6; i++) {
        const r = rowsNow();
        if (!r.length || !r.slice(-3).some((x) => x.unread) || !scrollList()) break;
        await sleep(1200);
        const n = all.size;
        take();
        if (all.size === n) break;
      }
      if (!all.size && !inside) state = "stuck";
    }
    if (!state) state = tries ? "stuck" : plain.length ? "none" : "";
    const folder = Array.from(all.values());
    if (inside && !folder.length) state = "stuck";
    // an own address: the folder row without a press result is opened as a page by the program
    const href = state === "stuck" && !inside ? folderHref() : "";
    let un = folder.filter((r) => r.unread);
    // the folder has nothing marked as unread (Facebook may take the mark away the moment Messenger opens): the customers who wrote in the last minutes are taken
    if (state === "open" && !un.length) un = folder.filter((r) => !r.you && r.min <= 15);
    const plainUn = plain.filter((r) => r.unread);
    const out = (r, mp, src) => ({ name: clean(r.name).slice(0, 80), text: clean(r.text).slice(0, 600), you: !!r.you, item: clean(r.item).slice(0, 90), price: 0, url: r.url || "", grp: mp ? false : !!r.grp, mp: mp ? 1 : 0, src: src, ago: r.ago });
    const seen = new Set();
    const uniq = (l) => l.filter((r) => { const k = (r.url || r.name).toLowerCase(); return !seen.has(k) && seen.add(k); });
    return {
      type: "folder", state: state, href: href, mkUnread: mkUnread, trail: trail.join(","), folderRows: folder.length, folderUnread: folder.filter((r) => r.unread).length,
      anyUnread: folder.some((r) => r.unread) || plainUn.length > 0, fresh: folder.concat(plain).some((r) => r.min <= 30),
      chats: uniq(un.map((r) => out(r, true, "unread")).concat(plainUn.map((r) => out(r, false, "unread")))).slice(0, 60),
      rows: folder.concat(plain).map((r) => ({ name: clean(r.name).slice(0, 80), you: !!r.you, url: r.url || "" })).slice(0, 80)
    };
  }

  // Title and price of the listing on top of this customer's chat. 0 = not sure, so nothing is claimed.
  async function readAd(job, direct) {
    const found = await openChat(job, direct, 25000);
    if (!found.chat) return { price: 0, item: "", reason: found.reason, detail: found.detail || "" };
    // two different conversations with this name and we are not sure which one is on screen
    const ids = new Set(rowsNamed(job.name).map((a) => threadId(a.getAttribute("href"))));
    if (ids.size > 1 && !(threadId(job.url) && threadId(location.href) === threadId(job.url))) return { price: 0, item: "", reason: "samename" };
    const look = () => {
      const c = findChat(job, direct);
      return c && window.mmAdNear ? window.mmAdNear(c.list) : { title: "", price: 0 };
    };
    await sleep(2500); // the listing on top may arrive after the messages
    let ad = await waitFor(() => (look().price ? look() : null), 7000);
    if (ad) {
      await sleep(1200);
      const again = look();
      if (again.price !== ad.price) ad = null; // still changing
    }
    const title = (ad && ad.title) || look().title;
    const kva = (t) => (/(\d{1,2}(?:\.\d)?)\s*-?\s*k\s*v\s*a/i.exec(String(t || "")) || [])[1];
    const differs = kva(job.item) && kva(title) && kva(job.item) !== kva(title); // another listing's box
    const cNow = findChat(job, direct);
    return Object.assign({ price: ad && !differs ? ad.price : 0, item: job.item || title }, cNow ? saidSince(cNow.list, job.name) : { said: [], saidAt: [] });
  }

  async function send(job, direct, ms) {
    const found = await openChat(job, direct, ms > 0 ? Math.min(ms, 60000) : 30000);
    let chat = found.chat;
    if (found.reason === "login" || found.reason === "samename") return { ok: false, reason: found.reason };
    if (found.reason === "notfound") return { ok: false, reason: "notfound", detail: found.detail || look(), folder: found.folder || "", picked: found.picked || "" };
    if (!chat) {
      const labels = Array.from(document.querySelectorAll('[aria-label^="Messages"]')).map((e) => e.getAttribute("aria-label").slice(0, 30));
      return { ok: false, reason: "nochat", detail: (found.detail || look()) + " labels=" + labels.slice(0, 2).join(" ; "), folder: found.folder || "", picked: found.picked || "" };
    }
    await sleep(2500); // older messages load
    chat = findChat(job, direct);
    // 6.8.1: Facebook may redraw the page while the older messages load: look again for a few seconds, then open the chat once more
    if (!chat) chat = await waitFor(() => findChat(job, direct), 8000);
    if (!chat) {
      const again = await openChat(job, direct, 15000);
      chat = again.chat || null;
      if (!chat) return { ok: false, reason: again.reason === "notfound" ? "notfound" : "nochat", detail: "lost after it was found: " + (again.detail || look()), folder: again.folder || "", picked: again.picked || "" };
    }
    return deliver(job, chat, () => findChat(job, direct));
  }

  // types the answer into this chat and sends it. "find" looks the same chat up again (Facebook redraws its pages)
  async function deliver(job, chat, find, gave) {
    let composer = chat.composer;
    if (!job.force) {
      const answered = employeeAnswer(chat.list, job);
      if (answered) return { ok: false, reason: "already", last: answered.slice(0, 200) };
    }
    if (left(composer)) return { ok: false, reason: "draft" };

    const needle = squash(job.text);
    const before = count(squash(chat.list.textContent), needle);
    const inList = () => {
      const c = find();
      return !!c && !!needle && count(squash(c.list.textContent), needle) > before;
    };
    const typedAt = Date.now();
    type(composer, job.text);
    await sleep(800);
    // 6.9.3: the person pressed Enter in this very moment: our words have gone already. Never a second time.
    if (!left(composer) && (await waitFor(inList, 3000))) return { ok: true };
    // the person typed a letter in between: our words are taken out, theirs stay
    if (job.pressId && !left(composer) && enterAt >= typedAt) return { ok: true, unconfirmed: true }; // Enter was really pressed: it went, even if the page is slow to show it
    const lines = String(job.text).split("\n").map((t) => t.trim()).filter(Boolean);
    let rest = String(composer.innerText).replace(/\u00a0/g, " ");
    const whole = lines.every((t) => {
      const has = rest.includes(t);
      rest = rest.replace(t, "");
      return has;
    });
    if (job.pressId && squash(composer.innerText) !== needle && whole) {
      rest = rest.replace(/\n+/g, " ").trim();
      empty(composer);
      if (clean(rest)) type(composer, rest);
      return { ok: false, reason: "openbusy" };
    }
    if (squash(composer.innerText) !== squash(job.text) || !left(composer)) {
      empty(composer);
      return { ok: false, reason: "type" };
    }
    // still the same conversation? (the box itself may have been redrawn by Facebook: then the new box of the SAME conversation is used)
    const now = find();
    if (!now) {
      empty(composer);
      return { ok: false, reason: "type", detail: look() };
    }
    if (now.composer !== composer) {
      if (squash(now.composer.innerText) !== squash(job.text)) {
        empty(composer);
        empty(now.composer);
        return { ok: false, reason: "type", detail: "box redrawn " + look() };
      }
      composer = now.composer;
      chat = now;
    }
    let may = null;
    try {
      may = await chrome.runtime.sendMessage({ type: "waPressing", id: job.pressId || job.id });
    } catch (e) {
      may = { ok: false }; // the extension was renewed meanwhile: nobody would know that it was sent
    }
    if (may && may.ok === false) {
      empty(composer);
      return { ok: false, reason: "type", detail: "taken back" };
    }
    pressEnter(composer);
    let gone = await waitFor(() => !left(composer), 2500);
    if (!gone) {
      const b = sendButton(composer);
      if (b) b.click();
      gone = await waitFor(() => !left(composer), 8000);
    }
    if (!gone) {
      empty(composer);
      return { ok: false, reason: "nosend" };
    }
    if (gave) gave(); // the person may write on, in the box where they were
    const list = () => (document.contains(chat.list) ? chat.list : (find() || {}).list);
    const seen = await waitFor(() => !!list() && (needle ? count(squash(list().textContent), needle) > before : true), 12000);
    await sleep(2500);
    const l = list();
    const rows = l ? l.querySelectorAll('[role="row"]') : [];
    const lastRow = rows.length ? rows[rows.length - 1].innerText || "" : "";
    if (/couldn.t send|message not sent|failed to send/i.test(lastRow)) return { ok: false, reason: "fberror" };
    if (!seen) return { ok: true, unconfirmed: true };
    // 6.9.10: standing in the chat is not "sent": Facebook draws it at once and sends it afterwards. Wait for Facebook's own word under it (Sent / Delivered / Seen).
    // 6.9.14: in the person's own open chat (it stays open, so nothing can be cut off half way) no second tab is opened just because no word can be read there:
    // our answer still stands in the chat, Facebook writes neither "Sending" nor "Couldn't send", and the line to Facebook really works at this moment (see lineWorks).
    // Only when one of these is not so, a tab of our own looks it up as before.
    let sawSending = false;
    let quietAt = 0;
    let line = null; // null = not tried yet
    let doubt = "";
    const t0 = Date.now();
    while (Date.now() - t0 < (sawSending ? 60000 : 20000)) {
      if (job.pressId && line === null && !sawSending && Date.now() - t0 > 4000) line = await lineWorks();
      const st = fateOf(list(), job.text);
      if (st === "failed") return { ok: false, reason: "fberror" };
      if (st === "sent") return { ok: true, confirmed: "label" };
      if (st === "sending") {
        sawSending = true;
        quietAt = 0;
      } else if (sawSending) {
        quietAt = quietAt || Date.now();
        if (Date.now() - quietAt > 2500) break; // "Sending" has gone and nothing else is written: looked up on a fresh page
      } else if (line) break;
      await sleep(500);
    }
    if (job.pressId) {
      if (sawSending && !quietAt) doubt = "still sending after a minute";
      else if (!(line || (await lineWorks()))) doubt = "slow or no internet";
      else {
        await sleep(1500);
        const end = fateOf(list(), job.text);
        if (end === "failed") return { ok: false, reason: "fberror" };
        if (end === "sent") return { ok: true, confirmed: "label" };
        if (end === "sending") doubt = "still sending";
        else if (!list() || !unitsOf(list()).slice(-8).some((u) => holdsOurs(u, job.text))) doubt = "the chat was closed or changed";
        else return { ok: true, confirmed: "open" };
      }
      return { ok: true, state: "unknown", doubt: doubt };
    }
    return { ok: true, state: sawSending && !quietAt ? "sending" : "unknown" };
  }
  // Does the line to Facebook work right now? Two empty questions to the page's own site (only the head of an answer, under 1 KB together): both must be answered, each within 3 seconds.
  async function lineWorks() {
    for (let i = 0; i < 2; i++) {
      if (navigator.onLine === false) return false;
      try {
        await fetch(location.origin + "/favicon.ico?mm=" + Date.now(), { method: "HEAD", cache: "no-store", credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(3000) });
      } catch (e) {
        return false;
      }
      if (i === 0) await sleep(1500);
    }
    return true;
  }
  // does this unit of the chat hold our answer? (a short answer must be the whole message; what is marked as the customer's never counts)
  const signs = (t) => clean(t).replace(/\s|\ufe0f/g, "");
  function holdsOurs(unit, text) {
    const want = squash(text);
    const labels = [unit.getAttribute("aria-label") || ""].concat(textsOf(unit)).filter(Boolean);
    const pm = labels.map(parseRow).find(Boolean);
    if (pm && !pm.you) return false;
    const each = labels.concat(pm ? [pm.text] : [], labels.map((t) => t.replace(/^you sent:?\s*/i, "")));
    if (!want) return each.some((t) => signs(t) === signs(text));
    if (each.some((t) => squash(t) === want)) return true;
    return want.length >= 12 && squash(unit.textContent).includes(want);
  }
  // what Facebook writes under / beside our last message: "failed", "sending", "sent" or "" (nothing readable). Only things in our message or after it count.
  function fateOf(l, text) {
    try {
      if (!l) return "";
      const units = unitsOf(l);
      let ours = null;
      units.forEach((u) => holdsOurs(u, text) && (ours = u));
      if (!ours) return "";
      const pane = l.parentElement && l.parentElement !== document.body ? l.parentElement : l;
      const near = Array.from(pane.querySelectorAll("[aria-label], [title], [alt], span, div, title")).filter((e) => (ours.contains(e) || ours.compareDocumentPosition(e) & 4) && !e.closest('[contenteditable="true"]') && !e.querySelector('[contenteditable="true"]'));
      const words = [];
      near.slice(0, 500).forEach((e) => {
        ["aria-label", "title", "alt"].forEach((a) => e.getAttribute(a) && words.push(clean(e.getAttribute(a))));
        if (!e.children.length) words.push(clean(e.textContent));
      });
      const own = squash(text);
      const w = words.filter((t) => t && t.length < 60 && !(squash(t) && own.includes(squash(t))));
      if (w.some((t) => /couldn.t send|message not sent|failed to send|not delivered/i.test(t))) return "failed";
      if (w.some((t) => /^sending\b/i.test(t))) return "sending";
      if (w.some((t) => /^(sent|delivered)(\s+(just now|now|\d.*|at\s.*|today.*|yesterday.*))?$/i.test(t) || /^seen(\s+(by|at|\d).*)?$/i.test(t))) return "sent";
    } catch (e) {
      /* not readable */
    }
    return "";
  }
  // a freshly loaded page: does Facebook have our answer in this chat? "there" / "failed" / "missing" (the chat is open and it is not in it) / "" (the chat could not be opened)
  async function verify(job) {
    const found = await openChat(job, false, 30000);
    if (!found.chat) return { state: "", detail: found.reason };
    const at = () => {
      const c = findChat(job, false);
      if (!c) return null;
      const units = unitsOf(c.list);
      // only what stands after the customer's words this answer is for (an older answer with the same words does not count)
      const parts = piecesOf(job);
      let from = -1;
      units.forEach((u, i) => {
        const pm = [u.getAttribute("aria-label") || ""].concat(textsOf(u)).filter(Boolean).map(parseRow).find(Boolean);
        if ((pm && pm.you) || /^you sent/i.test(clean(textOf(u)))) return;
        if (parts.some((p) => (p.length >= 6 ? squash(u.textContent).includes(p) : textsOf(u).some((t) => squash(t) === p)))) from = i;
      });
      const tail = from >= 0 ? units.slice(from + 1) : units.slice(-6);
      return { n: units.length, ours: tail.some((u) => holdsOurs(u, job.text)), list: c.list };
    };
    let last = -1;
    let still = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 16000) {
      const a = at();
      if (a && a.ours) return { state: fateOf(a.list, job.text) === "failed" ? "failed" : "there" };
      still = a && a.n && a.n === last ? still + 1 : 0;
      last = a ? a.n : -1;
      if (still >= 12) return { state: "missing" }; // the chat stands still for 6 seconds without it
      await sleep(500);
    }
    return { state: last > 0 ? "missing" : "" };
  }

  // ---------- 6.9.3: the customer's chat is already open in a tab of the person: the answer goes in there ----------
  let enterAt = 0; // when a real hand last pressed Enter
  document.addEventListener("keydown", (e) => { if (e.isTrusted && e.key === "Enter") enterAt = Date.now(); }, true);
  let handAt = 0; // when a real hand last typed or pressed here
  ["keydown", "pointerdown", "input", "paste"].forEach((t) => document.addEventListener(t, (e) => { if (e.isTrusted && !delivering) handAt = Date.now(); }, true));
  let delivering = false;
  // the open chat of exactly this customer, or null. Stricter than findChat: this page was not opened by us, so a name alone is never enough.
  // 6.9.4: works for the whole Messenger page AND for the small chat box at the bottom of any Facebook page. "why" collects what did not fit (for the status page, no names, no texts).
  const GENERIC = /^(hi|hiya|hello|hey)?(there|mate)?(yes|no|ok|okay|thanks|thankyou|howmuch(isit|isthis)?|(whatsthe|bestprice|price)|(isthis|isit)?(item|generator)?(still)?available(please|mate)?)?$/;
  // does this chat hold these words of the CUSTOMER (never our own)? A short one ("ok") must be a whole message of his, a longer one may be the beginning
  function customerSaid(list, piece) {
    return unitsOf(list).some((row) => {
      const texts = [row.getAttribute("aria-label") || ""].concat(textsOf(row)).filter(Boolean);
      const pm = texts.map(parseRow).find(Boolean);
      if (pm ? pm.you : /^you sent/i.test(clean(textOf(row)))) return false;
      return texts.concat(pm ? [pm.text] : []).some((t) => squash(t) === piece || (piece.length >= 6 && squash(t).includes(piece)));
    });
  }
  // the customer's words, message by message (a reminder holds several: "1. ...", "2. ...")
  // the list writes a Marketplace message as "Hamid: Is this still available?": the name in front is not part of his words
  function bare(t, name) {
    t = clean(String(t).replace(/^\s*\d{1,2}\.\s+/, ""));
    const m = /^([^:]{1,40}):\s*(\S[\s\S]*)$/.exec(t);
    if (!m || !name) return t;
    const who = squash(m[1]);
    return who && (who === squash(name) || who === squash(clean(name).split(" ")[0])) ? m[2] : t;
  }
  // a photo, a voice message, a call ...: there are no words that could be found again
  const NOWORDS = /\b(sent|shared|started|missed|called|liked|reacted|replied)\b.{0,20}\b(a|an|you|the|to|photo|video|attachment|sticker|gif|voice|location|chat|call)\b/i;
  // a message of signs only (a thumb, a heart): Facebook may draw it as a picture with the sign as its name
  function signsSaid(list, text) {
    const want = clean(text).replace(/\s|\ufe0f/g, "");
    return !!want && unitsOf(list).some((u) => {
      const own = textsOf(u);
      if (own.some((t) => /^you sent/i.test(t) || (parseRow(t) || {}).you) || (parseRow(u.getAttribute("aria-label") || "") || {}).you) return false;
      return own.some((t) => t.replace(/\s|\ufe0f/g, "") === want) || Array.from(u.querySelectorAll("img[alt]")).some((i) => i.alt.replace(/\ufe0f/g, "") === want);
    });
  }
  // 6.9.6: is this open chat really the one the answer is for? The name alone is not enough: his own words must stand in it (or, when there are none, the listing).
  function proven(job, list) {
    const tid = threadId(job.url);
    if (tid && list.closest('[role="main"]') && threadId(location.href) === tid && !job.pickedId) return true;
    const parts = piecesOf(job);
    // the title of this chat names ANOTHER listing than the one he wrote about: somebody else with the same name
    const label = clean(list.getAttribute("aria-label") || "");
    const dot = label.indexOf(" \u00b7 ");
    const wantItem = squash(String(job.item || "").replace(/\u00a3\s?\d[\d,.]*/g, " "));
    const hasItem = dot > 0 ? squash(label.slice(dot + 3)) : "";
    if (wantItem.length > 3 && hasItem.length > 3 && !sameItem(job, label) && !wantItem.includes(hasItem)) {
      const pane = list.closest('[role="main"]') || list;
      if (!sameItem(job, pane.innerText)) return false;
    }
    if (parts.length && !NOWORDS.test(job.customerText)) return parts.some((t) => customerSaid(list, t));
    // signs only: they must stand in the chat too
    if (!parts.length && clean(job.customerText)) return signsSaid(list, bare(job.customerText, job.name));
    // a photo or a voice message: only when the same notice, or a picture of his, stands in it
    if (parts.length && !parts.some((t) => customerSaid(list, t)) && !unitsOf(list).some((u) => u.querySelector("img, video, audio, svg") && !/^you sent/i.test(clean(textOf(u))))) return false;
    if (squash(job.item).length <= 3) return true; // nothing else is known
    const pane = list.closest('[role="main"]') || list;
    return sameItem(job, list.getAttribute("aria-label")) || sameItem(job, pane.innerText);
  }
  function piecesOf(job) {
    return String(job.customerText || "")
      .split("\n")
      .map((t) => squash(bare(t, job.name)).slice(0, 40))
      .filter((t) => t.length >= 2);
  }
  // the frame of one chat: the header with the title, the listing on top, the messages and the box. Never the whole page (other listings live there).
  function frameOf(list, c) {
    let box = list;
    for (let el = list.parentElement; el && el !== document.body; el = el.parentElement) {
      if (el.getAttribute("role") === "main" && !threadId(location.href)) break;
      if (el.querySelector('[role="main"], [role="banner"]') || el.querySelectorAll('[aria-label^="Messages in conversation"]').length > 1) break;
      if (el.querySelectorAll('[contenteditable="true"]').length > 1) break;
      if (!threadId(location.href) && el.getBoundingClientRect().width > 620) break;
      box = el;
    }
    return box.contains(c) ? box : null;
  }
  function openNow(job, why) {
    const note = (t) => why && why.push(t);
    const tid = threadId(job.url);
    const here = threadId(location.href);
    if (!job.name && !tid) return null;
    const parts = piecesOf(job);
    const hits = [];
    composers().forEach((c) => {
      const list = listOf(c);
      if (!list) return;
      const main = c.closest('[role="main"]');
      if (tid && main && here) {
        // both addresses are known: they decide
        if (tid === here && !otherPerson(job, list)) hits.push({ composer: c, list: list });
        else if (squash(nameOf(list)) === squash(job.name)) note("page:other address");
        return;
      }
      if (!job.name || squash(nameOf(list)) !== squash(job.name)) return;
      const kind = main && here ? "page" : "box";
      const box = frameOf(list, c);
      if (!box) return note(kind + ":no frame");
      const label = list.getAttribute("aria-label") || "";
      const said = parts.filter((t) => customerSaid(list, t));
      if (!said.length && !(!parts.length && signsSaid(list, bare(job.customerText || "", job.name)))) return note(kind + ":message not in it");
      // the box may carry its own address (one conversation link): when both are known they must be the same
      const ids = new Set(Array.from(box.querySelectorAll('a[href*="/t/"]')).map((a) => threadId(a.getAttribute("href"))).filter(Boolean));
      if (tid && ids.size === 1) {
        if (!ids.has(tid)) return note(kind + ":other address");
      } else if (squash(job.item).length > 3) {
        // the listing
        if (!sameItem(job, label) && !sameItem(job, box.innerText)) return note(kind + ":other listing");
      } else if (!said.some((t) => t.length >= 10 && !GENERIC.test(t))) return note(kind + ":listing not known"); // only "Is this available?": everybody writes that
      if (customerRows(job).length > 1) return note(kind + ":two rows of this name");
      hits.push({ composer: c, list: list });
    });
    if (hits.length > 1) note("two chats fit");
    return hits.length === 1 ? hits[0] : null;
  }
  // somebody is writing here: up to 20 seconds of waiting, their words are never touched
  async function sendOpen(job) {
    const free = () => {
      const c = openNow(job);
      return c && !left(c.composer) && Date.now() - handAt > 4000 ? c : null;
    };
    if (!openNow(job)) return { ok: false, reason: "notopen" };
    const chat = await waitFor(free, 20000);
    if (!chat) return { ok: false, reason: openNow(job) ? "openbusy" : "notopen" };
    const was = document.activeElement;
    let caret = null; // where exactly their cursor stood
    try {
      const g = window.getSelection();
      if (was && was !== document.body && g.rangeCount && was.contains(g.getRangeAt(0).startContainer)) caret = g.getRangeAt(0).cloneRange();
    } catch (e) {
      /* fine */
    }
    delivering = true;
    let back = false;
    const giveBack = () => {
      if (back) return;
      back = true;
      delivering = false;
      try {
        const f = document.activeElement;
        if (was && was !== document.body && document.contains(was) && (!f || f === document.body || f === chat.composer)) {
          was.focus({ preventScroll: true });
          if (caret && was !== chat.composer) {
            const g = window.getSelection();
            g.removeAllRanges();
            g.addRange(caret);
          }
        }
      } catch (e) {
        /* fine */
      }
    };
    try {
      return await deliver(job, chat, () => openNow(job), giveBack);
    } finally {
      giveBack();
    }
  }

  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg) return;
      if (msg.type === "waReady") sendResponse({ ready: true });
      else if (msg.type === "waOpenChat") {
        let open = false;
        const why = [];
        try {
          open = !!openNow(msg.job, why);
        } catch (e) {
          open = false;
        }
        sendResponse({ open: open, why: why.slice(0, 3).join(", ") });
      } else if (msg.type === "waSendOpen") {
        sendOpen(msg.job).then(sendResponse, (e) => sendResponse({ ok: false, reason: "type", detail: String((e && e.message) || e) }));
        return true;
      } else if (msg.type === "waRead") {
        readAd(msg.job, msg.direct).then(sendResponse, () => sendResponse({ price: 0, item: "" }));
        return true;
      } else if (msg.type === "waVerify") {
        verify(msg.job).then(sendResponse, () => sendResponse({ state: "" }));
        return true;
      } else if (msg.type === "waFolder") {
        readFolder(!!msg.inside).then(sendResponse, (e) => sendResponse({ type: "folder", state: "", err: String((e && e.message) || e).slice(0, 80), rows: [], chats: [] }));
        return true;
      } else if (msg.type === "waSend") {
        send(msg.job, msg.direct, msg.ms).then(sendResponse, (e) => sendResponse({ ok: false, reason: "type", detail: String((e && e.message) || e) }));
        return true;
      }
    });
  } catch (e) {
    /* extension reloaded */
  }
})();
