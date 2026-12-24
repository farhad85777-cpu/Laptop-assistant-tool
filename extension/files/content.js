// Watches the page title for the unread counter, e.g. "(3) Messenger", and reports it together with
// the account name, the Facebook login state, and who wrote what (best effort).
(function () {
  let reported = null;
  let reportedState = "";
  let debounceTimer = null;
  let followUpTimer = null;
  let account = null;

  function clean(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function readCount() {
    const m = document.title.match(/^\((\d+)\+?\)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  // The name of the Facebook account that is logged in to this Chrome profile.
  // Facebook embeds it in the page data as "CurrentUserInitialData".
  // Returns {name, id} when logged in, {loggedOut:true} when Facebook says nobody is logged in, or null.
  function detectAccount() {
    try {
      const scripts = document.scripts;
      for (let i = 0; i < scripts.length; i++) {
        const t = scripts[i].textContent;
        if (!t) continue;
        const at = t.indexOf("CurrentUserInitialData");
        if (at === -1) continue;
        const chunk = t.slice(at, at + 2500);
        const id = chunk.match(/"(?:USER_ID|ACCOUNT_ID)":"(\d+)"/);
        if (id && id[1] === "0") return { loggedOut: true };
        const nm = chunk.match(/"NAME":"((?:[^"\\]|\\.)*)"/);
        if (!nm) continue;
        const name = clean(JSON.parse('"' + nm[1] + '"'));
        if (name) return { name: name, id: id ? id[1] : "" };
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  // "ok", "loggedout", "checkpoint" or "" when we cannot tell.
  function detectState() {
    try {
      const path = location.pathname.toLowerCase();
      const title = document.title || "";
      if (/\/checkpoint|\/disabled|\/suspended|two_step_verification|\/confirmemail/.test(path)) return "checkpoint";
      if (/(account|profile).{0,20}(disabled|suspended|locked)|confirm your identity|we suspended your account|temporarily locked/i.test(title)) return "checkpoint";
      if (account && account.name) return "ok";
      if (/^\/(login|recover)/.test(path)) return "loggedout";
      if (account && account.loggedOut) return "loggedout";
      if (document.querySelector('input[name="pass"], form[action*="/login"]')) return "loggedout";
    } catch (e) {
      /* ignore */
    }
    return "";
  }

  // The Marketplace item a chat is about: a link to /marketplace/item/... near the open conversation.
  // The listing banner of one open chat: its title and the price on the ad.
  const NOT_TITLE = /^(rs\.?|pkr|usd|\$|₨|£)?\s*[\d.,]+\s*(k|rs\.?|pkr)?$|^£|^(view |see details|mark as |more options|send offer|rate )/i;
  function adNear(list) {
    try {
      let el = list;
      for (let i = 0; i < 12 && el && el !== document.body; i++, el = el.parentElement) {
        if (el !== list && el.querySelector('[role="main"]')) break; // the whole page: other listings live here
        if (el.querySelectorAll('[aria-label^="Messages in conversation"]').length > 1) break; // another chat too
        const links = Array.from(el.querySelectorAll('a[href*="/marketplace/item/"]')).filter((a) => !a.closest('[role="row"]'));
        if (!links.length) continue;
        if (new Set(links.map((a) => (/\/item\/(\d+)/.exec(a.getAttribute("href")) || [])[1])).size > 1) break; // not sure which
        let title = "";
        let price = 0;
        for (const a of links) {
          const near = [a.innerText, a.getAttribute("aria-label"), a.parentElement && a.parentElement.innerText].map((s) => String(s || "")).filter((s) => s && s.length <= 300);
          const m = /£\s?(\d[\d,]*)/.exec(near.join("\n"));
          if (!price && m) price = Number(m[1].replace(/,/g, ""));
          if (!title) title = near.join("\n").split(/\s*[·•\n]\s*/).map(clean).find((t) => t.length >= 3 && !NOT_TITLE.test(t)) || "";
        }
        return { title: title.slice(0, 90), price: price || boxPrice(list) };
      }
      return { title: "", price: boxPrice(list) };
    } catch (e) {
      /* ignore */
    }
    return { title: "", price: 0 };
  }
  // No link to read: the one price written in this chat's own header / listing box, never one from a message.
  function boxPrice(list) {
    let box = list;
    for (let i = 0; i < 12; i++) {
      const up = box.parentElement;
      if (!up || up === document.body || up.querySelector('[role="main"]')) break;
      if (up.querySelectorAll('[aria-label^="Messages in conversation"]').length > 1) break;
      box = up;
    }
    const found = new Set();
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement.closest('[role="row"], [contenteditable="true"], script, style, a[href*="/t/"]')) continue;
      const m = /£\s?(\d[\d,]*)/.exec(node.nodeValue);
      if (m && node.nodeValue.length <= 160) found.add(Number(m[1].replace(/,/g, "")));
    }
    return found.size === 1 ? Array.from(found)[0] : 0; // two different prices: not sure, so none
  }
  window.mmAdNear = adNear; // used by wasend.js

  // A conversation link like https://www.facebook.com/messages/t/123 (or /t/123) -> absolute https URL.
  function threadUrl(href) {
    try {
      const u = new URL(href, location.href);
      if (!/^https:$/.test(u.protocol) || !/\/t\/[^/]+/.test(u.pathname)) return "";
      return u.origin + u.pathname;
    } catch (e) {
      return "";
    }
  }
  function threadNear(box) {
    try {
      let el = box;
      for (let i = 0; i < 10 && el; i++) {
        // 6.9.1: only when there is ONE conversation link around this chat. Several = the chat list came into view, and its first row is somebody else (or the Marketplace row)
        const near = el.querySelectorAll ? new Set(Array.from(el.querySelectorAll('a[href*="/t/"]')).map((a) => threadUrl(a.getAttribute("href"))).filter(Boolean)) : new Set();
        if (near.size === 1) return Array.from(near)[0];
        if (near.size > 1) break;
        el = el.parentElement;
      }
      if (/\/t\/[^/]+/.test(location.pathname)) return location.origin + location.pathname;
    } catch (e) {
      /* ignore */
    }
    return "";
  }

  // Facebook adds hidden helper text to messages, e.g. "Enter, Message sent 11:50 by You: yes".
  // Returns { you: true when the last message is yours, text: the message only }.
  function parseMessage(t) {
    t = clean(t).replace(/^enter\s*,?\s*/i, "");
    let m = /^(?:message\s+)?sent\s+[\s\S]{0,40}?\s+by\s+([^:]{1,60}):\s*([\s\S]*)$/i.exec(t);
    if (m) return { you: /^you$/i.test(clean(m[1])), text: clean(m[2]) };
    m = /^you(?:\s+sent)?\s*:\s*([\s\S]*)$/i.exec(t);
    if (m) return { you: true, text: clean(m[1]) };
    if (/^you sent (an?|a photo|a video|an attachment|a sticker)/i.test(t)) return { you: true, text: t };
    return { you: false, text: t };
  }

  // Open chat windows / an open conversation: the message list has an aria-label such as
  // "Messages in conversation with Ali". Name = from the label, text = last message in the list.
  function fromOpenChats() {
    const out = [];
    document.querySelectorAll('[aria-label^="Messages in conversation"]').forEach((box) => {
      const label = box.getAttribute("aria-label") || "";
      const name = clean(label.replace(/^Messages in conversation\s*(with|titled)?\s*/i, ""));
      const items = box.querySelectorAll('[dir="auto"]');
      let last = "";
      for (let i = items.length - 1; i >= 0; i--) {
        const t = clean(items[i].innerText);
        if (t) {
          last = t;
          break;
        }
      }
      const pm = parseMessage(last);
      if (name || last) {
        const dot = name.indexOf(" · "); // "Customer · Item" titles
        const ad = adNear(box);
        const url = box.closest('[role="main"]') && /\/t\/[^/]+/.test(location.pathname) ? location.origin + location.pathname : threadNear(box);
        out.push({ name: dot > 0 ? name.slice(0, dot) : name, text: pm.you ? "You: " + pm.text : pm.text, you: pm.you, item: (dot > 0 ? name.slice(dot + 3) : "") || ad.title, price: ad.price, url: url, grp: dot < 0 && !ad.title && memberList(name), src: "open", ...(window.mmSaid ? window.mmSaid(box, dot > 0 ? name.slice(0, dot) : name) : {}) });
      }
    });
    return out;
  }

  // 6.4.6: a group chat (more than two people) is not a customer. Said only when sure; a Marketplace chat is never one.
  // Two signs are used: the name of the chat is a list of its members ("Ali, Sara" / "Ali and 2 others"), or the last message
  // is somebody else's with the sender in front ("Ali: hello") in a row that shows several faces.
  const COMPANY_END = /^(inc|ltd|llc|co|plc|limited|sons|group|traders|trading|store|shop)$/i;
  const ONE_NAME = /^[\p{L}\p{M}'\u2019\-.]{1,24}(?:\s[\p{L}\p{M}'\u2019\-.]{1,24}){0,2}$/u;
  function isMarketplaceName(name) {
    return /\s[\u00b7\u2022]\s/.test(String(name || "")); // "Customer \u00b7 Item"
  }
  function memberList(name) {
    try {
      let n = clean(name);
      if (!n || isMarketplaceName(n)) return false;
      let more = false;
      const m = /^(.*?)[,\s]+and\s+\d+\s+others?$/i.exec(n);
      if (m) {
        more = true;
        n = m[1];
      }
      const parts = n.split(/\s*,\s*/).filter(Boolean);
      if (!parts.length || parts.some((x) => !ONE_NAME.test(x) || COMPANY_END.test(x))) return false;
      return more ? parts.length >= 1 : parts.length >= 2;
    } catch (e) {
      return false;
    }
  }
  function faces(a) {
    try {
      return a.querySelectorAll("img, svg image").length;
    } catch (e) {
      return 0;
    }
  }
  function groupRow(a, name, pm) {
    try {
      if (isMarketplaceName(name) || a.querySelector('a[href*="/marketplace/item/"], [href*="/marketplace/item/"]')) return false;
      if (memberList(name)) return true;
      if (pm && !pm.you && faces(a) >= 2) {
        const sp = /^(\p{L}[\p{L}\p{M}'\u2019\-. ]{0,24}):\s+\S/u.exec(pm.text || "");
        if (sp && !/^you$/i.test(clean(sp[1]))) return true;
      }
    } catch (e) {
      /* not sure: not a group */
    }
    return false;
  }

  // The Messenger chat list (messages page or the dropdown): one link per conversation.
  // Marketplace rows are often shown as "Customer · Item name".
  // 6.9.9: the row "Marketplace" is the folder with the customers, not a customer
  const folderWord = (l) => /^marketplace$/i.test(clean(String(l || "").split(/\s*[\u00b7\u2022]\s*/)[0]));
  const rowUnread = (a, lines) => /unread message/i.test(lines.join(" ")) || !!(a.querySelector && a.querySelector('[aria-label="Mark as read" i], [aria-label^="Unread" i]'));
  // one row of a chat list -> what it says (null = not a chat). Also used by wasend.js for the rows of the Marketplace folder
  // 6.9.11: how long ago the last message came, from the row's little time ("now", "3m", "2h"), in minutes. Days and weeks say no time of day: undefined
  function agoOf(lines) {
    for (let i = lines.length - 1; i >= 1; i--) {
      const m = /(?:^|[\u00b7\u2022]\s*)(?:(just now|now)|(\d{1,2})\s*(m|mins?|minutes?|h|hrs?|hours?)(?:\s+ago)?)$/i.exec(lines[i]);
      if (m) return m[1] ? 0 : Number(m[2]) * (/^m/i.test(m[3]) ? 1 : 60);
    }
    return undefined;
  }
  function chatRow(a, href) {
      const lines = String(a.innerText || "")
        .split("\n")
        .map(clean)
        .filter(Boolean);
      if (lines.length < 2 || folderWord(lines[0])) return null;
      const unread = rowUnread(a, lines);
      if (/^unread message:?$/i.test(lines[0])) lines.shift();
      if (lines.length < 2) return null;
      const pm = parseMessage(lines.slice(1).join(" ").replace(/unread message:?/gi, ""));
      const text = pm.you ? "You: " + pm.text : pm.text;
      let name = lines[0];
      let item = "";
      const dot = name.indexOf(" · ");
      if (dot > 0) {
        item = name.slice(dot + 3).slice(0, 90);
        name = name.slice(0, dot);
      }
      return { ago: agoOf(lines), unread: unread, name: name, text: text.slice(0, 600), you: pm.you, item: item, url: href ? threadUrl(href) : "", grp: groupRow(a, lines[0], pm) };
  }
  window.mmChatRow = chatRow;
  function fromChatList() {
    const rows = [];
    document.querySelectorAll('a[href*="/t/"]').forEach((a) => {
      const r = chatRow(a, a.href);
      if (r) rows.push(r);
    });
    return rows;
  }
  // 6.9.9: this page shows the ordinary chat list with the Marketplace folder still closed: the customers in it cannot be seen here
  function folderShut() {
    try {
      const f = Array.from(document.querySelectorAll('a[href*="/t/"]')).find((a) => folderWord(String(a.innerText || "").split("\n").map(clean).filter(Boolean)[0]));
      if (!f || fromChatList().some((r) => r.item)) return null;
      return { unread: rowUnread(f, [String(f.innerText || "")]) || /\bnew message/i.test(f.innerText || "") };
    } catch (e) {
      return null;
    }
  }

  function collectChats() {
    try {
      const rows = fromChatList();
      const unread = rows.filter((r) => r.unread);
      let chats;
      if (unread.length) chats = unread;
      else {
        const open = fromOpenChats();
        if (open.length) chats = open;
        else if (rows.length) chats = [rows[0]];
        else chats = [];
      }
      return chats.slice(0, 40).map((c) => ({ said: c.said || undefined, saidAt: c.saidAt || undefined, ago: c.ago, name: clean(c.name).slice(0, 80), text: clean(c.text).slice(0, 600), you: !!c.you, item: clean(c.item).slice(0, 90), price: c.price || 0, url: c.url || "", grp: !!c.grp, src: c.src || (c.unread ? "unread" : "row") }));
    } catch (e) {
      return [];
    }
  }

  // Short technical hint, only sent when no text could be found (helps tune the reader).
  function debugInfo() {
    try {
      const labels = [];
      document
        .querySelectorAll('[role="dialog"][aria-label], [aria-label^="Messages"], [aria-label*="onversation"]')
        .forEach((el) => {
          const l = (el.getAttribute("aria-label") || "").slice(0, 40);
          if (l && labels.indexOf(l) === -1) labels.push(l);
        });
      return (
        "chats=" + document.querySelectorAll('[aria-label^="Messages in conversation"]').length +
        " rows=" + document.querySelectorAll('a[href*="/t/"]').length +
        " labels=" + labels.slice(0, 6).join(" ; ")
      );
    } catch (e) {
      return "debug error";
    }
  }

  // Rows of the chat list where the last message is yours ("You: ...") = you replied.
  // Who you answered last: chat list rows and open chat windows whose last message is yours.
  function repliedRows() {
    try {
      const out = [];
      document.querySelectorAll('a[href*="/t/"]').forEach((a) => {
        const lines = String(a.innerText || "").split("\n").map(clean).filter(Boolean);
        if (lines.length < 2) return;
        let name = lines[0];
        const dot = name.indexOf(" \u00b7 ");
        if (dot > 0) name = name.slice(0, dot);
        if (folderWord(name)) return;
        out.push({ name: name.slice(0, 80), you: parseMessage(lines.slice(1).join(" ")).you, url: threadUrl(a.href) });
      });
      fromOpenChats().forEach((c) => c.name && out.push({ name: c.name.slice(0, 80), you: !!c.you, url: c.url || "" }));
      return out.slice(0, 60);
    } catch (e) {
      return [];
    }
  }

  // 6.6.27: the red numbers on the Facebook top bar. The number in the tab title is the Messenger number and the bell number added together,
  // so on its own it cannot tell a message from a notification. msg / bell: a number (0 = the icon was found and shows no number), or null = the icon was not found / cannot be read.
  function readBar() {
    const out = { msg: null, bell: null };
    try {
      const vw = window.innerWidth || 1200;
      const inBar = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top > -5 && r.top < 120 && r.left > vw * 0.3;
      };
      const iconLabel = /^(messenger|notifications)\b/i;
      const findIcon = (re) => {
        const all = document.querySelectorAll("[aria-label]");
        for (let i = 0; i < all.length; i++) {
          const lab = String(all[i].getAttribute("aria-label") || "");
          if (re.test(lab) && !/conversation|marketplace/i.test(lab) && inBar(all[i])) return all[i];
        }
        return null;
      };
      // the number on one icon: inside the icon, or beside it (same parent) when the parent holds no other top-bar icon
      const readBadge = (btn, own) => {
        const lab = String(btn.getAttribute("aria-label") || "");
        const lm = lab.match(/(\d+)(\+?)\s*(?:unread|new)/i);
        if (lm) return lm[2] ? null : parseInt(lm[1], 10);
        const scan = (root) => {
          const els = root.querySelectorAll("span,div");
          for (let i = 0; i < els.length; i++) {
            const el = els[i];
            if (el.children && el.children.length) continue;
            const t = clean(el.textContent);
            if (!/^\d{1,3}\+?$/.test(t)) continue;
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.width <= 40 && r.height <= 40) return t.slice(-1) === "+" ? null : parseInt(t, 10);
          }
          return 0;
        };
        let n = scan(btn);
        if (n === 0 && btn.parentElement) {
          const par = btn.parentElement;
          let others = 0;
          const labs = par.querySelectorAll("[aria-label]");
          for (let i = 0; i < labs.length; i++) if (labs[i] !== btn && iconLabel.test(String(labs[i].getAttribute("aria-label") || "")) && !btn.contains(labs[i])) others++;
          if (!others) n = scan(par);
        }
        return n;
      };
      const m = findIcon(/^messenger\b/i);
      const b = findIcon(/^notifications\b/i);
      if (m) out.msg = readBadge(m);
      if (b) out.bell = readBadge(b);
    } catch (e) {
      out.msg = null;
      out.bell = null;
    }
    return out;
  }

  // The background (which never sleeps) asks for the details as soon as the tab title changes.
  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== "collect") return;
      if (!account || !account.name) account = detectAccount() || account;
      const count = readCount();
      // chats are read even when the blinking title shows no number at this moment
      const out = { count: count, chats: collectChats(), rows: repliedRows(), fbState: detectState(), list: document.querySelectorAll('a[href*="/t/"]').length, bar: readBar(), mk: folderShut() };
      if (account && account.name) {
        out.accountName = account.name;
        out.accountId = account.id;
      }
      sendResponse(out);
    });
  } catch (e) {
    /* ignore */
  }

  function send() {
    const count = readCount();
    reported = count;
    if (!account || !account.name) account = detectAccount() || account;
    const state = detectState();
    reportedState = state;
    const chats = collectChats();
    const msg = { type: "count", count: count, chats: chats, fbState: state, rows: repliedRows() };
    if (account && account.name) {
      msg.accountName = account.name;
      msg.accountId = account.id;
    }
    if (count > 0 && !(chats[0] && chats[0].text)) msg.debug = debugInfo();
    try {
      chrome.runtime.sendMessage(msg, () => void chrome.runtime.lastError);
    } catch (e) {
      // The extension was reloaded; this old content script can be ignored.
    }
  }

  function evaluate() {
    const count = readCount();
    if (!account || !account.name) account = detectAccount() || account;
    const state = detectState();
    if (count === reported && state === reportedState) return;
    send();
    // The chat window / list often finishes loading a moment later: report once more.
    clearTimeout(followUpTimer);
    if (count > 0) followUpTimer = setTimeout(send, 4000);
  }

  // The title flickers while Facebook updates it, so wait until it is stable.
  function scheduleCheck() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(evaluate, 2500);
  }

  new MutationObserver(scheduleCheck).observe(document.head || document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true
  });

  // Heartbeat: tells the dashboard this profile is alive and repeats the current state.
  setInterval(send, 60000);

  // Every few seconds ask whether the dashboard wants a chat opened on this profile ("Open chat" button).
  setInterval(() => {
    try {
      chrome.runtime.sendMessage({ type: "poll" }, () => void chrome.runtime.lastError);
    } catch (e) {
      /* extension reloaded */
    }
  }, 5000);
  send();
})();

// Marketplace state for the dashboard's IDs page: blocked, working, or "You've reached your limit".
// Only Marketplace pages are read, and only Facebook's own notices (not listing titles) can mark an ID blocked.
(function () {
  if (window.top !== window) return;
  const BLOCKED = [
    /you can.?t (use|access|buy (or|and) sell on) (facebook )?marketplace/i,
    /you can.?t buy or sell on facebook/i,
    /marketplace (isn.?t|is not) available (to you|for you|on this account)/i,
    /your access to marketplace (has been|is) (restricted|limited|removed)/i,
    /you.?re (restricted|blocked) from (using|buying and selling on|selling on) (facebook )?marketplace/i,
    /you no longer have access to (facebook )?marketplace/i,
    /request (a )?review.{0,40}marketplace access|marketplace access.{0,40}request (a )?review/i
  ];
  const LIMIT = [/you.?ve reached your (listing |selling |daily )?limit/i, /you.?ve reached the (listing |daily )?limit/i, /you can.?t create (any )?more listings (right now|today)/i, /listing limit reached/i];
  let lastState = "";
  let lastLimit = "";
  function noticeText() {
    // Facebook shows these notices in the main area or a dialog; listing cards are links, so leave links out.
    const parts = [];
    document.querySelectorAll('[role="main"], [role="dialog"], [role="alert"]').forEach((box) => {
      const c = box.cloneNode(true);
      c.querySelectorAll('a[href*="/marketplace/item/"]').forEach((a) => a.remove());
      parts.push((c.innerText || c.textContent || "").slice(0, 20000));
    });
    return parts.join("\n");
  }
  function check() {
    try {
      if (!/^\/marketplace(\/|$)/i.test(location.pathname)) return;
      const text = noticeText();
      if (!text.trim()) return; // still loading
      const blocked = BLOCKED.some((r) => r.test(text));
      const limit = LIMIT.some((r) => r.test(text));
      const working = !blocked && !!document.querySelector('a[href*="/marketplace/item/"], a[href*="/marketplace/create"], a[href*="/marketplace/you"]');
      const state = blocked ? "blocked" : working ? "ok" : "";
      const today = new Date().toDateString();
      const sendIt = (state && state !== lastState) || (limit && lastLimit !== today);
      if (state) lastState = state;
      if (limit) lastLimit = today;
      if (sendIt) chrome.runtime.sendMessage({ type: "mp", state: state, limit: limit }, () => void chrome.runtime.lastError);
    } catch (e) {
      /* extension reloaded or page busy */
    }
  }
  let timer = null;
  new MutationObserver(() => {
    if (timer) return; // at most one look every 8 seconds, however busy the page is
    timer = setTimeout(() => {
      timer = null;
      check();
    }, 8000);
  }).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(check, 30000);
  setTimeout(check, 4000);
})();

// Activity on this ID for the team rating: reactions, comments, minutes watching videos and on the feed.
// It only counts what the person does; it never clicks, likes or comments by itself.
(function () {
  if (window.top !== window) return;
  const REACT = /^(like|love|care|haha|wow|sad|angry)$/i;
  let pend = { likes: 0, comments: 0, videoSec: 0, feedSec: 0 };
  let lastInput = Date.now();
  const flush = () => {
    if (!pend.likes && !pend.comments && !pend.videoSec && !pend.feedSec) return;
    const send = pend;
    pend = { likes: 0, comments: 0, videoSec: 0, feedSec: 0 };
    try {
      chrome.runtime.sendMessage(Object.assign({ type: "act" }, send), () => void chrome.runtime.lastError);
    } catch (e) {
      /* extension reloaded */
    }
  };
  document.addEventListener(
    "click",
    (e) => {
      lastInput = Date.now();
      if (!e.isTrusted) return; // a real person's click only
      const b = e.target && e.target.closest ? e.target.closest('[role="button"],button') : null;
      if (!b) return;
      const label = String(b.getAttribute("aria-label") || "").trim();
      if (REACT.test(label)) pend.likes++;
    },
    true
  );
  document.addEventListener(
    "keydown",
    (e) => {
      lastInput = Date.now();
      if (!e.isTrusted || e.key !== "Enter" || e.shiftKey) return;
      const box = e.target && e.target.closest ? e.target.closest('[contenteditable="true"]') : null;
      if (!box) return;
      const label = String(box.getAttribute("aria-label") || "") + " " + String(box.getAttribute("aria-placeholder") || "");
      if (/comment|reply|answer/i.test(label) && !/message|aa\b/i.test(label) && (box.innerText || "").trim().length > 0) pend.comments++;
    },
    true
  );
  ["scroll", "wheel", "mousemove", "touchstart"].forEach((ev) => window.addEventListener(ev, () => (lastInput = Date.now()), { passive: true, capture: true }));
  const STEP = 15;
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    const vids = Array.from(document.querySelectorAll("video"));
    const playing = vids.some((v) => !v.paused && !v.ended && v.readyState > 2 && v.offsetWidth >= 200 && v.offsetHeight >= 150);
    if (playing && (document.hasFocus() || Date.now() - lastInput < 120000)) pend.videoSec += STEP; // autoplay on an unattended window is not counted
    else if (Date.now() - lastInput < 60000 && document.hasFocus() && !/^\/(messages|marketplace)/i.test(location.pathname)) pend.feedSec += STEP;
  }, STEP * 1000);
  setInterval(flush, 60000);
  window.addEventListener("pagehide", flush);
})();
