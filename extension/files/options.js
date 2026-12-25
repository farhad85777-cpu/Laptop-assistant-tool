const FIELDS = ["profileName", "laptopName", "serverUrl", "apiKey"];
const $ = (id) => document.getElementById(id);

function setMsg(text) {
  $("msg").textContent = text;
}

function show(id, html, cls) {
  const el = $(id);
  el.innerHTML = "";
  const wrap = document.createElement("span");
  wrap.className = "pill " + (cls || "");
  const dot = document.createElement("span");
  dot.className = "dot";
  wrap.appendChild(dot);
  const txt = document.createElement("span");
  txt.textContent = html.main;
  wrap.appendChild(txt);
  el.appendChild(wrap);
  if (html.small) {
    const s = document.createElement("small");
    s.textContent = html.small;
    el.appendChild(s);
  }
}

function ago(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 90) return s + " s ago";
  return Math.round(s / 60) + " min ago";
}

function refreshStatus() {
  chrome.runtime.sendMessage({ type: "waInfo" }, (w) => {
    void chrome.runtime.lastError;
    if (!w) return;
    const on = w.url && Date.now() - w.okAt < 150000;
    const failed = w.last && !w.last.ok ? "Last reply not sent: " + w.last.reason + " " + w.last.detail : "";
    const d = w.dbg || {};
    const bits = [failed || (w.last ? "Last reply sent " + ago(w.last.at) : "No reply sent yet")];
    if (d.jobsAt) bits.push("asked for replies " + ago(d.jobsAt) + (d.jobsOk === false ? " (no answer)" : ""));
    if ($("walog")) $("walog").textContent = (w.log || []).map((e) => new Date(e.at).toLocaleTimeString() + "  " + e.t).join("\n") || "Nothing yet.";
    if (on) show("wa", { main: "Connected", small: bits.join(" \u00b7 ") }, "ok");
    else show("wa", { main: "Not found", small: "The WhatsApp program must be on (main or backup laptop)." }, "bad");
  });
  chrome.runtime.sendMessage({ type: "info" }, (info) => {
    void chrome.runtime.lastError;
    if (!info) return;
    $("ver").textContent = "Version " + info.version + (info.managed ? "  -  settings supplied by your administrator" : "");

    if ((info.status || {}).lastErrKind === "config") show("laptop", { main: "Wrong extension folder", small: "This is the empty template folder. Remove it and load the folder of this laptop (for example Laptop-01)." }, "bad");
    else show("laptop", { main: info.laptop }, "ok");

    if (info.profileSource === "manual") {
      show("account", { main: info.profile, small: "typed manually" }, "ok");
      $("hint").hidden = true;
    } else if (info.profileSource === "auto") {
      show("account", { main: info.profile, small: "detected automatically" }, "ok");
      $("hint").hidden = true;
    } else {
      show("account", { main: "Not detected yet" }, "wait");
      $("hint").hidden = false;
    }

    if (info.fbTabs === null) show("tab", { main: "Unknown" }, "wait");
    else if (info.fbTabs === 0) show("tab", { main: "No Facebook tab open", small: "Open facebook.com or messenger.com so messages can be seen." }, "bad");
    else if (info.discarded >= info.fbTabs) show("tab", { main: "Tab is asleep", small: "Chrome put it to sleep (Memory Saver). Open the tab once, and turn Memory Saver off in Chrome settings." }, "bad");
    else show("tab", { main: info.fbTabs + " tab" + (info.fbTabs > 1 ? "s" : "") + " open" }, "ok");

    const st = info.status || {};
    const fresh = st.lastOk && Date.now() - st.lastOk < 150000;
    if (fresh) {
      show("server", { main: "Connected", small: "Last report " + ago(st.lastOk) + (info.pending ? " - one report is waiting to be sent" : "") }, "ok");
      $("vpn").hidden = true;
    } else if (st.lastErr) {
      // 6.9.13: the old dashboard is not used any more (messages go to WhatsApp, the line "WhatsApp" says whether that works): no warning when it is off
      if (st.lastErrKind === "network") show("server", { main: "Off (the old dashboard is not needed)" }, "ok");
      else show("server", { main: "Not connected", small: st.lastErr }, "bad");
      $("vpn").hidden = true;
      $("check").style.display = st.lastErrKind === "network" ? "none" : "";
      if (st.lastErrKind === "license") show("server", { main: "License ended", small: st.lastErr }, "bad");
      if (st.lastErrKind === "config" || !(info.urls || []).length) {
        show("server", { main: "Wrong extension folder", small: "This is the empty template folder. Remove it and load the folder of this laptop from 2-EACH-LAPTOP (for example Laptop-01), or download it from the dashboard: Settings > Download extensions." }, "bad");
        $("vpn").hidden = true;
      }
    } else {
      show("server", { main: "Checking..." }, "wait");
      $("vpn").hidden = true;
    }
  });
}

async function loadFields() {
  const s = await chrome.storage.local.get(FIELDS);
  FIELDS.forEach((f) => {
    $(f).value = s[f] || (f === "profileName" ? "" : DEFAULT_CONFIG[f] || "");
  });
}

// Values equal to the defaults (or empty) are not stored, so later changes to config.js still apply.
async function save() {
  const toSet = {};
  const toRemove = [];
  FIELDS.forEach((f) => {
    const v = $(f).value.trim();
    const def = f === "profileName" ? "" : DEFAULT_CONFIG[f];
    if (!v || v === def) toRemove.push(f);
    else toSet[f] = v;
  });
  // a typed address wins over the one found automatically
  const before = await chrome.storage.local.get(["serverUrl"]);
  if ((toSet.serverUrl || "") !== (before.serverUrl || "")) toRemove.push("foundUrl", "lastGoodUrl");
  if (toRemove.length) await chrome.storage.local.remove(toRemove);
  if (Object.keys(toSet).length) await chrome.storage.local.set(toSet);
}

// 6.4.6: group chats are not sent to WhatsApp (on unless switched off here)
chrome.storage.local.get("skipGroups").then((s) => {
  $("skipGroups").checked = s.skipGroups !== false;
});
// 6.6.7: chat names that are never sent to WhatsApp. 6.9.10: the groups of the two offices are always on it, on every laptop (also when the list was saved before)
const OFFICE_GROUPS = ["Future in Ladies", "Future in Office Male"];
chrome.storage.local.get("ignoreChats").then((s) => {
  $("ignoreChats").value = (Array.isArray(s.ignoreChats) ? s.ignoreChats : []).concat(OFFICE_GROUPS.filter((g) => !(Array.isArray(s.ignoreChats) ? s.ignoreChats : []).some((x) => String(x).trim().toLowerCase() === g.toLowerCase()))).join("\n");
});
$("ignoreChats").addEventListener("change", () => {
  const list = $("ignoreChats")
    .value.split(/[\r\n;]+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 4)
    .slice(0, 50);
  chrome.storage.local.set({ ignoreChats: list });
  $("ignoreChats").value = list.join("\n");
});
$("skipGroups").addEventListener("change", () => {
  chrome.storage.local.set({ skipGroups: $("skipGroups").checked });
});

$("save").addEventListener("click", async () => {
  await save();
  setMsg("Saved.");
  refreshStatus();
});

$("test").addEventListener("click", async () => {
  await save();
  setMsg("Testing...");
  chrome.runtime.sendMessage({ type: "test" }, (res) => {
    void chrome.runtime.lastError;
    setMsg(res && res.ok ? "Connected. This profile is registered on the dashboard." : "Failed: " + ((res && res.error) || "no response"));
    refreshStatus();
  });
});

$("check").addEventListener("click", () => {
  const box = $("diag");
  box.style.display = "block";
  box.innerHTML = '<div class="row"><div class="v">Checking...</div></div>';
  chrome.runtime.sendMessage({ type: "diagnose" }, (list) => {
    void chrome.runtime.lastError;
    box.innerHTML = "";
    if (!list || !list.length) {
      box.innerHTML = '<div class="row"><div class="v">No server address is set.</div></div>';
      return;
    }
    list.forEach((r) => {
      const row = document.createElement("div");
      row.className = "row";
      const k = document.createElement("div");
      k.className = "k";
      k.textContent = r.url.replace(/^https?:\/\//, "");
      const v = document.createElement("div");
      v.className = "v";
      let main;
      let cls;
      let small = "";
      if (r.reachable && r.status === 200 && r.found) {
        main = "Found automatically (" + r.ms + " ms) - the main laptop got a new address, this profile now uses it";
        cls = "ok";
      } else if (r.reachable && r.status === 200) {
        main = "Reachable (" + r.ms + " ms)";
        cls = "ok";
      } else if (r.reachable && r.status === 401) {
        main = "Reachable, but the API key is wrong";
        cls = "bad";
      } else if (r.reachable) {
        main = "Answered with status " + r.status;
        cls = "wait";
      } else {
        main = r.error === "timeout" ? "No answer (timed out)" : "Cannot connect";
        cls = "bad";
        small = "Check that the dashboard window is running on the main laptop. If it works with the VPN off, the VPN is blocking the local network.";
      }
      v.innerHTML = "";
      const pill = document.createElement("span");
      pill.className = "pill " + cls;
      const dot = document.createElement("span");
      dot.className = "dot";
      const t = document.createElement("span");
      t.textContent = main;
      pill.appendChild(dot);
      pill.appendChild(t);
      v.appendChild(pill);
      if (small) {
        const sm = document.createElement("small");
        sm.textContent = small;
        v.appendChild(sm);
      }
      row.appendChild(k);
      row.appendChild(v);
      box.appendChild(row);
    });
  });
});

// ---- 6.6.0: smart refresh switch, safety minutes, and how many refreshes there were today ----
async function loadSmart() {
  const s = await chrome.storage.local.get(["smartRefresh", "safetyMin", "mmCentral", "mmRefStats", "waPriceStats", "quietVideo", "mmQuietStats", "newTabDash", "ntUrl", "ntStats", "ntLast", "ntLog", "legacyRefresh", "waBgSendOn", "waBgStats", "waBgSend", "rhAutoOpen", "waCloseSpare", "waOwnStats", "waShowId", "waIdSeen", "pageZoom", "pageZoomPct", "zmStats", "waSkipOn", "waSkipStats", "waMpOnly"]);
  const c = s.mmCentral || {};
  const cs = typeof c.smartRefresh === "boolean";
  const cm = Number(c.safetyMin) > 0;
  if (document.activeElement !== $("smart")) $("smart").checked = cs ? c.smartRefresh : s.smartRefresh !== false;
  if (document.activeElement !== $("safetyMin")) $("safetyMin").value = cm ? Number(c.safetyMin) : Number(s.safetyMin) > 0 ? Number(s.safetyMin) : 20;
  const cq = typeof c.quietVideo === "boolean";
  if (document.activeElement !== $("quiet")) $("quiet").checked = cq ? c.quietVideo : s.quietVideo !== false;
  $("quiet").disabled = cq;
  $("quietnote").textContent = cq ? "Set by the Laptop Assistant for this laptop." : "Facebook plays videos by itself in tabs nobody is looking at. Videos without sound are paused while their tab is hidden and continue when it comes to the front.";
  const qs = s.mmQuietStats && s.mmQuietStats.d === new Date().toISOString().slice(0, 10) ? s.mmQuietStats : {};
  $("quietstats").textContent = qs.n ? "Today: " + qs.n + " video" + (qs.n === 1 ? "" : "s") + " paused in hidden tabs" : "No video paused yet today";
  if (document.activeElement !== $("newtab")) $("newtab").checked = s.newTabDash !== false;
  if (document.activeElement !== $("ntUrl")) $("ntUrl").value = s.ntUrl || "";
  const ns = s.ntStats && s.ntStats.d === new Date().toISOString().slice(0, 10) ? s.ntStats : {};
  const lg = Array.isArray(s.ntLog) ? s.ntLog.slice(-4).reverse() : [];
  const nl = lg.length ? " Last looks: " + lg.map((x) => ago(x.at) + " - " + x.what + ": " + x.result).join(" | ") : "";
  $("newtabstats").textContent = (ns.n ? "Today: " + ns.n + " new tab" + (ns.n === 1 ? "" : "s") + " sent to the start page" : "No new tab sent to the start page yet today") + (nl ? "." + nl : "");
  if (document.activeElement !== $("bgsend")) $("bgsend").checked = s.waBgSendOn !== false;
  const bs = s.waBgStats && s.waBgStats.d === new Date().toISOString().slice(0, 10) ? s.waBgStats : {};
  const bo = s.waBgSend && s.waBgSend.off && s.waBgSend.off > Date.now() ? " (the background try is switched off here until " + new Date(s.waBgSend.off).toLocaleTimeString() + ")" : "";
  $("bgsendstats").textContent = (bs.bg || bs.front || bs.lost ? "Today: " + (bs.bg || 0) + " reply typed quietly in the background, " + (bs.front || 0) + " needed a tab in front, " + (bs.lost || 0) + " not sent (chat not found)" : "No reply sent from WhatsApp yet today") + bo;
  if (document.activeElement !== $("rhauto")) $("rhauto").checked = s.rhAutoOpen === true;
  if (document.activeElement !== $("spare")) $("spare").checked = s.waCloseSpare !== false;
  const os = s.waOwnStats && s.waOwnStats.d === new Date().toISOString().slice(0, 10) ? s.waOwnStats : {};
  $("sparestats").textContent = os.own || os.spare ? "Today: " + (os.own || 0) + " forgotten tab" + (os.own === 1 ? "" : "s") + " of the extension closed, " + (os.spare || 0) + " spare Messenger tab" + (os.spare === 1 ? "" : "s") + " closed" : "No forgotten tab found yet today";
  if (document.activeElement !== $("wskip")) $("wskip").checked = s.waSkipOn !== false;
  const ws = s.waSkipStats && s.waSkipStats.d === new Date().toISOString().slice(0, 10) ? s.waSkipStats : {};
  $("wskipstats").textContent = ws.n ? "Today: " + ws.n + " skipped chat" + (ws.n === 1 ? "" : "s") + " (no more reminders for them)" : "Nothing skipped in WhatsApp yet today";
  if (document.activeElement !== $("mponly")) $("mponly").checked = s.waMpOnly !== false;
  if (document.activeElement !== $("waid")) $("waid").checked = s.waShowId !== false;
  $("waidstate").textContent = Number(s.waIdSeen) > 0 ? "This profile's ID number: " + Number(s.waIdSeen) + (s.waShowId === false ? " (switched off: not written in the messages)" : "") : "No ID number chosen for this profile yet (Ads Library > Settings): nothing is added to the messages.";
  if (document.activeElement !== $("zoom")) $("zoom").checked = s.pageZoom !== false;
  if (document.activeElement !== $("zoomPct")) $("zoomPct").value = Number(s.pageZoomPct) >= 25 && Number(s.pageZoomPct) <= 200 ? Math.round(Number(s.pageZoomPct)) : 80;
  $("zoomPct").disabled = !$("zoom").checked;
  const zs = s.zmStats && s.zmStats.d === new Date().toISOString().slice(0, 10) ? s.zmStats : {};
  $("zoomstats").textContent = zs.n ? "Today: the page size was set on " + zs.n + " tab" + (zs.n === 1 ? "" : "s") : "No tab needed a new page size yet today";
  $("smart").disabled = cs;
  // 6.6.18: the safety refresh is once an hour, always (the old shorter times only come back with the hidden legacyRefresh switch)
  if (s.legacyRefresh !== true) { $("safetyMin").value = 60; $("safetyMin").disabled = true; } else $("safetyMin").disabled = cm || !$("smart").checked;
  $("smartnote").textContent = "6.6.24: one safety refresh per tab per hour, in the order laptop 01, 02 ... 25 (never together). A tab that stops giving data is refreshed at once.";
  const ps = s.waPriceStats && s.waPriceStats.d === new Date().toISOString().slice(0, 10) ? s.waPriceStats : {};
  const pn = (ps.bg || 0) + (ps.front || 0) + (ps.none || 0) + (ps.skip || 0);
  $("waprices").textContent = pn
    ? "Today: " + (ps.bg || 0) + " found quietly in the background, " + (ps.front || 0) + " needed the front, " + (ps.none || 0) + " not found, " + (ps.skip || 0) + " not looked up while somebody was working"
    : "No price lookup yet today";
  const st = s.mmRefStats && s.mmRefStats.d === new Date().toISOString().slice(0, 10) ? s.mmRefStats : {};
  const total = (st.sleep || 0) + (st.asleep || 0) + (st.heal || 0) + (st.update || 0);
  $("refstats").textContent = total
    ? total + " refresh" + (total === 1 ? "" : "es") + (st.asleep ? " (" + st.asleep + " woke a sleeping tab)" : "") + (st.caught ? ", " + st.caught + " found new unread messages afterwards" : "") + (st.last ? ", last " + ago(st.last) : "")
    : "No refresh yet today";
}
$("smart").addEventListener("change", async () => {
  await chrome.storage.local.set({ smartRefresh: $("smart").checked });
  loadSmart();
});
$("bgsend").addEventListener("change", async () => {
  await chrome.storage.local.set({ waBgSendOn: $("bgsend").checked, waBgSend: { fails: 0, off: 0 } });
  loadSmart();
});
$("rhauto").addEventListener("change", async () => {
  await chrome.storage.local.set({ rhAutoOpen: $("rhauto").checked });
  loadSmart();
});
$("spare").addEventListener("change", async () => {
  await chrome.storage.local.set({ waCloseSpare: $("spare").checked });
  loadSmart();
});
$("wskip").addEventListener("change", async () => {
  await chrome.storage.local.set({ waSkipOn: $("wskip").checked });
  loadSmart();
});
$("mponly").addEventListener("change", async () => {
  await chrome.storage.local.set({ waMpOnly: $("mponly").checked });
  loadSmart();
});
$("waid").addEventListener("change", async () => {
  await chrome.storage.local.set({ waShowId: $("waid").checked });
  loadSmart();
});
$("zoom").addEventListener("change", async () => {
  await chrome.storage.local.set({ pageZoom: $("zoom").checked });
  loadSmart();
});
$("zoomPct").addEventListener("change", async () => {
  const v = Math.round(Number($("zoomPct").value));
  await chrome.storage.local.set({ pageZoomPct: v >= 25 && v <= 200 ? v : 80 });
  loadSmart();
});
$("quiet").addEventListener("change", async () => {
  await chrome.storage.local.set({ quietVideo: $("quiet").checked });
  loadSmart();
});
$("newtab").addEventListener("change", async () => {
  await chrome.storage.local.set({ newTabDash: $("newtab").checked });
  loadSmart();
});
// another Facebook address instead of the dashboard (empty = the Marketplace Selling dashboard); anything that is not a Facebook address is ignored
$("ntUrl").addEventListener("change", async () => {
  const v = $("ntUrl").value.trim();
  let ok = false;
  try {
    const u = new URL(v);
    ok = u.protocol === "https:" && /^(www\.|web\.)?facebook\.com$/i.test(u.hostname);
  } catch (e) {
    ok = false;
  }
  if (!v || ok) await chrome.storage.local.set({ ntUrl: v });
  else $("ntUrl").value = "";
  loadSmart();
});
$("safetyMin").addEventListener("change", async () => {
  let v = Math.round(Number($("safetyMin").value) || 20);
  v = Math.max(5, Math.min(120, v));
  $("safetyMin").value = v;
  await chrome.storage.local.set({ safetyMin: v });
  loadSmart();
});

loadFields();
loadSmart();
refreshStatus();
setInterval(refreshStatus, 3000);
setInterval(loadSmart, 5000);
