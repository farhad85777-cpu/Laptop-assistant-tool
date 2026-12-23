// Types the owner's WhatsApp answer into the right chat and sends it. Runs only when the background asks.
(function () {
  if (window.top !== window) return;
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const low = (s) => clean(s).toLowerCase();
  // letters and digits only: Facebook may draw emojis as pictures and split lines
  const squash = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

  function findChat(job, direct) {
    const boxes = composers();
    const named = [];
    const want = squash(job.name);
    boxes.forEach((c) => {
      const list = listOf(c);
      if (list && job.name && (low(nameOf(list)) === low(job.name) || (want && squash(nameOf(list)) === want))) named.push({ composer: c, list: list });
    });
    if (named.length) return named.find((x) => x.composer.closest('[role="main"]')) || named[0];
    // 6.8.0: the exact conversation address is proof enough, also when the name on the page is written differently (or no name is known):
    // Facebook puts the conversation's own number in the address of the page when that chat is open in the main part of the screen
    const tid = threadId(job.url);
    if (tid && threadId(location.href) === tid) {
      const main = boxes.filter((c) => c.closest('[role="main"]'));
      if (main.length === 1) {
        const list = listOf(main[0]) || main[0].closest('[role="main"]');
        if (list) return { composer: main[0], list: list };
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
    return Array.from(document.querySelectorAll('a[href*="/t/"]')).filter((a) => threadId(a.getAttribute("href")) === id);
  }
  // the "Marketplace" folder of Messenger: a button, a tab or an icon with only a label. Never a link that leaves Messenger (the Marketplace icon of the top bar).
  function marketplaceButton() {
    const els = Array.from(document.querySelectorAll('a, [role="button"], [role="tab"], [role="link"], [role="row"], [role="menuitem"], [role="option"], [role="radio"], [role="listitem"]'));
    return (
      els.find((e) => {
        if (!visible(e) || e.closest('[role="banner"]')) return false;
        const href = e.getAttribute("href") || "";
        if (href && !/\/messages\//.test(href)) return false; // a link to the Marketplace itself leaves Messenger
        const lab = clean(e.getAttribute("aria-label") || "");
        const first = clean(String(e.innerText || "").split("\n")[0]);
        return /^marketplace$/i.test(lab) || /^marketplace$/i.test(first);
      }) || null
    );
  }
  function openMarketplaceFolder() {
    const el = marketplaceButton();
    if (el) el.click();
    return !!el;
  }
  // "This page isn't available" and the like. Only counted when no chat box is on the page at all.
  const NOTFOUND = /this (page|content) isn.t available|link you followed may be broken|page not found|content not found|content isn.t available/i;
  function notFound() {
    if (composers().length) return false;
    const main = document.querySelector('[role="main"]') || document.body;
    return NOTFOUND.test(clean(document.title) + " " + clean((main && main.innerText) || "").slice(0, 600));
  }
  // what the page looked like: shown on the status page, so that a chat that cannot be opened can be understood
  function look() {
    try {
      const nav = Array.from(document.querySelectorAll('a[aria-label], [role="tab"][aria-label], [role="button"][aria-label]'))
        .filter(visible)
        .map((e) => clean(e.getAttribute("aria-label")).slice(0, 16))
        .filter(Boolean);
      return (
        "path=" + location.pathname.slice(0, 36) + " boxes=" + composers().length + " rows=" + document.querySelectorAll('a[href*="/t/"]').length +
        " nf=" + (notFound() ? 1 : 0) + " mk=" + (marketplaceButton() ? 1 : 0) + " lists=" + document.querySelectorAll('[aria-label^="Messages in conversation"]').length + " main=" + (document.querySelector('[role="main"]') ? 1 : 0) + " nav=" + Array.from(new Set(nav)).slice(0, 7).join("|")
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
  function messagesOf(list) {
    const out = [];
    list.querySelectorAll('[role="row"]').forEach((row) => {
      const texts = Array.from(row.querySelectorAll('[dir="auto"]')).map((x) => clean(x.innerText)).filter(Boolean);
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
    const want = squash(job.customerText).slice(0, 40);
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
  async function openChat(job, direct, ms) {
    const start = Date.now();
    let chat = null;
    let clicked = 0;
    let gone = 0;
    let folderAt = 0; // when the Marketplace folder was opened
    let gap = 1500; // a click on a row needs time to open the chat; the folder shows its list sooner
    const tid = threadId(job.url);
    while (Date.now() - start < ms) {
      if (/\/(checkpoint|login|recover)/i.test(location.pathname) || document.querySelector('input[name="pass"]')) return { reason: "login" };
      chat = findChat(job, direct);
      if (chat) break;
      if (Date.now() - start > 2500) {
        if (notFound()) {
          gone = gone || Date.now();
          if (Date.now() - gone > 1500) return { reason: "notfound", detail: look() };
        } else gone = 0;
      }
      if ((job.name || tid) && Date.now() - start > (direct ? 6000 : 1000) && Date.now() - clicked > gap) {
        const folder = marketplaceButton();
        const byId = rowsById(tid);
        if (byId.length) {
          byId[0].click(); // the conversation's own number: exact
          gap = 5000;
        } else if (folder && (!folderAt || Date.now() - folderAt > 6000)) {
          folder.click(); // Marketplace first (again after a while, when the list did not show the customer)
          folderAt = Date.now();
          gap = 1800;
        } else {
          // by name, in the list that is on screen (after the folder was opened, or when this Messenger has no such folder to open)
          const rows = job.name && (folderAt || !folder) ? rowsNamed(job.name) : [];
          const ids = new Set(rows.map((a) => threadId(a.getAttribute("href"))));
          if (ids.size > 1) return { reason: "samename" };
          if (rows[0]) {
            rows[0].click();
            gap = 5000;
          } else gap = 1500;
        }
        clicked = Date.now();
      }
      await sleep(500);
    }
    return chat ? { chat: chat } : { reason: "nochat", detail: look() };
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
    return { price: ad && !differs ? ad.price : 0, item: job.item || title };
  }

  async function send(job, direct, ms) {
    const found = await openChat(job, direct, ms > 0 ? Math.min(ms, 60000) : 30000);
    let chat = found.chat;
    if (found.reason === "login" || found.reason === "samename") return { ok: false, reason: found.reason };
    if (found.reason === "notfound") return { ok: false, reason: "notfound", detail: found.detail || look() };
    if (!chat) {
      const labels = Array.from(document.querySelectorAll('[aria-label^="Messages"]')).map((e) => e.getAttribute("aria-label").slice(0, 30));
      return { ok: false, reason: "nochat", detail: (found.detail || look()) + " labels=" + labels.slice(0, 2).join(" ; ") };
    }
    await sleep(2500); // older messages load
    chat = findChat(job, direct);
    // 6.8.1: Facebook may redraw the page while the older messages load: look again for a few seconds, then open the chat once more
    if (!chat) chat = await waitFor(() => findChat(job, direct), 8000);
    if (!chat) {
      const again = await openChat(job, direct, 15000);
      chat = again.chat || null;
      if (!chat) return { ok: false, reason: again.reason === "notfound" ? "notfound" : "nochat", detail: "lost after it was found: " + (again.detail || look()) };
    }
    let composer = chat.composer;
    if (!job.force) {
      const answered = employeeAnswer(chat.list, job);
      if (answered) return { ok: false, reason: "already", last: answered.slice(0, 200) };
    }
    if (left(composer)) return { ok: false, reason: "draft" };

    type(composer, job.text);
    await sleep(800);
    if (squash(composer.innerText) !== squash(job.text) || !left(composer)) {
      empty(composer);
      return { ok: false, reason: "type" };
    }
    // still the same conversation? (the box itself may have been redrawn by Facebook: then the new box of the SAME conversation is used)
    const now = findChat(job, direct);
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
    const needle = squash(job.text);
    const before = count(squash(chat.list.textContent), needle);
    await chrome.runtime.sendMessage({ type: "waPressing", id: job.id });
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
    const list = () => (document.contains(chat.list) ? chat.list : (findChat(job, direct) || {}).list);
    const seen = await waitFor(() => !!list() && (needle ? count(squash(list().textContent), needle) > before : true), 12000);
    await sleep(2500);
    const l = list();
    const rows = l ? l.querySelectorAll('[role="row"]') : [];
    const lastRow = rows.length ? rows[rows.length - 1].innerText || "" : "";
    if (/couldn.t send|message not sent|failed to send/i.test(lastRow)) return { ok: false, reason: "fberror" };
    return seen ? { ok: true } : { ok: true, unconfirmed: true };
  }

  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg) return;
      if (msg.type === "waReady") sendResponse({ ready: true });
      else if (msg.type === "waRead") {
        readAd(msg.job, msg.direct).then(sendResponse, () => sendResponse({ price: 0, item: "" }));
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
