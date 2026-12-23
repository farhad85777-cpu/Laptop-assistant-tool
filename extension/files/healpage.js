// Self-repair, page side (6.4.0).
// When the extension is reloaded, updated or switched off and on, the helper scripts that were already inside an open
// Facebook page lose their connection and stop working. That page then refreshes itself at a quiet moment, so the
// helpers come back without anybody doing anything. It also tells the extension "I am here" once a minute.
(function () {
  if (window.top !== window || window.__mmHealPage) return;
  window.__mmHealPage = true;
  const CHECK_MS = 15 * 1000; // looks every 15 seconds
  const QUIET_MS = 45 * 1000; // nobody touched the page for 45 seconds
  const MAX_TRIES = 3; // at most 3 self-refreshes in 30 minutes (never a loop)
  const WINDOW_MS = 30 * 60 * 1000;
  const born = Date.now();
  let lastInput = Date.now(); // for the self-refresh: a page that has just loaded counts as "touched a moment ago"
  let lastTouch = 0; // for the background: when somebody really used the page (0 = not since it loaded)
  ["keydown", "pointerdown", "wheel", "input"].forEach((ev) =>
    window.addEventListener(
      ev,
      () => {
        lastInput = lastTouch = Date.now();
      },
      { capture: true, passive: true }
    )
  );

  function alive() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }
  // somebody has started typing something (a chat reply, a description): never refresh over it
  function draft() {
    try {
      const n = document.querySelectorAll('[contenteditable="true"],textarea');
      for (let i = 0; i < n.length; i++) if (String(n[i].innerText || n[i].value || "").trim().length > 0) return true;
    } catch (e) {}
    return false;
  }
  // an ad is being made or changed on this page: it is never refreshed
  function onAdPage() {
    const p = String(location.pathname || "").toLowerCase();
    return /\/marketplace\/(create|edit)(\/|$)/.test(p) || /\/marketplace\/item\/[^/]+\/edit(\/|$)/.test(p);
  }
  function allowed() {
    let a = [];
    try {
      a = JSON.parse(sessionStorage.getItem("mmHeal") || "[]");
    } catch (e) {}
    const now = Date.now();
    a = a.filter((t) => now - t < WINDOW_MS);
    if (a.length >= MAX_TRIES) return false;
    a.push(now);
    try {
      sessionStorage.setItem("mmHeal", JSON.stringify(a));
    } catch (e) {}
    return true;
  }

  setInterval(() => {
    if (alive()) return;
    if (onAdPage()) return; // an ad is being filled in
    if (Date.now() - lastInput < QUIET_MS || draft()) return;
    if (document.visibilityState === "visible") return; // 6.6.17: a page that somebody can see is never refreshed from inside; it waits until it is hidden
    if (!allowed()) return;
    location.reload();
  }, CHECK_MS);

  // the background answers "are you there?" and keeps its minute timer alive
  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      // 6.4.4: also says how long ago the page was touched and whether it holds typed text (the background looks before it refreshes)
      if (msg && msg.type === "mmPing") sendResponse({
          ok: true,
          v: chrome.runtime.getManifest().version,
          idleMs: lastTouch ? Math.max(0, Date.now() - lastTouch) : 7 * 24 * 3600 * 1000, // since somebody really used it (a week = not since it loaded)
          loadedMs: Math.max(0, Date.now() - born),
          draft: draft(),
          ad: onAdPage()
        });
    });
  } catch (e) {}
  function hello() {
    if (!alive()) return;
    try {
      chrome.runtime.sendMessage({ type: "mmAlive" }, () => void chrome.runtime.lastError);
    } catch (e) {}
  }
  setInterval(hello, 60 * 1000);
  setTimeout(hello, 5000);
})();
