// Quiet video (6.6.6).
// Facebook starts videos by itself (autoplay) and some keep playing in tabs that are open in the background, which costs a lot of internet for
// nothing. While this page is hidden (another tab or window is in front, or the window is minimised) every video that plays WITHOUT SOUND is paused.
// Not touched: videos with sound (somebody started it and listens), live calls (they have a stream, not a file), picture-in-picture, and
// everything while the page is in front. When the page comes back to the front the videos paused here are started again, as if nothing happened.
// Switch: the status page of the extension ("Pause videos in hidden tabs"), or the Laptop Assistant for all Chrome profiles of the laptop.
// No new permission, nothing is read from the page and nothing leaves the laptop.
(function () {
  if (window.top !== window || window.__mmQuietVideo) return;
  window.__mmQuietVideo = true;
  const REPORT_MS = 30 * 1000; // the count of paused videos goes to the extension at most this often
  let on = true;
  let ready = false; // the switch has been read: before that nothing is paused (so a page that has it switched off never sees a video pause and start again)
  let pausedByUs = new Set(); // videos paused here (weak: a video that leaves the page is forgotten with its element)
  let sinceReport = 0;
  let reportTimer = 0;

  function alive() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }

  function readFlag(s) {
    s = s || {};
    const c = s.mmCentral || {};
    on = typeof c.quietVideo === "boolean" ? c.quietVideo : s.quietVideo !== false;
    ready = true;
    if (!on) resumeAll();
    else if (document.hidden) quietAll();
  }

  // A video that may be paused: playing, no sound, not a live stream, not in picture-in-picture.
  function quietable(v) {
    try {
      if (!v || v.paused || v.ended) return false;
      if (v.srcObject) return false; // a live call or a camera: never touched
      if (!v.muted && v.volume > 0) return false; // it has sound: somebody listens
      if (document.pictureInPictureElement === v) return false;
      return true;
    } catch (e) {
      return false;
    }
  }

  function quietOne(v) {
    if (!ready || !on || !document.hidden || !quietable(v)) return;
    try {
      v.pause();
      pausedByUs.add(v);
      sinceReport++;
      scheduleReport();
    } catch (e) {
      /* the page's own video could not be paused: nothing else to do */
    }
  }

  function quietAll() {
    if (!ready || !on || !document.hidden) return;
    try {
      document.querySelectorAll("video").forEach(quietOne);
    } catch (e) {
      /* optional */
    }
  }

  function resumeAll() {
    const list = Array.from(pausedByUs);
    pausedByUs = new Set();
    list.forEach((v) => {
      try {
        if (v.isConnected && v.paused && !v.ended && !v.srcObject) {
          const p = v.play();
          if (p && p.catch) p.catch(() => {});
        }
      } catch (e) {
        /* the page decides */
      }
    });
  }

  function scheduleReport() {
    if (reportTimer || !alive()) return;
    reportTimer = setTimeout(() => {
      reportTimer = 0;
      const n = sinceReport;
      sinceReport = 0;
      if (!n || !alive()) return;
      try {
        chrome.runtime.sendMessage({ type: "mmQuietVideo", n: n }).catch(() => {});
      } catch (e) {
        /* the extension was reloaded: this page heals itself (healpage.js) */
      }
    }, REPORT_MS);
  }

  // a video that starts while the page is hidden
  ["play", "playing"].forEach((ev) => document.addEventListener(ev, (e) => quietOne(e && e.target), true));
  // the page goes to the back / comes to the front
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) quietAll();
    else resumeAll();
  });

  try {
    chrome.storage.local.get(["quietVideo", "mmCentral"]).then(readFlag, () => {});
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== "local" || !(ch.quietVideo || ch.mmCentral)) return;
      chrome.storage.local.get(["quietVideo", "mmCentral"]).then(readFlag, () => {});
    });
  } catch (e) {
    /* the extension was reloaded: this page heals itself (healpage.js) */
  }
})();
