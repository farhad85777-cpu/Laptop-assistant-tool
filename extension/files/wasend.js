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
    boxes.forEach((c) => {
      const list = listOf(c);
      if (list && job.name && low(nameOf(list)) === low(job.name)) named.push({ composer: c, list: list });
    });
    if (named.length) return named.find((x) => x.composer.closest('[role="main"]')) || named[0];
    // no customer name known: only the exact conversation address will do
    if (!job.name && direct && threadId(job.url) && threadId(location.href) === threadId(job.url)) {
      const main = boxes.filter((c) => c.closest('[role="main"]'));
      if (main.length === 1 && listOf(main[0])) return { composer: main[0], list: listOf(main[0]) };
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
  function openMarketplaceFolder() {
    const el = Array.from(document.querySelectorAll('[role="button"], [role="row"]')).find((e) => visible(e) && clean(String(e.innerText || "").split("\n")[0]) === "Marketplace");
    if (el) el.click();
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
  async function openChat(job, direct, ms) {
    const start = Date.now();
    let chat = null;
    let clicked = 0;
    while (Date.now() - start < ms) {
      if (/\/(checkpoint|login|recover)/i.test(location.pathname) || document.querySelector('input[name="pass"]')) return { reason: "login" };
      chat = findChat(job, direct);
      if (chat) break;
      // wrong or no conversation on screen: pick the customer from the list
      if (job.name && Date.now() - start > (direct ? 9000 : 3000) && Date.now() - clicked > 6000) {
        const rows = rowsNamed(job.name);
        const same = rows.filter((a) => threadId(job.url) && threadId(a.getAttribute("href")) === threadId(job.url));
        const ids = new Set(rows.map((a) => threadId(a.getAttribute("href"))));
        if (!same.length && ids.size > 1) return { reason: "samename" };
        const row = same[0] || rows[0];
        if (row) row.click();
        else openMarketplaceFolder();
        clicked = Date.now();
      }
      await sleep(600);
    }
    return chat ? { chat: chat } : { reason: "nochat" };
  }

  // Title and price of the listing on top of this customer's chat. 0 = not sure, so nothing is claimed.
  async function readAd(job, direct) {
    const found = await openChat(job, direct, 18000);
    if (!found.chat) return { price: 0, item: "", reason: found.reason };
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
    if (!chat) {
      const labels = Array.from(document.querySelectorAll('[aria-label^="Messages"]')).map((e) => e.getAttribute("aria-label").slice(0, 60));
      return { ok: false, reason: "nochat", detail: "boxes=" + composers().length + " labels=" + labels.slice(0, 4).join(" ; ") };
    }
    await sleep(2500); // older messages load
    chat = findChat(job, direct);
    if (!chat) return { ok: false, reason: "nochat" };
    const composer = chat.composer;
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
    // still the same conversation?
    const now = findChat(job, direct);
    if (!now || now.composer !== composer) {
      empty(composer);
      return { ok: false, reason: "type" };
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
