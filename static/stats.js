/* Better Tym website stats. No cookies and nothing personal: page views, where visits come from,
   what gets clicked, form use, how far people scroll and how long they stay. Results show in the
   Better Tym Portal.

   Add to a site, in <head>:
     <script defer src="https://bettertym.com/stats.js" data-site="the-site-slug"></script>
   Name the parts of a page with data-stat-name="Prices" (otherwise a <section>'s id is used),
   name a button or link with data-stat="Book a table", and mark each Facebook post with
   data-fb-post="(first words of the post)".
   Don't count your own visits: open the site once with ?bt-ignore=1 on each device
   (?bt-ignore=0 counts them again). Signing in to the portal does this for bettertym.com.

   Google Analytics: when the client connects it in the portal (Account → Google Analytics), the
   page view's answer carries their Measurement ID. Visitors are asked first; Google Analytics
   loads only after they tap OK, and the answer is remembered on that device. Put
   <span data-bt-cookie-choices hidden> · <a href="#">Cookie choices</a></span> in the footer
   so visitors can change their mind (it shows only when Google Analytics is on). */
(function () {
  "use strict";
  var me = document.currentScript;
  var site = me && me.getAttribute("data-site");
  var END = (me && me.getAttribute("data-endpoint")) || "https://zrwveutuuikapjspmpoq.supabase.co/functions/v1/stats";
  if (!site || !/^https?:$/.test(location.protocol) || navigator.webdriver || window.__btStats) return;
  window.__btStats = true;

  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
    } catch (e) { /* storage blocked */ }
    return null;
  }
  var q = new URLSearchParams(location.search);
  if (q.get("bt-ignore") === "1") store("bt.ignore", "1");
  if (q.get("bt-ignore") === "0") store("bt.ignore", null);

  // ---------- Google Analytics, only after the visitor says OK ----------
  var ACCENT = (me && me.getAttribute("data-accent")) || "#1F44D1";
  var gaId = null, note = null;
  function loadGa() {
    if (!gaId || window.gtag) return;
    window["ga-disable-" + gaId] = false;
    var g = document.createElement("script");
    g.async = true; g.src = "https://www.googletagmanager.com/gtag/js?id=" + gaId;
    document.head.appendChild(g);
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag("js", new Date());
    window.gtag("config", gaId);
  }
  function clearGa() {
    if (gaId) window["ga-disable-" + gaId] = true;
    var host = location.hostname.split(".");
    document.cookie.split(";").forEach(function (c) {
      var name = c.split("=")[0].trim();
      if (!/^_ga/.test(name)) return;
      document.cookie = name + "=; Max-Age=0; path=/";
      for (var i = 0; i < host.length - 1; i++) document.cookie = name + "=; Max-Age=0; path=/; domain=." + host.slice(i).join(".");
    });
  }
  function button(text, solid) {
    var b = document.createElement("button");
    b.type = "button"; b.textContent = text; b.setAttribute("data-stat-ignore", "");
    b.style.cssText = "font:inherit;font-weight:700;padding:8px 18px;border-radius:999px;cursor:pointer;border:2px solid " + ACCENT + ";" +
      (solid ? "background:" + ACCENT + ";color:#fff" : "background:transparent;color:" + ACCENT);
    return b;
  }
  function ask() {
    if (note) { note.style.display = ""; return; }
    note = document.createElement("div");
    note.setAttribute("role", "region"); note.setAttribute("aria-label", "Cookie choice"); note.setAttribute("data-stat-ignore", "");
    note.style.cssText = "position:fixed;left:16px;right:16px;bottom:16px;z-index:2147483000;max-width:520px;margin:0 auto;box-sizing:border-box;" +
      "background:#fff;color:#11151F;border:1px solid #D6DBE4;border-radius:14px;padding:14px 16px;font-size:16px;line-height:1.45;" +
      "box-shadow:0 14px 40px -12px rgba(0,0,0,.35);text-align:left";
    var p = document.createElement("p");
    p.style.margin = "0";
    p.textContent = "We use Google Analytics cookies to see how people use this site. Is that OK?";
    var row = document.createElement("p");
    row.style.cssText = "margin:10px 0 0;display:flex;gap:10px;flex-wrap:wrap";
    var yes = button("OK", true), no = button("No thanks", false);
    row.appendChild(yes); row.appendChild(no);
    note.appendChild(p); note.appendChild(row);
    yes.addEventListener("click", function () { store("bt.ga", "yes"); note.style.display = "none"; loadGa(); });
    no.addEventListener("click", function () { store("bt.ga", "no"); note.style.display = "none"; clearGa(); });
    (document.body || document.documentElement).appendChild(note);
  }
  function useGa(id) {
    if (typeof id !== "string" || !/^G-[A-Z0-9]{4,20}$/.test(id)) return;
    gaId = id;
    var links = document.querySelectorAll("[data-bt-cookie-choices]");
    for (var i = 0; i < links.length; i++) {
      links[i].hidden = false;
      links[i].addEventListener("click", function (e) { e.preventDefault(); store("bt.ga", null); ask(); });
    }
    var choice = store("bt.ga");
    if (choice === "yes") loadGa(); else if (choice !== "no") ask();
  }
  function readConfig(r) {
    if (r && r.status === 200) r.json().then(function (c) { if (c && c.ga) useGa(c.ga); }).catch(function () { /* no setting */ });
  }

  if (store("bt.ignore") === "1") {
    // Not counted, but Google Analytics still asks as it would for anyone.
    try { fetch(END, { method: "POST", body: JSON.stringify({ s: site, cfg: true }), headers: { "Content-Type": "text/plain" } }).then(readConfig, function () {}); } catch (e) { /* offline */ }
    return;
  }

  var coarse = !!(window.matchMedia && matchMedia("(pointer: coarse)").matches);
  var device = !coarse ? "desktop" : Math.min(screen.width, screen.height) < 600 ? "phone" : "tablet";
  var path = location.pathname.slice(0, 200);

  // ---------- sending: small batches, by beacon so they survive leaving the page ----------
  var queue = [], count = 0, MAX = 80;
  function add(ev) {
    if (count >= MAX) return;
    count++;
    ev.p = path; ev.d = device;
    queue.push(ev);
  }
  function flush() {
    if (!queue.length) return;
    var body = JSON.stringify({ s: site, e: queue.splice(0, 50) });
    try { if (navigator.sendBeacon && navigator.sendBeacon(END, body)) return; } catch (e) { /* fall through */ }
    try { fetch(END, { method: "POST", body: body, keepalive: true, mode: "no-cors", headers: { "Content-Type": "text/plain" } }); } catch (e) { /* offline */ }
  }

  // ---------- the visit ----------
  var refHost = "";
  try { refHost = document.referrer ? new URL(document.referrer).host.replace(/^www\./, "") : ""; } catch (e) { /* odd referrer */ }
  var internal = !!refHost && refHost === location.host.replace(/^www\./, "");
  var seenTab = null;
  try { seenTab = sessionStorage.getItem("bt.v"); sessionStorage.setItem("bt.v", "1"); } catch (e) { /* blocked */ }
  var entry = !internal && !seenTab;
  var view = { k: "pageview", en: entry };
  if (entry) {
    view.r = document.referrer.slice(0, 500);
    view.u = q.get("utm_source") || "";
    view.m = q.get("utm_medium") || "";
    view.c = q.get("utm_campaign") || "";
  }
  add(view);
  // The page view goes by fetch, so its answer (the Google Analytics setting) can be read.
  try {
    fetch(END, { method: "POST", keepalive: true, body: JSON.stringify({ s: site, e: queue.splice(0, 50) }), headers: { "Content-Type": "text/plain" } })
      .then(readConfig, function () {});
  } catch (e) { flush(); }

  // ---------- naming things ----------
  function clean(s) { return String(s || "").replace(/[→←↗↘]/g, "").replace(/\s+/g, " ").trim().slice(0, 80); }
  function sectionOf(el) {
    var s = el.closest("[data-stat-name]");
    if (s) return clean(s.getAttribute("data-stat-name"));
    s = el.closest("section[id]");
    if (s) return s.id;
    if (el.closest("header, nav")) return "Menu";
    if (el.closest("footer")) return "Footer";
    return "";
  }
  function kindOf(el) {
    var named = el.getAttribute("data-stat-kind");
    if (named) return named;
    if (el.closest("[data-fb-post]")) return "facebook-post";
    var href = el.tagName === "A" ? (el.getAttribute("href") || "") : "";
    if (!href) return "button";
    if (/^tel:/i.test(href)) return "call";
    if (/^mailto:/i.test(href)) return "email";
    if (/^sms:/i.test(href)) return "text";
    if (href.charAt(0) === "#") return "link";
    var u;
    try { u = new URL(href, location.href); } catch (e) { return "link"; }
    var host = u.hostname.replace(/^www\./, ""), hp = host + u.pathname;
    if (/^maps\.google\.|^google\.[a-z.]+\/maps|^maps\.apple\.com|^maps\.app\.goo\.gl|^goo\.gl\/maps/.test(hp)) return "directions";
    if (/(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(host)) return "facebook";
    if (/(^|\.)(instagram\.com|x\.com|twitter\.com|linkedin\.com|tiktok\.com|youtube\.com|pinterest\.com|nextdoor\.com|threads\.net|yelp\.com)$/.test(host)) return "social";
    if (u.host !== location.host) return "outbound";
    return "link";
  }
  function labelOf(el, kind) {
    if (kind === "call" || kind === "email" || kind === "text") {
      var v = (el.getAttribute("href") || "").replace(/^[a-z]+:/i, "").split("?")[0];
      try { v = decodeURIComponent(v); } catch (e) { /* keep as is */ }
      return clean((kind === "call" ? "Call " : kind === "email" ? "Email " : "Text ") + v);
    }
    var t = el.getAttribute("data-stat") || el.getAttribute("aria-label") || el.innerText || el.value || el.title || "";
    if (kind === "facebook-post") {
      var post = clean(el.closest("[data-fb-post]").getAttribute("data-fb-post")).slice(0, 50);
      return clean((post || "Facebook post") + (clean(t) ? " · " + clean(t).slice(0, 24) : ""));
    }
    t = clean(t);
    if (!t && el.tagName === "A") { try { t = new URL(el.href).hostname.replace(/^www\./, ""); } catch (e) { /* none */ } }
    return t;
  }

  // ---------- clicks ----------
  var CLICKABLE = "a[href], button, [role=button], input[type=submit], input[type=button], summary, [data-stat]";
  document.addEventListener("click", function (e) {
    var el = e.target && e.target.closest ? e.target.closest(CLICKABLE) : null;
    if (!el || el.closest("[data-stat-ignore]")) return;
    var kind = kindOf(el), label = labelOf(el, kind);
    if (!label) return;
    add({ k: "click", l: label, ck: kind, sec: sectionOf(el) });
    flush();
  }, true);
  // Sliders and similar: the first time each one is used.
  var slid = [];
  document.addEventListener("input", function (e) {
    var el = e.target;
    if (!el || el.type !== "range" || slid.indexOf(el) >= 0) return;
    slid.push(el);
    add({ k: "click", l: clean(el.getAttribute("data-stat") || el.getAttribute("aria-label") || "Slider").slice(0, 60), ck: "button", sec: sectionOf(el) });
  }, true);

  // ---------- forms: started and sent ----------
  function formName(f) {
    var n = f.getAttribute("data-stat") || f.getAttribute("aria-label") || f.getAttribute("name") || (f.id || "").replace(/[-_]+/g, " ") || "Form";
    n = clean(n);
    return n.charAt(0).toUpperCase() + n.slice(1);
  }
  var started = [];
  document.addEventListener("focusin", function (e) {
    var el = e.target, f = el && el.form;
    if (!f || started.indexOf(f) >= 0 || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    if (el.type === "hidden" || el.tabIndex === -1 || /^_/.test(el.name || "")) return;
    started.push(f);
    add({ k: "form_start", l: formName(f) });
  }, true);
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (!f || f.tagName !== "FORM" || (f.checkValidity && !f.checkValidity())) return;
    add({ k: "form_submit", l: formName(f) });
    flush();
  }, true);

  // ---------- how far down, which parts, how long ----------
  // A part of the page counts as reached once 40% of it (or 40% of a screen, for tall parts) has
  // been above the deepest point the visitor scrolled to, so a quick flick past it still counts.
  var maxScroll = 0, deepest = 0;
  function onScroll() {
    var h = document.documentElement, b = document.body;
    var full = Math.max(h.scrollHeight, b ? b.scrollHeight : 0, 1);
    var bottom = (window.scrollY || h.scrollTop || 0) + window.innerHeight;
    if (bottom > deepest) deepest = bottom;
    var p = Math.round(bottom / full * 100);
    if (p > maxScroll) maxScroll = Math.min(100, p);
  }
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", onScroll, { passive: true });

  var reported = [];
  function partName(el) { return clean(el.getAttribute("data-stat-name") || el.id).slice(0, 60); }
  function parts() {
    var out = [], all = document.querySelectorAll("[data-stat-name], section[id]");
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      // A <section> inside a named part belongs to that part.
      if (!el.hasAttribute("data-stat-name") && el.parentElement && el.parentElement.closest("[data-stat-name]")) continue;
      if (partName(el)) out.push(el);
    }
    return out;
  }
  function reached() {
    onScroll();
    var y = window.scrollY || document.documentElement.scrollTop || 0;
    return parts().filter(function (el) {
      var r = el.getBoundingClientRect();
      if (!r.height) return false;
      return r.top + y + Math.min(r.height, window.innerHeight) * 0.4 <= deepest;
    });
  }

  var visibleSince = document.visibilityState === "visible" ? Date.now() : 0, shown = 0, reportedMs = 0;
  function leaving() {
    if (visibleSince) { shown += Date.now() - visibleSince; visibleSince = 0; }
    var secs = Math.round((shown - reportedMs) / 1000);
    // Only what's new since the last report, in page order.
    var fresh = reached().filter(function (el) { return reported.indexOf(el) < 0; });
    if (secs > 0 || fresh.length) {
      reportedMs += secs * 1000;
      fresh.forEach(function (el) { reported.push(el); });
      add({ k: "engaged", s: Math.max(0, secs), sc: maxScroll, seen: fresh.map(partName) });
    }
    flush();
  }
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") leaving();
    else visibleSince = Date.now();
  });
  addEventListener("pagehide", leaving);
})();
