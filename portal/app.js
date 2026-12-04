// Better Tym Portal. One page, no outside libraries.
// Talks to Supabase (sign-in, leads, requests) and to the content service (site words).
import { render } from "./render.js";

const CFG = Object.assign({
  url: "https://zrwveutuuikapjspmpoq.supabase.co",
  key: "sb_publishable_YIUtbnmE5oMqjRXOuPiUew_1uMOJGax",
}, window.BT_CONFIG || {});

// Filled in with the release's commit when the site is built, so Account can show which version is running.
const BUILD = "__BUILD__";
window.BT_BUILD = BUILD;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WIDTHS = [320, 375, 768, 1024, 1366, 1440];
const $main = document.getElementById("main");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- building the page safely: text is always inserted as text ----------
let uid = 0;
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false).map((k) => (k instanceof Node ? k : document.createTextNode(String(k)))));
  return el;
}
let typed = false; // has the person typed anything on this screen?
document.addEventListener("input", () => { typed = true; });
let quiet = false; // checking the screen again in the background (see freshen)
function page(...kids) {
  const all = kids.flat(Infinity).filter(Boolean);
  if (quiet) {
    // Keep the current screen up until the fresh one is ready, and never wipe something
    // the person started typing while it loaded.
    if (typed || all.some((k) => k instanceof Element && k.classList.contains("loading"))) return;
    return $main.replaceChildren(...all);
  }
  typed = false;
  $main.replaceChildren(...all);
  window.scrollTo(0, 0);
  $main.focus({ preventScroll: true });
}
function toast(msg, bad) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = `toast on${bad ? " bad" : ""}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = "toast"), 3200);
}
const banner = (text, kind = "") => h("div", { class: `banner ${kind}`, role: kind === "bad" ? "alert" : null }, text);
const back = (href, text) => h("a", { class: "back", href }, "← ", text);
function fmtWhen(iso) {
  const d = new Date(iso), now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
function dialog(...kids) {
  const d = h("dialog", {}, ...kids);
  document.body.append(d);
  d.addEventListener("close", () => d.remove());
  d.showModal();
  return d;
}
function confirmBox(title, text, yes, danger) {
  return new Promise((resolve) => {
    const d = dialog(h("h2", {}, title), h("p", {}, text),
      h("div", { class: "row" },
        h("button", { class: `btn ${danger ? "danger" : ""}`, onclick: () => { resolve(true); d.close(); } }, yes),
        h("button", { class: "btn ghost", onclick: () => { resolve(false); d.close(); } }, "Cancel")));
    d.addEventListener("cancel", () => resolve(false));
  });
}

// ---------- sign-in and requests ----------
class AuthError extends Error { constructor() { super("Please sign in again."); } }
const store = {
  get() { try { return JSON.parse(localStorage.getItem("bt.session")); } catch { return null; } },
  set(s) { localStorage.setItem("bt.session", JSON.stringify(s)); },
  clear() { localStorage.removeItem("bt.session"); },
};
let session = store.get();

async function authPost(path, body, token) {
  const r = await fetch(`${CFG.url}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: CFG.key, "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.msg || j.error_description || j.message || "That didn't work.");
    e.status = r.status;
    throw e;
  }
  return j;
}
function keep(j) {
  session = {
    access_token: j.access_token, refresh_token: j.refresh_token,
    expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600),
    user: { id: j.user?.id, email: j.user?.email },
  };
  store.set(session);
}
let refreshing = null;
async function accessToken(force) {
  if (!session) throw new AuthError();
  if (force || session.expires_at - 60 < Date.now() / 1000) {
    refreshing ||= authPost("token?grant_type=refresh_token", { refresh_token: session.refresh_token }).then(keep).finally(() => (refreshing = null));
    try { await refreshing; } catch { session = null; store.clear(); throw new AuthError(); }
  }
  return session.access_token;
}
async function request(url, opts = {}, retry = true) {
  const token = await accessToken();
  const r = await fetch(url, { ...opts, headers: { apikey: CFG.key, Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(opts.headers || {}) } });
  if (r.status === 401 && retry) { await accessToken(true); return request(url, opts, false); }
  const text = await r.text();
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch { j = null; }
  if (!r.ok) {
    const e = new Error((j && (j.error || j.message)) || `Something went wrong (${r.status}).`);
    e.status = r.status;
    throw e;
  }
  return j;
}
const db = {
  get: (path) => request(`${CFG.url}/rest/v1/${path}`),
  post: (table, body) => request(`${CFG.url}/rest/v1/${table}`, { method: "POST", body: JSON.stringify(body), headers: { Prefer: "return=representation" } }),
  patch: (path, body) => request(`${CFG.url}/rest/v1/${path}`, { method: "PATCH", body: JSON.stringify(body), headers: { Prefer: "return=representation" } }),
  del: (path) => request(`${CFG.url}/rest/v1/${path}`, { method: "DELETE" }),
  rpc: (name, args = {}) => request(`${CFG.url}/rest/v1/rpc/${name}`, { method: "POST", body: JSON.stringify(args) }),
};
const fn = (name, body) => request(`${CFG.url}/functions/v1/${name}`, { method: "POST", body: JSON.stringify(body) });
async function sendCode(email) {
  const r = await fetch(`${CFG.url}/functions/v1/login`, {
    method: "POST", headers: { "Content-Type": "application/json", apikey: CFG.key }, body: JSON.stringify({ email }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "We couldn't send a code. Try again in a minute.");
}

// ---------- who's signed in, which site ----------
const state = { sites: [], site: null };
let edit = null;
const isStaff = () => state.sites.some((s) => s.role === "staff");
const canEdit = () => ["staff", "owner", "editor"].includes(state.site?.role);
const roleName = (r) => ({ staff: "Better Tym staff", owner: "Owner", editor: "Editor", viewer: "View only" })[r] || r;

function chrome(on) {
  document.getElementById("top").hidden = !on;
  document.getElementById("tabs").hidden = !on;
  document.body.classList.toggle("no-tabs", !on);
  document.getElementById("site-name").textContent = on ? state.site?.name || "" : "";
  document.getElementById("admin-tab").hidden = !(on && isStaff());
}
async function loadSites() {
  state.sites = await db.rpc("my_sites");
  const saved = localStorage.getItem("bt.site");
  state.site = state.sites.find((s) => s.id === saved) || state.sites[0] || null;
  chrome(true);
  refreshLeadCount();
}
function pickSite(id) {
  state.site = state.sites.find((s) => s.id === id) || state.site;
  localStorage.setItem("bt.site", state.site.id);
  edit = null;
  chrome(true);
  refreshLeadCount();
}
async function refreshLeadCount() {
  const b = document.getElementById("lead-count");
  if (!state.site) return (b.hidden = true);
  try {
    const rows = await db.get(`leads?select=id&site_id=eq.${state.site.id}&handled=eq.false&is_spam=eq.false&limit=100`);
    b.textContent = rows.length > 99 ? "99+" : rows.length;
    b.hidden = rows.length === 0;
  } catch { b.hidden = true; }
}
async function signOut() {
  await alertsOff().catch(() => {});
  if (session) { try { await authPost("logout", {}, session.access_token); } catch { /* signing out anyway */ } }
  session = null;
  store.clear();
  state.sites = [];
  state.site = null;
  edit = null;
  history.replaceState(null, "", location.pathname + "#/");
  showSignIn();
}
function siteSwitcher() {
  if (state.sites.length < 2) return null;
  const sel = h("select", { id: "site-pick", onchange: (e) => { pickSite(e.target.value); route(); } },
    state.sites.map((s) => h("option", { value: s.id, selected: s.id === state.site.id }, s.name)));
  return h("div", { class: "field" }, h("label", { class: "label", for: "site-pick" }, "Website"), sel);
}

// ---------- sign-in screens ----------
function showSignIn(note) {
  chrome(false);
  const email = h("input", { type: "email", id: "email", autocomplete: "email", required: true, value: localStorage.getItem("bt.email") || "" });
  const err = h("span", { class: "err", role: "alert" });
  const btn = h("button", { class: "btn big", type: "submit" }, "Email me a code");
  page(h("form", {
    class: "signin", novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const v = email.value.trim().toLowerCase();
      if (!EMAIL_RE.test(v)) return (err.textContent = "Enter the email address Better Tym has for you.");
      btn.disabled = true; btn.textContent = "Sending…"; err.textContent = "";
      try { await sendCode(v); localStorage.setItem("bt.email", v); showCode(v); }
      catch (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = "Email me a code"; }
    },
  },
  h("span", { class: "logo", "aria-hidden": "true" }, "BT"),
  h("h1", {}, "Better Tym Portal"),
  h("p", { class: "lede" }, "Update your website and see your leads. We'll email you a code to sign in. No password needed."),
  note ? banner(note, "bad") : null,
  h("div", { class: "field" }, h("label", { class: "label", for: "email" }, "Your email"), email),
  err, btn));
}
function codeError(x) {
  if (x.status === 403 || x.status === 400 || x.status === 401) return "That code has already been used or has expired. Each code works once, and a newer email replaces it. Tap “Send a new code” and use the newest one.";
  if (x.status === 429) return "Too many tries. Wait a minute, then try again.";
  if (!x.status) return "Can't reach the portal. Check your connection and try again.";
  return x.message;
}

// Opened from the button in a sign-in email. Ask first: signing in uses up the code, and
// email security scanners that open links shouldn't be able to use it before the person does.
function confirmLink(tokenHash, type) {
  const btn = h("button", { class: "btn big", type: "button" }, "Sign in on this device");
  const err = h("span", { class: "err", role: "alert" });
  btn.addEventListener("click", async () => {
    btn.disabled = true; btn.textContent = "Signing you in…"; err.textContent = "";
    try { keep(await authPost("verify", { type, token_hash: tokenHash })); await start(); }
    catch (x) {
      if (x.status === 403 || x.status === 400 || x.status === 401) return showSignIn("That sign-in link has already been used or has expired. Ask for a new code below.");
      err.textContent = codeError(x);
      btn.disabled = false; btn.textContent = "Sign in on this device";
    }
  });
  page(h("div", { class: "signin" },
    h("span", { class: "logo", "aria-hidden": "true" }, "BT"),
    h("h1", {}, "Sign in here?"),
    h("p", { class: "lede" }, "This signs you in to the Better Tym Portal in this browser."),
    err, btn,
    h("p", { class: "muted small" }, "Using the portal app on your phone's home screen? Don't tap this. Open the app and type the code from the email there instead, because each code works only once.")));
  btn.focus();
}

function showCode(email) {
  const code = h("input", { id: "code", class: "code-input", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "8", pattern: "[0-9]*", required: true });
  const err = h("span", { class: "err", role: "alert" });
  const btn = h("button", { class: "btn big", type: "submit" }, "Sign in");
  page(h("form", {
    class: "signin", novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const v = code.value.replace(/\D/g, "");
      if (v.length < 6) return (err.textContent = "Type the code from the email.");
      btn.disabled = true; btn.textContent = "Checking…"; err.textContent = "";
      try { keep(await authPost("verify", { type: "email", email, token: v })); await start(); }
      catch (x) {
        err.textContent = codeError(x);
        btn.disabled = false; btn.textContent = "Sign in";
      }
    },
  },
  h("span", { class: "logo", "aria-hidden": "true" }, "BT"),
  h("h1", {}, "Check your email"),
  h("p", { class: "lede" }, `We sent a code to ${email}. Type it here. Each code works once, within an hour, and a newer email replaces it.`),
  h("div", { class: "field" }, h("label", { class: "label", for: "code" }, "Sign-in code"), code),
  err, btn,
  h("p", { class: "row" },
    h("button", { type: "button", class: "linkbtn", onclick: async () => { try { await sendCode(email); toast("New code sent."); } catch (x) { toast(x.message, true); } } }, "Send a new code"),
    h("button", { type: "button", class: "linkbtn", onclick: () => showSignIn() }, "Use a different email"))));
  code.focus();
}

// ---------- home ----------
function noSite() {
  page(h("h1", {}, "Almost there"), h("p", { class: "lede" }, "Your login isn't linked to a website yet. Better Tym will set that up."),
    h("button", { class: "btn ghost", onclick: signOut }, "Sign out"));
}
async function home() {
  if (!state.site) return noSite();
  const s = state.site;
  const leadsBox = h("b", {}, "…"), lastBox = h("span", {}, "…"), reqBox = h("b", {}, "…"), dueBox = h("b", {}, "…");
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  page(
    h("h1", {}, s.name),
    h("p", { class: "lede" }, roleName(s.role), " · ", h("a", { href: s.live_url, target: "_blank", rel: "noopener" }, "View the live site ↗")),
    siteSwitcher(),
    canEdit() ? h("p", {}, h("a", { class: "btn big", href: "#/edit" }, "Edit my site")) : null,
    alertsPrompt(),
    h("div", { class: "grid" },
      h("a", { class: "card stat", href: "#/leads" }, leadsBox, h("span", {}, "New leads")),
      h("a", { class: "card stat", href: "#/customers?f=due" }, dueBox, h("span", {}, "Follow-ups due")),
      h("a", { class: "card stat", href: "#/account" }, reqBox, h("span", {}, "Open requests to Better Tym")),
      h("a", { class: "card stat", href: "#/history" }, h("span", { class: "muted small" }, "Last change"), h("div", {}, lastBox))),
    standalone ? null : installCard());
  const [leads, last, reqs, due] = await Promise.all([
    db.get(`leads?select=id&site_id=eq.${s.id}&handled=eq.false&is_spam=eq.false&limit=100`).catch(() => null),
    db.get(`publishes?select=summary,created_at,user_email&site_id=eq.${s.id}&order=created_at.desc&limit=1`).catch(() => null),
    db.get(`requests?select=id&site_id=eq.${s.id}&status=neq.done`).catch(() => null),
    db.rpc("crm_contacts", { p_site: s.id, p_filter: "due", p_today: todayISO(), p_limit: 1 }).catch(() => null),
  ]);
  dueBox.textContent = due ? (due[0] ? Number(due[0].total) : 0) : "–";
  leadsBox.textContent = leads ? leads.length : "–";
  reqBox.textContent = reqs ? reqs.length : "–";
  lastBox.textContent = last && last[0] ? `${last[0].summary} (${fmtWhen(last[0].created_at)})` : "Nothing published from the portal yet.";
}
let installEvent = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; });
function installCard() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return h("div", { class: "card" },
    h("h3", {}, "Put the portal on your phone"),
    ios
      ? h("p", { class: "muted small" }, "In Safari, tap the Share button, then Add to Home Screen. It opens like an app.")
      : installEvent
        ? h("button", { class: "btn small", onclick: async () => { installEvent.prompt(); installEvent = null; } }, "Install the app")
        : h("p", { class: "muted small" }, "On Android, open this page in Chrome and choose Install app from the menu. On a computer, bookmark it."));
}

// ---------- editing: loading, drafts, values ----------
const keysOf = (path) => path.split(".").map((k) => (/^\d+$/.test(k) ? Number(k) : k));
function getIn(obj, path) {
  return keysOf(path).reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
function setIn(obj, path, value) {
  const keys = keysOf(path);
  let cur = obj;
  keys.slice(0, -1).forEach((k, i) => { if (cur[k] == null) cur[k] = typeof keys[i + 1] === "number" ? [] : {}; cur = cur[k]; });
  cur[keys[keys.length - 1]] = value;
}
const allFields = () => edit.fields.sections.flatMap((s) => s.fields.map((f) => ({ ...f, section: s.id })));
const draftKey = () => `bt.draft.${edit.siteId}`;
function saveDraft() {
  clearTimeout(saveDraft.t);
  saveDraft.t = setTimeout(() => {
    try { localStorage.setItem(draftKey(), JSON.stringify({ sha: edit.sha, data: edit.data })); } catch { /* storage full: edits still in memory */ }
  }, 300);
}
function dropDraft() { localStorage.removeItem(draftKey()); }

async function loadEdit(force) {
  const s = state.site;
  if (edit && edit.siteId === s.id && !force) return edit;
  const r = await fn("content", { action: "load", site: s.id });
  edit = {
    siteId: s.id, saved: r.content, data: clone(r.content), sha: r.content_sha, fields: r.fields, template: r.template,
    images: r.images || {}, pending: {}, can_publish: r.can_publish, can_edit: r.can_edit,
    base: r.fields.preview_base || s.live_url, baseline: null,
  };
  try {
    const d = JSON.parse(localStorage.getItem(draftKey()) || "null");
    if (d && d.sha === edit.sha) edit.data = d.data;
    else if (d) dropDraft();
  } catch { dropDraft(); }
  return edit;
}
function changedFields() {
  return allFields().filter((f) => (f.type === "image" ? edit.pending[f.path] : !same(getIn(edit.data, f.path), getIn(edit.saved, f.path))));
}
function problem(f, v) {
  const s = String(v ?? "").replace(/\s*\n\s*/g, " ").trim();
  if (!s && !f.optional) return "This can't be empty.";
  const n = [...s].length;
  if (f.max && n > f.max) return `That's ${n} characters. The limit is ${f.max}.`;
  if (s && f.pattern && !new RegExp(f.pattern).test(s)) return f.pattern_help ? `${f.pattern_help}.` : "That format won't work here.";
  if (s && f.type === "email" && !EMAIL_RE.test(s)) return "That email address doesn't look right.";
  return "";
}
function fieldProblems(f) {
  const v = getIn(edit.data, f.path);
  const t = f.type || "text";
  if (t === "image") return [];
  const count = (n) => {
    if (f.fixed) return [];
    if (f.min_items != null && n < f.min_items) return [`${f.label}: needs at least ${f.min_items}.`];
    if (f.max_items != null && n > f.max_items) return [`${f.label}: at most ${f.max_items}.`];
    return [];
  };
  if (t === "list") return [...count(v.length), ...v.map((x, i) => problem(f, x) && `${f.label}, line ${i + 1}: ${problem(f, x)}`)].filter(Boolean);
  if (t === "items") return [...count(v.length), ...v.flatMap((it, i) => f.item.map((sub) => problem(sub, it[sub.key]) && `${f.label} ${i + 1}, ${sub.label}: ${problem(sub, it[sub.key])}`))].filter(Boolean);
  const p = problem(f, v);
  return p ? [`${f.label}: ${p}`] : [];
}
const allProblems = () => allFields().flatMap((f) => fieldProblems(f).map((text) => ({ text, section: f.section })));

// ---------- editing: screens ----------
async function editHome() {
  if (!state.site) return noSite();
  if (!canEdit()) return page(h("h1", {}, "Edit my site"), banner("Your login can see this site but not change it. Ask the owner or Better Tym for edit access."));
  page(h("h1", {}, "Edit my site"), h("p", { class: "loading" }, "Loading your site's words…"));
  await loadEdit();
  const changed = changedFields();
  page(
    h("h1", {}, "Edit my site"),
    h("p", { class: "lede" }, "Pick a part of the page. Your changes stay here, unpublished, until you press Publish."),
    !edit.can_publish && isStaff() ? banner("Publishing needs a GitHub key saved in Supabase (GITHUB_TOKEN). Editing and preview work now.") : null,
    changed.length ? banner(`${changed.length} unpublished change${changed.length > 1 ? "s" : ""}: ${changed.map((f) => f.label).slice(0, 4).join(", ")}${changed.length > 4 ? " and more" : ""}.`) : null,
    h("ul", { class: "list card" }, edit.fields.sections.map((sec) => {
      const n = changed.filter((f) => f.section === sec.id).length;
      return h("li", {}, h("a", { class: "item", href: `#/edit/${sec.id}` },
        h("span", { class: "grow" }, h("span", { class: "title" }, sec.title), h("span", { class: "sub" }, `${sec.fields.length} thing${sec.fields.length > 1 ? "s" : ""} you can change`)),
        n ? h("span", { class: "pill warn" }, `${n} edited`) : null, h("span", { "aria-hidden": "true" }, "›")));
    })),
    h("p", { class: "row" },
      h("a", { href: "#/history" }, "Earlier versions"),
      changed.length ? h("button", { class: "linkbtn", onclick: discardAll }, "Throw away my unpublished changes") : null),
    actionBar());
}
function actionBar() {
  const n = changedFields().length;
  return h("div", { class: "actionbar" },
    h("a", { class: "btn ghost", href: "#/preview" }, "Preview"),
    h("button", { class: "btn blue", disabled: !n, onclick: publishFlow }, n ? `Publish (${n})` : "Publish"));
}
async function discardAll() {
  if (!(await confirmBox("Throw away your changes?", "Your unpublished edits will be cleared. The live site stays as it is.", "Throw them away", true))) return;
  edit.data = clone(edit.saved);
  edit.pending = {};
  dropDraft();
  toast("Changes cleared.");
  editHome();
}
async function editSection(id) {
  if (!canEdit()) return editHome();
  await loadEdit();
  const sec = edit.fields.sections.find((s) => s.id === id);
  if (!sec) return (location.hash = "#/edit");
  const bar = h("div");
  const refreshBar = () => fill(bar, actionBar());
  const changed = () => { saveDraft(); refreshBar(); };
  page(back("#/edit", "All parts of the page"), h("h1", {}, sec.title),
    h("div", {}, sec.fields.map((f) => fieldEditor(f, changed))), bar);
  refreshBar();
}

function textBox(f, value, onChange, label) {
  const id = `f${++uid}`;
  const long = f.type === "long" || (f.max || 0) > 60;
  const input = long ? h("textarea", { id, rows: 1 }) : h("input", { id, type: f.type === "email" ? "email" : "text", autocomplete: "off" });
  input.value = value ?? "";
  const counter = f.max ? h("span", { class: "counter", "aria-hidden": "true" }) : null;
  const err = h("span", { class: "err", id: `${id}-err` });
  const help = f.help ? h("span", { class: "help", id: `${id}-help` }, f.help) : null;
  input.setAttribute("aria-describedby", [help && `${id}-help`, `${id}-err`].filter(Boolean).join(" "));
  const wrap = h("div", { class: "field" }, h("span", { class: "label" }, h("label", { for: id }, label || f.label), counter), help, input, err);
  const update = () => {
    const n = [...input.value.trim()].length;
    if (counter) { counter.textContent = `${n}/${f.max}`; counter.classList.toggle("over", n > f.max); }
    const p = problem(f, input.value);
    err.textContent = p;
    wrap.classList.toggle("invalid", !!p);
    input.setAttribute("aria-invalid", p ? "true" : "false");
  };
  if (long) {
    const grow = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight + 2}px`; };
    input.addEventListener("input", grow);
    requestAnimationFrame(grow);
  }
  input.addEventListener("input", () => { onChange(input.value); update(); });
  update();
  return wrap;
}
function fieldEditor(f, changed) {
  const t = f.type || "text";
  if (t === "list") return listEditor(f, changed);
  if (t === "items") return itemsEditor(f, changed);
  if (t === "image") return imageEditor(f, changed);
  return textBox(f, getIn(edit.data, f.path), (v) => { setIn(edit.data, f.path, v); changed(); });
}
function moveTools(list, i, redraw, fixed, min) {
  if (fixed) return null;
  const swap = (a, b) => { [list[a], list[b]] = [list[b], list[a]]; redraw(); };
  return h("span", { class: "entry-tools" },
    h("button", { type: "button", class: "icon-btn", title: "Move up", "aria-label": "Move up", disabled: i === 0, onclick: () => swap(i, i - 1) }, "↑"),
    h("button", { type: "button", class: "icon-btn", title: "Move down", "aria-label": "Move down", disabled: i === list.length - 1, onclick: () => swap(i, i + 1) }, "↓"),
    h("button", { type: "button", class: "icon-btn", title: "Remove", "aria-label": "Remove", disabled: list.length <= (min ?? 0), onclick: () => { list.splice(i, 1); redraw(); } }, "✕"));
}
function listEditor(f, changed) {
  const box = h("fieldset", { class: "group" });
  const draw = () => {
    const list = getIn(edit.data, f.path);
    fill(box, h("legend", {}, f.label), f.help ? h("p", { class: "muted small" }, f.help) : null,
      list.map((v, i) => h("div", { class: "listline" },
        textBox({ ...f, help: null }, v, (x) => { list[i] = x; changed(); }, h("span", { class: "sr-only" }, `Line ${i + 1}`)),
        moveTools(list, i, () => { changed(); draw(); }, f.fixed, f.min_items))),
      !f.fixed && list.length < (f.max_items ?? 99) ? h("button", { type: "button", class: "btn ghost small", onclick: () => { list.push(""); changed(); draw(); } }, "+ Add a line") : null);
  };
  draw();
  return box;
}
function itemsEditor(f, changed) {
  const box = h("fieldset", { class: "group" });
  const draw = () => {
    const list = getIn(edit.data, f.path);
    fill(box, h("legend", {}, f.label), f.help ? h("p", { class: "muted small" }, f.help) : null,
      list.map((it, i) => h("div", { class: "entry" },
        h("div", { class: "entry-head" }, h("span", {}, `${f.item_label || "Entry"} ${i + 1}`), moveTools(list, i, () => { changed(); draw(); }, f.fixed, f.min_items)),
        f.item.map((sub) => textBox(sub, it[sub.key], (x) => { it[sub.key] = x; changed(); }, [sub.label, h("span", { class: "sr-only" }, ` (${f.item_label || "Entry"} ${i + 1})`)])))),
      !f.fixed && list.length < (f.max_items ?? 99)
        ? h("button", { type: "button", class: "btn ghost small", onclick: () => { list.push(Object.fromEntries(f.item.map((s) => [s.key, ""]))); changed(); draw(); } }, "+ Add another")
        : null);
  };
  draw();
  return box;
}
function imageEditor(f, changed) {
  const spec = f.image;
  const box = h("div", { class: "field" });
  const draw = () => {
    const src = edit.pending[f.path] || `${edit.images[f.path]}?v=${edit.sha.slice(0, 7)}`;
    const file = h("input", { type: "file", accept: "image/*", class: "sr-only", id: `img-${f.path}`, onchange: (e) => e.target.files[0] && cropper(e.target.files[0]) });
    fill(box, h("span", { class: "label" }, f.label, h("span", { class: "counter" }, `${spec.width} × ${spec.height}`)),
      h("img", { class: "photo", src, alt: "", width: spec.width, height: spec.height }),
      h("p", { class: "row" },
        h("label", { class: "btn ghost small", for: `img-${f.path}` }, "Replace photo"), file,
        edit.pending[f.path] ? h("button", { type: "button", class: "linkbtn", onclick: () => { delete edit.pending[f.path]; changed(); draw(); } }, "Keep the old photo") : null));
  };
  async function cropper(blob) {
    let bmp;
    try { bmp = await createImageBitmap(blob, { imageOrientation: "from-image" }); } catch { return toast("That file isn't a photo we can read.", true); }
    const out = h("canvas", { width: spec.width, height: spec.height });
    const ctx = out.getContext("2d");
    const scale = Math.max(spec.width / bmp.width, spec.height / bmp.height);
    const cw = spec.width / scale, ch = spec.height / scale;
    let fx = bmp.width / 2, fy = bmp.height / 2;
    const draw2 = () => {
      const x = Math.min(Math.max(fx - cw / 2, 0), bmp.width - cw), y = Math.min(Math.max(fy - ch / 2, 0), bmp.height - ch);
      fx = x + cw / 2; fy = y + ch / 2;
      ctx.drawImage(bmp, x, y, cw, ch, 0, 0, spec.width, spec.height);
    };
    draw2();
    let drag = null;
    out.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY }; out.setPointerCapture(e.pointerId); });
    out.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const k = cw / out.clientWidth;
      fx -= (e.clientX - drag.x) * k; fy -= (e.clientY - drag.y) * k;
      drag = { x: e.clientX, y: e.clientY };
      draw2();
    });
    out.addEventListener("pointerup", () => (drag = null));
    const d = dialog(h("h2", {}, "Fit your photo"), h("p", { class: "muted small" }, "Drag the photo to choose what shows. It's resized to fit the slot."),
      h("div", { class: "crop" }, out),
      h("div", { class: "row", style: "margin-top:12px" },
        h("button", { class: "btn", onclick: () => {
          const url = out.toDataURL("image/png");
          if (url.length > 5.3e6) return toast("That photo is too detailed to save. Try another.", true);
          edit.pending[f.path] = url; changed(); draw(); d.close();
        } }, "Use this photo"),
        h("button", { class: "btn ghost", onclick: () => d.close() }, "Cancel")));
  }
  draw();
  return box;
}

// ---------- preview and fit checks ----------
function previewHtml(data) {
  const html = render(edit.template, data);
  const base = edit.base.replace(/"/g, "&quot;");
  return html.replace(/<head>/i, `<head><base href="${base}" target="_blank">`);
}
function scanPage(doc, win, w) {
  const found = [];
  const snippet = (el) => (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 70);
  const skip = (el) => el.closest(".ticker, .demo, .demo-frame, .sr-only, [hidden], noscript");
  for (const el of doc.body.querySelectorAll("h1,h2,h3,h4,p,li,td,th,summary,dt,dd,a,button,.flag,.price,.price-sm,.rotator > span")) {
    if (skip(el)) continue;
    const cs = win.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2 && cs.overflowX !== "auto" && cs.overflowX !== "scroll") found.push({ what: "Words don't fit their space", text: snippet(el) });
    else if (r.right > w + 2 && !el.closest("[style*='overflow'], table")) found.push({ what: "Runs off the side of the screen", text: snippet(el) });
  }
  if (!found.length && doc.documentElement.scrollWidth > w + 2) found.push({ what: "The page is wider than the screen", text: "" });
  return found;
}
async function fitCheck(html, onStep) {
  const frame = h("iframe", { "aria-hidden": "true", tabindex: "-1", style: "position:fixed;left:-30000px;top:0;height:1000px;border:0" });
  document.body.append(frame);
  const out = {};
  try {
    for (const w of WIDTHS) {
      frame.style.width = `${w}px`;
      await new Promise((res) => { frame.onload = res; frame.srcdoc = html; });
      const doc = frame.contentDocument, win = frame.contentWindow;
      try { await Promise.race([doc.fonts.ready, sleep(3000)]); } catch { /* fonts didn't report */ }
      await sleep(200);
      out[w] = scanPage(doc, win, w);
      onStep && onStep(w);
    }
  } finally {
    frame.remove();
  }
  return out;
}
// Only problems the edits create count: compare with the saved version at each width
async function newFitProblems(onStep) {
  if (!edit.baseline) edit.baseline = await fitCheck(previewHtml(edit.saved));
  const now = await fitCheck(previewHtml(edit.data), onStep);
  const problems = [];
  for (const w of WIDTHS) {
    const seen = new Set(edit.baseline[w].map((p) => p.what + p.text));
    for (const p of now[w]) if (!seen.has(p.what + p.text)) problems.push({ ...p, width: w });
  }
  const merged = new Map();
  for (const p of problems) {
    const k = p.what + p.text;
    if (!merged.has(k)) merged.set(k, { ...p, widths: [] });
    merged.get(k).widths.push(p.width);
  }
  return [...merged.values()];
}
const widthNames = (ws) => ws.map((w) => (w < 700 ? `phone (${w}px)` : w < 1100 ? `tablet (${w}px)` : `desktop (${w}px)`)).join(", ");

async function preview() {
  if (!canEdit()) return editHome();
  await loadEdit();
  let html;
  try { html = previewHtml(edit.data); } catch (e) { return page(back("#/edit", "Back to editing"), h("h1", {}, "Preview"), banner(`The preview couldn't be drawn: ${e.message}`, "bad")); }
  const sizes = { Phone: 390, Tablet: 820, Desktop: 1280 };
  let current = innerWidth < 700 ? "Phone" : "Desktop";
  const stage = h("div", { class: "stage" });
  const frame = h("iframe", { title: "Preview of your site with your changes" });
  stage.append(frame);
  const fit = () => {
    const w = sizes[current];
    const k = Math.min(1, stage.clientWidth / w);
    frame.style.width = `${w}px`;
    frame.style.height = `${stage.clientHeight / k}px`;
    frame.style.transform = `scale(${k})`;
  };
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Screen size" }, Object.keys(sizes).map((name) =>
    h("button", { type: "button", "aria-pressed": String(name === current), onclick: (e) => {
      current = name;
      seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
      fit();
    } }, name)));
  const result = h("div", { class: "fit", role: "status" }, h("p", { class: "muted small" }, "Checking that everything fits at 6 screen sizes…"));
  page(back("#/edit", "Back to editing"), h("h1", {}, "Preview"),
    h("p", { class: "lede" }, changedFields().length ? "This is your site with your unpublished changes." : "No changes yet. This is your site as it is now."),
    h("div", { class: "preview-bar" }, seg, h("a", { href: edit.base, target: "_blank", rel: "noopener", class: "small" }, "Open the live site ↗")),
    stage, result, actionBar());
  frame.srcdoc = html;
  fit();
  addEventListener("resize", fit);
  if (!changedFields().length) return fill(result, );
  const problems = await newFitProblems();
  fill(result, problems.length
    ? h("div", { class: "banner bad" }, h("strong", {}, "Some words don't fit yet. Shorten them before publishing:"),
        h("ul", {}, problems.map((p) => h("li", {}, `${p.what} on ${widthNames(p.widths)}: “${p.text}”`))))
    : banner("Everything fits on phones, tablets and computers.", "good"));
}

// ---------- publishing ----------
async function publishFlow() {
  await loadEdit();
  const changed = changedFields();
  if (!changed.length) return toast("Nothing to publish yet.");
  const problems = allProblems();
  if (problems.length) {
    const d = dialog(h("h2", {}, "A few things to fix first"),
      h("ul", {}, problems.slice(0, 8).map((p) => h("li", {}, h("a", { href: `#/edit/${p.section}`, onclick: () => d.close() }, p.text)))),
      h("button", { class: "btn", onclick: () => d.close() }, "OK"));
    return;
  }
  if (!edit.can_publish) {
    const d = dialog(h("h2", {}, "Publishing isn't switched on yet"),
      h("p", {}, isStaff() ? "Save a GitHub key as GITHUB_TOKEN in Supabase's Edge Function secrets. Your edits are kept here until then." : "Better Tym is finishing the setup. Your edits are saved on this device until then."),
      h("button", { class: "btn", onclick: () => d.close() }, "OK"));
    return;
  }
  const status = h("p", { class: "muted" }, "Checking that everything fits on phones, tablets and computers…");
  const d = dialog(h("h2", {}, "Publish your changes"), status);
  let fitProblems = [];
  try { fitProblems = await newFitProblems(); } catch { fitProblems = []; }
  if (fitProblems.length && !isStaff()) {
    fill(d, h("h2", {}, "Some words don't fit yet"),
      h("ul", {}, fitProblems.map((p) => h("li", {}, `${p.what} on ${widthNames(p.widths)}: “${p.text}”`))),
      h("div", { class: "row" }, h("a", { class: "btn", href: "#/preview", onclick: () => d.close() }, "See the preview"), h("button", { class: "btn ghost", onclick: () => d.close() }, "Close")));
    return;
  }
  const summary = h("input", { id: "pub-summary", maxlength: "120", placeholder: `Updated ${changed[0].label}` });
  const go = h("button", { class: "btn blue" }, "Publish");
  fill(d, h("h2", {}, "Publish your changes"),
    h("p", {}, `${changed.length} change${changed.length > 1 ? "s" : ""}: ${changed.map((f) => f.label).join(", ")}.`),
    fitProblems.length ? banner(`Staff override: ${fitProblems.length} fit warning${fitProblems.length > 1 ? "s" : ""}. Check the preview.`, "bad") : banner("Everything fits on phones, tablets and computers.", "good"),
    h("div", { class: "field" }, h("label", { class: "label", for: "pub-summary" }, "What changed? (optional)"), summary),
    h("div", { class: "row" }, go, h("button", { class: "btn ghost", onclick: () => d.close() }, "Cancel")));
  go.addEventListener("click", async () => {
    go.disabled = true; go.textContent = "Publishing…";
    try {
      const r = await fn("content", { action: "publish", site: edit.siteId, content: edit.data, base_sha: edit.sha, summary: summary.value, images: edit.pending });
      for (const [p, url] of Object.entries(edit.pending)) edit.images[p] = url;
      edit.saved = clone(edit.data);
      edit.sha = r.content_sha;
      edit.pending = {};
      edit.baseline = null;
      dropDraft();
      d.close();
      watchLive(r.commit, "Published");
    } catch (e) {
      go.disabled = false; go.textContent = "Publish";
      if (e.status === 409) {
        fill(d, h("h2", {}, "Someone else just published"), h("p", {}, "Their change is live. Load it, and your edits will be put back on top so you can publish again."),
          h("button", { class: "btn", onclick: async () => { d.close(); await reloadKeepingMine(); } }, "Load it"));
      } else toast(e.message, true);
    }
  });
}
async function reloadKeepingMine() {
  const mine = changedFields().filter((f) => f.type !== "image").map((f) => [f.path, clone(getIn(edit.data, f.path))]);
  const pending = edit.pending;
  dropDraft();
  await loadEdit(true);
  for (const [p, v] of mine) setIn(edit.data, p, v);
  edit.pending = pending;
  saveDraft();
  editHome();
}
function watchLive(commit, what) {
  const msg = h("p", {}, "Your site updates in about a minute. You can keep using the portal.");
  const d = dialog(h("h2", {}, `${what}!`), msg, h("button", { class: "btn ghost", onclick: () => d.close() }, "Close"));
  (async () => {
    for (let i = 0; i < 30; i++) {
      await sleep(i < 6 ? 8000 : 15000);
      if (!d.isConnected) return;
      try {
        const r = await fn("content", { action: "status", site: state.site.id, commit });
        if (r.live) {
          fill(msg, "It's live. ", h("a", { href: state.site.live_url, target: "_blank", rel: "noopener" }, "See your site ↗"));
          return;
        }
      } catch { /* keep waiting */ }
    }
    msg.textContent = "It's taking longer than usual. Check the live site in a few minutes, or ask Better Tym.";
  })();
  editHome();
}

async function versions() {
  if (!state.site) return noSite();
  page(back("#/edit", "Back to editing"), h("h1", {}, "Earlier versions"), h("p", { class: "loading" }, "Loading…"));
  await loadEdit();
  const r = await fn("content", { action: "history", site: state.site.id });
  page(back("#/edit", "Back to editing"), h("h1", {}, "Earlier versions"),
    h("p", { class: "lede" }, "Every publish is saved. Put any of these back live in one tap; nothing is ever lost."),
    h("ul", { class: "list card" }, r.versions.map((v) => h("li", {}, h("div", { class: "item" },
      h("span", { class: "grow" }, h("span", { class: "title" }, v.summary), h("span", { class: "sub" }, `${fmtWhen(v.date)} · ${v.by}`)),
      v.current ? h("span", { class: "pill ok" }, "Live now")
        : canEdit() ? h("button", { class: "btn ghost small", onclick: () => restore(v) }, "Put back") : null)))));
}
async function restore(v) {
  const extra = changedFields().length ? " Your unpublished edits will be cleared." : "";
  if (!(await confirmBox("Put this version back?", `The site will go back to the words from ${fmtWhen(v.date)}. What's live now stays in this list, so you can switch back.${extra}`, "Put it back"))) return;
  try {
    const r = await fn("content", { action: "restore", site: state.site.id, commit: v.commit, base_sha: edit.sha });
    dropDraft();
    edit = null;
    watchLive(r.commit, "Restored");
  } catch (e) { toast(e.message, true); }
}

// ---------- leads ----------
async function leads(filter = "new") {
  if (!state.site) return noSite();
  const s = state.site;
  const q = { new: "handled=eq.false&is_spam=eq.false", handled: "handled=eq.true&is_spam=eq.false", spam: "is_spam=eq.true" }[filter] || "handled=eq.false&is_spam=eq.false";
  page(h("h1", {}, "Leads"), h("p", { class: "loading" }, "Loading…"));
  const rows = await db.get(`leads?select=id,name,email,phone,message,created_at,handled&site_id=eq.${s.id}&${q}&order=created_at.desc&limit=100`);
  const chips = [["new", "New"], ["handled", "Handled"], ["spam", "Spam"]];
  page(h("h1", {}, "Leads"),
    h("p", { class: "lede" }, "Messages from your website's forms. You also get each one by email."),
    h("nav", { class: "filters", "aria-label": "Show" }, chips.map(([k, label]) => h("a", { href: `#/leads?f=${k}`, "aria-current": String(k === filter) }, label))),
    rows.length
      ? h("ul", { class: "list card" }, rows.map((l) => h("li", {}, h("a", { class: "item", href: `#/lead/${l.id}` },
          h("span", { class: `dot ${l.handled ? "off" : ""}`, "aria-hidden": "true" }),
          h("span", { class: "grow" }, h("span", { class: "title" }, l.name || l.email || l.phone || "No name"), h("span", { class: "sub" }, l.message || "(no message)")),
          h("span", { class: "when" }, fmtWhen(l.created_at))))))
      : h("p", { class: "card muted" }, { new: "No new leads right now.", handled: "Nothing marked handled yet.", spam: "No spam. Nice." }[filter] || "Nothing here."));
}
async function lead(id) {
  const [l] = await db.get(`leads?select=*,contacts(id,name,email,phone)&id=eq.${encodeURIComponent(id)}`);
  if (!l) return page(back("#/leads", "Leads"), banner("That lead isn't here anymore.", "bad"));
  const site = state.site;
  const others = l.contact_id ? await db.get(`leads?select=id&contact_id=eq.${l.contact_id}`).catch(() => []) : [];
  const set = async (patch, msg) => {
    try { await db.patch(`leads?id=eq.${l.id}`, patch); toast(msg); refreshLeadCount(); lead(id); }
    catch (e) { toast(e.message, true); }
  };
  const rows = [["Email", l.email && h("a", { href: `mailto:${l.email}` }, l.email)], ["Phone", l.phone && h("a", { href: `tel:${l.phone.replace(/[^\d+]/g, "")}` }, l.phone)]];
  for (const [k, v] of Object.entries(l.fields || {})) rows.push([k.charAt(0).toUpperCase() + k.slice(1).replace(/[_-]/g, " "), String(v)]);
  rows.push(["From page", l.page], ["Received", new Date(l.created_at).toLocaleString()]);
  page(back("#/leads", "Leads"),
    h("h1", {}, l.name || l.email || "Lead"),
    l.is_spam ? banner("Marked as spam.") : null,
    h("div", { class: "card" }, h("dl", { class: "kv" }, rows.filter(([, v]) => v).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]))),
    l.message ? h("div", { class: "card" }, h("h3", {}, "Message"), h("p", { class: "message" }, l.message)) : null,
    others.length > 1 ? h("p", { class: "muted small" }, `${others.length} messages from this person so far.`) : null,
    l.contact_id ? h("p", {}, h("a", { class: "btn ghost small", href: `#/customer/${l.contact_id}` }, "Open customer profile →"))
      : !l.is_spam && canEdit() ? h("p", {}, h("button", { class: "btn ghost small", type: "button", onclick: () => saveAsCustomer(l) }, "Save as a customer")) : null,
    h("div", { class: "row" },
      l.email ? h("a", { class: "btn", href: `mailto:${l.email}?subject=${encodeURIComponent(`Re: your message to ${site.name}`)}` }, "Reply by email") : null,
      l.phone ? h("a", { class: "btn ghost", href: `tel:${l.phone.replace(/[^\d+]/g, "")}` }, "Call") : null),
    canEdit() ? h("p", { class: "row", style: "margin-top:16px" },
      l.handled ? h("button", { class: "btn ghost small", onclick: () => set({ handled: false }, "Marked as new.") }, "Mark as new")
        : h("button", { class: "btn ghost small", onclick: () => set({ handled: true }, "Marked handled.") }, "Mark handled"),
      l.is_spam ? h("button", { class: "btn ghost small", onclick: () => set({ is_spam: false }, "Moved back to leads.") }, "Not spam")
        : h("button", { class: "btn ghost small", onclick: () => set({ is_spam: true }, "Moved to spam.") }, "This is spam")) : null);
}

// ---------- customers (the mini CRM) ----------
const STATUSES = [["new", "New"], ["contacted", "Contacted"], ["customer", "Customer"], ["not_a_fit", "Not a fit"]];
const statusName = (s) => (STATUSES.find(([k]) => k === s) || [s, s])[1];
const statusPill = (s) => h("span", { class: `pill ${s === "customer" ? "ok" : s === "new" ? "new" : ""}` }, statusName(s));
const who = (c) => c.name || c.email || c.phone || "No name";
const digitsOf = (p) => String(p || "").replace(/[^\d+]/g, "");
function todayISO(plusDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + plusDays);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function fmtDay(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], { month: "short", day: "numeric", year: y === new Date().getFullYear() ? undefined : "numeric" });
}
function followPill(iso) {
  if (!iso) return null;
  const t = todayISO();
  return h("span", { class: `pill ${iso <= t ? "warn" : ""}` }, iso < t ? `Overdue since ${fmtDay(iso)}` : iso === t ? "Follow up today" : `Follow up ${fmtDay(iso)}`);
}
const crmError = (e) => (e.status === 409 || /duplicate key|contacts_site_email/i.test(e.message) ? "Another customer already has that email address." : e.message);
const fieldBox = (id, label, input, help) => h("div", { class: "field" }, h("label", { class: "label", for: id }, label), help ? h("span", { class: "help", id: `${id}-help` }, help) : null, input);
function cleanContact(name, email, phone) {
  const c = { name: name.trim() || null, email: email.trim().toLowerCase() || null, phone: phone.trim() || null };
  if (!c.name && !c.email && !c.phone) return [null, "Add a name, email or phone number."];
  if (c.email && !EMAIL_RE.test(c.email)) return [null, "That email address doesn't look right."];
  if (c.name && c.name.length > 200) return [null, "That name is too long."];
  if (c.phone && c.phone.length > 50) return [null, "That phone number is too long."];
  return [c, null];
}

const CUST_FILTERS = [["all", "All"], ["due", "Follow-ups due"], ["new", "New"], ["contacted", "Contacted"], ["customer", "Customers"], ["not_a_fit", "Not a fit"]];
function customersHref(f, q) {
  const n = new URLSearchParams();
  if (f && f !== "all") n.set("f", f);
  if (q) n.set("q", q);
  const s = n.toString();
  return `#/customers${s ? `?${s}` : ""}`;
}
async function customers(qs) {
  if (!state.site) return noSite();
  const s = state.site;
  const p = new URLSearchParams(qs || "");
  const filter = CUST_FILTERS.some(([k]) => k === p.get("f")) ? p.get("f") : "all";
  const words = (p.get("q") || "").trim().slice(0, 100);
  const search = h("input", { type: "search", id: "cust-q", value: words, placeholder: "Name, email or phone", autocomplete: "off", enterkeyhint: "search", maxlength: "100" });
  const list = h("ul", { class: "list card" });
  const count = h("p", { class: "muted small", role: "status" }, "Loading…");
  const more = h("button", { class: "btn ghost small", type: "button", hidden: true }, "Show more");
  const row = (c) => h("li", {}, h("a", { class: "item", href: `#/customer/${c.id}` },
    h("span", { class: "grow" },
      h("span", { class: "title" }, who(c)),
      h("span", { class: "sub" }, c.email, c.email && c.phone ? " · " : null, c.phone ? h("span", { class: "nowrap" }, c.phone) : null),
      h("span", { class: "tags" }, statusPill(c.status), followPill(c.follow_up_on), (c.tags || []).slice(0, 3).map((t) => h("span", { class: "tag" }, t)))),
    h("span", { class: "when" }, fmtWhen(c.last_message_at || c.updated_at))));
  page(
    h("div", { class: "spread" }, h("h1", {}, "Customers"), canEdit() ? h("a", { class: "btn small", href: "#/customer/new" }, "+ Add") : null),
    h("p", { class: "lede" }, "Everyone who's filled in a form on your site, plus anyone you add."),
    h("form", { class: "search", role: "search", onsubmit: (e) => { e.preventDefault(); location.hash = customersHref(filter, search.value.trim()); } },
      h("label", { class: "sr-only", for: "cust-q" }, "Search customers"), search, h("button", { class: "btn small", type: "submit" }, "Search")),
    h("nav", { class: "filters", "aria-label": "Show" }, CUST_FILTERS.map(([k, label]) => h("a", { href: customersHref(k, words), "aria-current": String(k === filter) }, label))),
    count, list, more);
  let offset = 0, total = 0;
  async function load() {
    more.disabled = true;
    const rows = await db.rpc("crm_contacts", { p_site: s.id, p_search: words || null, p_filter: filter, p_today: todayISO(), p_limit: 50, p_offset: offset });
    if (rows.length) total = Number(rows[0].total);
    list.append(...rows.map(row));
    offset += rows.length;
    more.hidden = offset >= total;
    more.disabled = false;
    count.textContent = total ? `${total} ${total === 1 ? "person" : "people"}${words ? ` matching “${words}”` : ""}` : "";
    if (!offset) {
      list.hidden = true;
      count.textContent = words ? `No one matches “${words}”.`
        : { due: "No follow-ups due. You're all caught up.", all: "No customers yet. They'll show up here when someone fills in a form on your site." }[filter] || "No one with that status right now.";
      count.className = "card muted";
    }
  }
  more.addEventListener("click", () => load().catch((e) => toast(e.message, true)));
  await load();
}

async function newCustomer() {
  if (!state.site) return noSite();
  if (!canEdit()) { location.hash = "#/customers"; return; }
  const s = state.site;
  const name = h("input", { type: "text", id: "c-name", autocomplete: "off", maxlength: "200" });
  const email = h("input", { type: "email", id: "c-email", autocomplete: "off", maxlength: "320" });
  const phone = h("input", { type: "tel", id: "c-phone", autocomplete: "off", maxlength: "50" });
  const save = h("button", { class: "btn", type: "submit" }, "Add customer");
  page(back("#/customers", "Customers"), h("h1", {}, "Add a customer"),
    h("p", { class: "lede" }, "For someone who called, walked in or emailed you directly."),
    h("form", {
      class: "card form-grid",
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        const [c, problem] = cleanContact(name.value, email.value, phone.value);
        if (problem) return toast(problem, true);
        save.disabled = true;
        try {
          const [made] = await db.post("contacts", { site_id: s.id, ...c });
          toast("Customer added.");
          location.hash = `#/customer/${made.id}`;
        } catch (x) { toast(crmError(x), true); save.disabled = false; }
      },
    }, fieldBox("c-name", "Name", name), fieldBox("c-email", "Email", email), fieldBox("c-phone", "Phone", phone), save));
  name.focus();
}

async function customer(id) {
  if (!state.site) return noSite();
  const s = state.site;
  const [c] = await db.get(`contacts?select=*&id=eq.${encodeURIComponent(id)}&site_id=eq.${s.id}`);
  if (!c) return page(back("#/customers", "Customers"), banner("That customer isn't here anymore.", "bad"));
  const [notes, msgs] = await Promise.all([
    db.get(`contact_notes?select=id,body,author_id,author_email,created_at&contact_id=eq.${c.id}&order=created_at.desc&limit=200`),
    db.get(`leads?select=id,form,message,created_at,handled,is_spam&contact_id=eq.${c.id}&order=created_at.desc&limit=100`),
  ]);
  const can = canEdit();
  const reload = () => customer(id);

  // Details: a form for people who can edit, a plain list for view-only logins
  let details;
  if (can) {
    const name = h("input", { type: "text", id: "c-name", value: c.name || "", maxlength: "200", autocomplete: "off" });
    const email = h("input", { type: "email", id: "c-email", value: c.email || "", maxlength: "320", autocomplete: "off" });
    const phone = h("input", { type: "tel", id: "c-phone", value: c.phone || "", maxlength: "50", autocomplete: "off" });
    const status = h("select", { id: "c-status" }, STATUSES.map(([k, label]) => h("option", { value: k, selected: k === c.status }, label)));
    const follow = h("input", { type: "date", id: "c-follow", value: c.follow_up_on || "", "aria-describedby": "c-follow-help" });
    const tags = h("input", { type: "text", id: "c-tags", value: (c.tags || []).join(", "), maxlength: "400", autocomplete: "off", "aria-describedby": "c-tags-help" });
    const pick = (days) => h("button", { class: "btn ghost small", type: "button", onclick: () => { follow.value = days == null ? "" : todayISO(days); } },
      days == null ? "Clear" : days === 1 ? "Tomorrow" : days === 7 ? "In a week" : "In a month");
    const save = h("button", { class: "btn", type: "submit" }, "Save changes");
    details = h("form", {
      class: "card form-grid",
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        const [base, problem] = cleanContact(name.value, email.value, phone.value);
        if (problem) return toast(problem, true);
        const tagList = [...new Set(tags.value.split(",").map((t) => t.trim()).filter(Boolean))];
        if (tagList.length > 20) return toast("Use 20 tags or fewer.", true);
        if (tagList.some((t) => t.length > 30)) return toast("Keep each tag under 30 characters.", true);
        const next = { ...base, status: status.value, follow_up_on: follow.value || null, tags: tagList };
        const patch = Object.fromEntries(Object.entries(next).filter(([k, v]) => !same(v, k === "tags" ? c.tags || [] : c[k] ?? null)));
        if (!Object.keys(patch).length) return toast("Nothing has changed.");
        save.disabled = true;
        try { await db.patch(`contacts?id=eq.${c.id}`, patch); toast("Saved."); reload(); }
        catch (x) { toast(crmError(x), true); save.disabled = false; }
      },
    },
      h("div", { class: "two" }, fieldBox("c-name", "Name", name), fieldBox("c-status", "Status", status)),
      h("div", { class: "two" }, fieldBox("c-email", "Email", email), fieldBox("c-phone", "Phone", phone)),
      fieldBox("c-follow", "Follow up on", h("div", {}, follow, h("div", { class: "quick" }, pick(1), pick(7), pick(30), pick(null))), "Shows up under Follow-ups due on that day."),
      fieldBox("c-tags", "Tags", tags, "Separate with commas, like: wedding, repeat customer"),
      save);
  } else {
    details = h("div", { class: "card" }, h("dl", { class: "kv" },
      [["Email", c.email], ["Phone", c.phone], ["Status", statusName(c.status)], ["Follow up on", c.follow_up_on && fmtDay(c.follow_up_on)], ["Tags", (c.tags || []).join(", ")]]
        .filter(([, v]) => v).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])));
  }

  // Notes
  const noteText = h("textarea", { id: "c-note", rows: 3, maxlength: "5000", placeholder: "Called back, sent a quote, prefers texts…" });
  const addBtn = h("button", { class: "btn small", type: "submit" }, "Add note");
  const editNote = (n) => {
    const box = h("textarea", { id: "edit-note", rows: 5, maxlength: "5000", value: n.body });
    const d = dialog(h("h2", {}, "Edit note"), h("label", { class: "sr-only", for: "edit-note" }, "Note"), box,
      h("div", { class: "row", style: "margin-top:12px" },
        h("button", { class: "btn", onclick: async () => {
          const body = box.value.trim();
          if (!body) return toast("A note can't be empty.", true);
          try { await db.patch(`contact_notes?id=eq.${n.id}`, { body }); d.close(); toast("Note saved."); reload(); } catch (x) { toast(x.message, true); }
        } }, "Save"),
        h("button", { class: "btn ghost", onclick: () => d.close() }, "Cancel")));
    box.focus();
  };
  const notesBlock = [
    can ? h("form", {
      class: "card",
      onsubmit: async (e) => {
        e.preventDefault();
        const body = noteText.value.trim();
        if (!body) return toast("Write a note first.", true);
        addBtn.disabled = true;
        try { await db.post("contact_notes", { site_id: s.id, contact_id: c.id, body }); toast("Note added."); reload(); }
        catch (x) { toast(x.message, true); addBtn.disabled = false; }
      },
    }, h("label", { class: "label", for: "c-note" }, "Add a note"), noteText, h("p", { class: "row", style: "margin:10px 0 0" }, addBtn)) : null,
    notes.length ? h("ul", { class: "list card" }, notes.map((n) => h("li", {}, h("div", { class: "note" },
      h("p", { class: "message" }, n.body),
      h("div", { class: "spread" },
        h("span", { class: "muted small" }, `${n.author_email || "Better Tym"} · ${fmtWhen(n.created_at)}`),
        can && (n.author_id === session.user.id || isStaff()) ? h("span", { class: "row" },
          h("button", { class: "linkbtn small", type: "button", onclick: () => editNote(n) }, "Edit"),
          h("button", { class: "linkbtn small", type: "button", onclick: async () => {
            if (!(await confirmBox("Delete this note?", "It can't be brought back.", "Delete note", true))) return;
            try { await db.del(`contact_notes?id=eq.${n.id}`); toast("Note deleted."); reload(); } catch (x) { toast(x.message, true); }
          } }, "Delete")) : null))))) : h("p", { class: "muted" }, "No notes yet."),
  ];

  // Their messages from the website
  const real = msgs.filter((m) => !m.is_spam);
  const msgBlock = real.length ? h("ul", { class: "list card" }, real.map((m) => h("li", {}, h("a", { class: "item", href: `#/lead/${m.id}` },
    h("span", { class: `dot ${m.handled ? "off" : ""}`, "aria-hidden": "true" }),
    h("span", { class: "grow" }, h("span", { class: "title" }, m.form && m.form !== "contact" ? `${m.form.charAt(0).toUpperCase()}${m.form.slice(1)} form` : "Contact form"),
      h("span", { class: "sub" }, m.message || "(no message)")),
    h("span", { class: "when" }, fmtWhen(m.created_at))))))
    : h("p", { class: "muted" }, "No website messages yet.");

  page(back("#/customers", "Customers"),
    h("h1", {}, who(c)),
    h("p", { class: "tags" }, statusPill(c.status), followPill(c.follow_up_on), h("span", { class: "muted small" }, `Added ${fmtWhen(c.created_at)}`)),
    h("div", { class: "row", style: "margin:4px 0 8px" },
      c.email ? h("a", { class: "btn small", href: `mailto:${c.email}?subject=${encodeURIComponent(`Following up from ${s.name}`)}` }, "Email") : null,
      c.phone ? h("a", { class: "btn ghost small", href: `tel:${digitsOf(c.phone)}` }, "Call") : null,
      c.phone ? h("a", { class: "btn ghost small", href: `sms:${digitsOf(c.phone)}` }, "Text") : null),
    h("h2", {}, "Details"), details,
    h("h2", {}, "Notes"), notesBlock,
    h("h2", {}, `Website messages${real.length ? ` (${real.length})` : ""}`), msgBlock);
}

async function saveAsCustomer(l) {
  const email = (l.email || "").trim().toLowerCase() || null;
  try {
    let cid = null;
    if (email) {
      const [hit] = await db.get(`contacts?select=id&site_id=eq.${l.site_id}&email=eq.${encodeURIComponent(email)}`);
      cid = hit?.id || null;
    }
    if (!cid) {
      const [made] = await db.post("contacts", { site_id: l.site_id, name: (l.name || "").trim() || null, email, phone: (l.phone || "").trim() || null });
      cid = made.id;
    }
    await db.patch(`leads?id=eq.${l.id}`, { contact_id: cid });
    toast("Saved as a customer.");
    location.hash = `#/customer/${cid}`;
  } catch (e) { toast(crmError(e), true); }
}

// ---------- lead alerts (web push) ----------
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (isIOS()) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "Chromebook" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}
const b64urlBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
function sameKey(buf, key) {
  if (!buf) return true;
  const a = new Uint8Array(buf), b = b64urlBytes(key);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
async function pushReg() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return null;
  try { return (await navigator.serviceWorker.getRegistration()) || null; } catch { return null; }
}
// "ios-install", "unsupported", "blocked", "off" or "on"
async function alertState() {
  if (isIOS() && !isStandalone()) return { state: "ios-install" };
  const reg = await pushReg();
  if (!reg || !reg.pushManager) return { state: "unsupported" };
  if (Notification.permission === "denied") return { state: "blocked", reg };
  const sub = await reg.pushManager.getSubscription().catch(() => null);
  return { state: sub && Notification.permission === "granted" ? "on" : "off", reg, sub };
}
async function alertsOn() {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error(perm === "denied" ? "Notifications are blocked. Allow them for the portal in your phone or browser settings, then try again." : "Alerts weren't turned on.");
  const reg = await pushReg();
  if (!reg) throw new Error("This browser can't show lead alerts.");
  const { public_key } = await fn("push", { action: "key" });
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, public_key)) { await sub.unsubscribe(); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlBytes(public_key) });
  const j = sub.toJSON();
  await db.rpc("push_register", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_device: deviceName() });
  localStorage.setItem("bt.alerts", "on");
  return sub;
}
async function alertsOff(sub) {
  if (!sub) { const reg = await pushReg(); sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null; }
  localStorage.removeItem("bt.alerts");
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => {});
  if (session) await db.del(`push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`).catch(() => {});
}

function alertsCard(siteAlertsOn) {
  const box = h("div", { class: "card" }, h("h3", {}, "Lead alerts"), h("p", { class: "muted" }, "Checking this device…"));
  const draw = async () => {
    const [{ state: st, sub }, devices] = await Promise.all([alertState(), db.get("push_subscriptions?select=id,endpoint,device,created_at,last_sent_at&order=created_at").catch(() => [])]);
    const busy = (btn, label, job) => async () => {
      btn.disabled = true; btn.textContent = label;
      try { await job(); } catch (x) { toast(x.message, true); }
      draw();
    };
    const on = h("button", { class: "btn", type: "button" }, "Turn on lead alerts");
    on.onclick = busy(on, "Turning on…", async () => { await alertsOn(); toast("Lead alerts are on for this device."); });
    const test = h("button", { class: "btn small", type: "button" }, "Send a test alert");
    test.onclick = busy(test, "Sending…", async () => {
      const r = await fn("push", { action: "test", endpoint: sub?.endpoint, site_id: state.site?.id });
      toast(r.sent ? "Test alert sent. It should pop up in a few seconds." : "The test alert didn't go through. Turn alerts off and on again.", !r.sent);
    });
    const off = h("button", { class: "btn ghost small", type: "button" }, "Turn off on this device");
    off.onclick = busy(off, "Turning off…", async () => { await alertsOff(sub); toast("Lead alerts are off for this device."); });
    const say = {
      "ios-install": "On iPhone and iPad, alerts work in the portal app on your Home Screen. Add it with the steps below, open the portal from your Home Screen, then turn alerts on here.",
      unsupported: "This browser can't show lead alerts. Use Chrome, Edge or Safari, or the portal app on your phone.",
      blocked: "Notifications are blocked for the portal on this device. Allow them in your phone or browser settings, then come back here.",
      off: "Get a notification on this device the moment someone fills in your website's form.",
      on: "Alerts are on for this device. Tapping one opens the lead.",
    }[st];
    const mine = devices.filter((d) => d.endpoint !== sub?.endpoint);
    fill(box,
      h("h3", {}, "Lead alerts"),
      siteAlertsOn === false ? banner(`Lead alerts are switched off for ${state.site.name}. Ask Better Tym to switch them on.`, "") : null,
      h("p", { class: st === "on" ? "" : "muted" }, say),
      st === "off" ? on : null,
      st === "on" ? h("div", { class: "row" }, test, off) : null,
      mine.length ? [h("p", { class: "muted small", style: "margin:14px 0 4px" }, "Also getting alerts:"),
        h("ul", { class: "list" }, mine.map((d) => h("li", {}, h("div", { class: "item" },
          h("span", { class: "grow" }, h("span", { class: "title" }, d.device || "A device"), h("span", { class: "sub" }, `Added ${fmtWhen(d.created_at)}`)),
          h("button", { class: "linkbtn small", type: "button", onclick: async () => {
            try { await db.del(`push_subscriptions?id=eq.${d.id}`); toast("That device won't get alerts anymore."); draw(); } catch (x) { toast(x.message, true); }
          } }, "Stop")))))] : null);
  };
  draw().catch(() => fill(box, h("h3", {}, "Lead alerts"), h("p", { class: "muted" }, "Couldn't check this device. Try again later.")));
  return box;
}

// A one-time nudge on Home for people who haven't turned alerts on yet.
function alertsPrompt() {
  const box = h("div", { hidden: true });
  if (localStorage.getItem("bt.alerts") || localStorage.getItem("bt.alertsPrompt")) return box;
  alertState().then(({ state: st }) => {
    if (st !== "off") return;
    const yes = h("button", { class: "btn small", type: "button" }, "Turn on alerts");
    yes.onclick = async () => {
      yes.disabled = true;
      try { await alertsOn(); toast("Lead alerts are on for this device."); box.hidden = true; }
      catch (x) { toast(x.message, true); yes.disabled = false; }
    };
    fill(box, h("div", { class: "card prompt" },
      h("p", {}, h("b", {}, "Get a buzz when a lead comes in."), " Turn on alerts and this device will show new messages the moment they arrive."),
      h("div", { class: "row" }, yes, h("button", { class: "btn ghost small", type: "button", onclick: () => { localStorage.setItem("bt.alertsPrompt", "no"); box.hidden = true; } }, "Not now"))));
    box.hidden = false;
  }).catch(() => {});
  return box;
}

// ---------- account and Ask Better Tym ----------
async function account() {
  if (!state.site) return noSite();
  const s = state.site;
  page(h("h1", {}, "Account"), h("p", { class: "loading" }, "Loading…"));
  const [siteRow, members, reqs] = await Promise.all([
    db.get(`sites?select=notify_email,alert_push&id=eq.${s.id}`).then((r) => r[0]).catch(() => null),
    ["owner", "staff"].includes(s.role) ? db.get(`site_members?select=email,role&site_id=eq.${s.id}&order=email`).catch(() => []) : Promise.resolve(null),
    db.get(`requests?select=id,body,status,created_at&site_id=eq.${s.id}&order=created_at.desc&limit=20`).catch(() => []),
  ]);
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const thisMonth = reqs.filter((r) => new Date(r.created_at) >= monthStart).length;
  const ask = h("textarea", { id: "ask", rows: 4, maxlength: "5000", placeholder: "A new page, a layout change, something you can't change yourself…" });
  const sendBtn = h("button", { class: "btn", type: "submit" }, "Send to Better Tym");
  page(h("h1", {}, "Account"),
    h("div", { class: "card" }, h("dl", { class: "kv" },
      h("dt", {}, "Signed in as"), h("dd", {}, session.user.email),
      h("dt", {}, "Website"), h("dd", {}, s.name),
      h("dt", {}, "Your access"), h("dd", {}, roleName(s.role)),
      h("dt", {}, "Lead emails go to"), h("dd", {}, siteRow?.notify_email || "Not set"),
      h("dt", {}, "Portal version"), h("dd", {}, BUILD.startsWith("__") ? "development" : BUILD))),
    siteSwitcher(),
    h("h2", {}, "Ask Better Tym"),
    h("p", { class: "muted" }, "For anything you can't change yourself.", s.edits_per_month ? ` Your plan includes ${s.edits_per_month} a month; ${thisMonth} used so far.` : ""),
    canEdit() ? h("form", {
      onsubmit: async (e) => {
        e.preventDefault();
        const body = ask.value.trim();
        if (!body) return toast("Write what you need first.", true);
        sendBtn.disabled = true;
        try { await db.post("requests", { site_id: s.id, body }); toast("Sent. Better Tym will reply by email."); account(); }
        catch (x) { toast(x.message, true); sendBtn.disabled = false; }
      },
    }, h("div", { class: "field" }, h("label", { class: "label", for: "ask" }, "What do you need?"), ask), sendBtn) : null,
    reqs.length ? h("ul", { class: "list card", style: "margin-top:16px" }, reqs.map((r) => h("li", {}, h("div", { class: "item" },
      h("span", { class: "grow" }, h("span", { class: "sub" }, r.body), h("span", { class: "when" }, fmtWhen(r.created_at))),
      h("span", { class: `pill ${r.status === "done" ? "ok" : ""}` }, { open: "Waiting", in_progress: "In progress", done: "Done" }[r.status]))))) : null,
    members ? [h("h2", {}, "Team"), h("ul", { class: "list card" }, members.map((m) => h("li", {}, h("div", { class: "item" }, h("span", { class: "grow" }, m.email || "—"), h("span", { class: "pill" }, roleName(m.role))))))] : null,
    h("h2", {}, "This device"),
    alertsCard(siteRow?.alert_push),
    installCard(),
    h("button", { class: "btn ghost", onclick: signOut }, "Sign out"));
}

// ---------- Better Tym admin ----------
function staffOnly() {
  if (isStaff()) return false;
  location.hash = "#/";
  return true;
}
async function admin() {
  if (staffOnly()) return;
  page(h("h1", {}, "Admin"), h("p", { class: "loading" }, "Loading…"));
  const [rows, health] = await Promise.all([db.rpc("admin_overview"), db.rpc("admin_health").catch(() => null)]);
  const down = (health || []).filter((x) => !x.ok);
  page(h("h1", {}, "Admin"),
    down.length ? banner(`${down.length === 1 ? "Something is" : `${down.length} things are`} down: ${down.map((x) => x.label).join(", ")}. Details under Health.`, "bad") : null,
    h("nav", { class: "filters" }, h("a", { href: "#/admin/requests" }, "Requests"), h("a", { href: "#/admin/activity" }, "Activity"), h("a", { href: "#/admin/invite" }, "Invite someone")),
    h("h2", {}, "Health"),
    health && health.length ? h("ul", { class: "list card" }, health.map((x) => h("li", {}, h("div", { class: "item" },
      h("span", { class: "grow" }, h("span", { class: "title" }, x.label), h("span", { class: "sub" }, x.ok ? `Working, checked ${fmtWhen(x.checked_at)}` : `${x.detail} Down since ${fmtWhen(x.changed_at)}.`)),
      h("span", { class: `pill ${x.ok ? "ok" : "bad"}` }, x.ok ? "Up" : "Down")))))
      : h("p", { class: "card muted" }, health ? "No checks have run yet. The first runs within the hour." : "The health check isn't set up yet."),
    h("h2", {}, "Clients"),
    h("div", { class: "card", style: "overflow-x:auto" }, h("table", { class: "simple" },
      h("thead", {}, h("tr", {}, ["Site", "New leads", "Open requests", "Last publish", "People"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, rows.map((r) => h("tr", {},
        h("td", {}, h("a", { href: `#/admin/site/${r.id}` }, r.name)),
        h("td", {}, r.new_leads), h("td", {}, r.open_requests),
        h("td", {}, r.last_publish ? fmtWhen(r.last_publish) : "—"), h("td", {}, r.members)))))));
}
async function adminRequests() {
  if (staffOnly()) return;
  const rows = await db.get("requests?select=id,body,status,created_at,sites(name)&order=created_at.desc&limit=100");
  page(back("#/admin", "Admin"), h("h1", {}, "Requests"),
    rows.length ? h("ul", { class: "list card" }, rows.map((r) => {
      const sel = h("select", { "aria-label": "Status", onchange: async (e) => {
        try { await db.patch(`requests?id=eq.${r.id}`, { status: e.target.value }); toast("Updated."); } catch (x) { toast(x.message, true); }
      } }, [["open", "Waiting"], ["in_progress", "In progress"], ["done", "Done"]].map(([v, t]) => h("option", { value: v, selected: v === r.status }, t)));
      return h("li", {}, h("div", { class: "item" }, h("span", { class: "grow" }, h("span", { class: "title" }, r.sites?.name || ""), h("span", { class: "sub" }, r.body), h("span", { class: "when" }, fmtWhen(r.created_at))), h("span", { style: "width:150px" }, sel)));
    })) : h("p", { class: "card muted" }, "No requests yet."));
}
async function adminActivity() {
  if (staffOnly()) return;
  const [pubs, ls] = await Promise.all([
    db.get("publishes?select=summary,created_at,user_email,kind,sites(name)&order=created_at.desc&limit=40"),
    db.get("leads?select=id,name,email,created_at,is_spam,sites(name)&order=created_at.desc&limit=40"),
  ]);
  const items = [
    ...pubs.map((p) => ({ at: p.created_at, title: `${p.sites?.name}: ${p.kind === "restore" ? "restored a version" : "published"}`, sub: `${p.summary} · ${p.user_email || ""}` })),
    ...ls.map((l) => ({ at: l.created_at, title: `${l.sites?.name}: new ${l.is_spam ? "spam" : "lead"}`, sub: l.name || l.email || "", href: `#/lead/${l.id}` })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
  page(back("#/admin", "Admin"), h("h1", {}, "Activity"),
    h("ul", { class: "list card" }, items.map((i) => h("li", {}, h(i.href ? "a" : "div", { class: "item", href: i.href },
      h("span", { class: "grow" }, h("span", { class: "title" }, i.title), h("span", { class: "sub" }, i.sub)), h("span", { class: "when" }, fmtWhen(i.at)))))));
}
async function adminInvite() {
  if (staffOnly()) return;
  const pending = await db.get("invites?select=id,email,role,is_staff,created_at,sites(name)&used_at=is.null&order=created_at.desc");
  const email = h("input", { id: "inv-email", type: "email", required: true, autocomplete: "off" });
  const site = h("select", { id: "inv-site" }, state.sites.map((s) => h("option", { value: s.id }, s.name)));
  const role = h("select", { id: "inv-role" }, [["owner", "Owner (can edit, sees team)"], ["editor", "Editor (can edit)"], ["viewer", "View only"]].map(([v, t]) => h("option", { value: v, selected: v === "owner" }, t)));
  const staff = h("input", { type: "checkbox", id: "inv-staff" });
  page(back("#/admin", "Admin"), h("h1", {}, "Invite someone"),
    h("p", { class: "lede" }, "They get an email with a sign-in code. No passwords."),
    h("form", {
      class: "card",
      onsubmit: async (e) => {
        e.preventDefault();
        const v = email.value.trim().toLowerCase();
        if (!EMAIL_RE.test(v)) return toast("Check the email address.", true);
        try {
          await db.post("invites", { email: v, site_id: site.value, role: role.value, is_staff: staff.checked });
          await sendCode(v);
          toast(`Invite sent to ${v}.`);
          adminInvite();
        } catch (x) { toast(x.message, true); }
      },
    },
    h("div", { class: "field" }, h("label", { class: "label", for: "inv-email" }, "Their email"), email),
    h("div", { class: "field" }, h("label", { class: "label", for: "inv-site" }, "Website"), site),
    h("div", { class: "field" }, h("label", { class: "label", for: "inv-role" }, "Access"), role),
    h("label", { class: "check", for: "inv-staff" }, staff, "Also Better Tym staff (sees every client)"),
    h("button", { class: "btn", type: "submit" }, "Send invite")),
    h("h2", {}, "Waiting to sign in"),
    pending.length ? h("ul", { class: "list card" }, pending.map((i) => h("li", {}, h("div", { class: "item" },
      h("span", { class: "grow" }, h("span", { class: "title" }, i.email), h("span", { class: "sub" }, `${i.sites?.name || "All sites"} · ${roleName(i.is_staff ? "staff" : i.role)}`)),
      h("button", { class: "btn ghost small", onclick: async () => { try { await sendCode(i.email); toast("Sent again."); } catch (x) { toast(x.message, true); } } }, "Resend"),
      h("button", { class: "btn danger small", onclick: async () => { await db.del(`invites?id=eq.${i.id}`); toast("Invite cancelled."); adminInvite(); } }, "Cancel"))))) : h("p", { class: "muted" }, "Nobody waiting."));
}
async function adminSite(id) {
  if (staffOnly()) return;
  const [[s], members] = await Promise.all([
    db.get(`sites?select=*&id=eq.${encodeURIComponent(id)}`),
    db.get(`site_members?select=user_id,email,role&site_id=eq.${encodeURIComponent(id)}&order=email`),
  ]);
  if (!s) return page(back("#/admin", "Admin"), banner("That site isn't here.", "bad"));
  const notify = h("input", { id: "s-notify", type: "email", value: s.notify_email || "" });
  const origins = h("input", { id: "s-origins", value: (s.allowed_origins || []).join(", ") });
  const live = h("input", { id: "s-live", value: s.live_url || "" });
  const plan = h("input", { id: "s-plan", value: s.plan || "" });
  const edits = h("input", { id: "s-edits", inputmode: "numeric", value: s.edits_per_month ?? "" });
  const pushOn = h("input", { type: "checkbox", id: "s-push", checked: s.alert_push !== false });
  const preview = h("input", { type: "checkbox", id: "s-preview", checked: s.alert_preview !== false });
  const symbol = h("input", { id: "s-symbol", value: s.alert_symbol ?? "🔔", maxlength: "8", autocomplete: "off", style: "max-width:8rem" });
  const fld = (id, label, input, help) => h("div", { class: "field" }, h("label", { class: "label", for: id }, label), help ? h("span", { class: "help" }, help) : null, input);
  page(back("#/admin", "Admin"), h("h1", {}, s.name),
    h("form", {
      class: "card",
      onsubmit: async (e) => {
        e.preventDefault();
        const patch = {
          notify_email: notify.value.trim() || null,
          allowed_origins: origins.value.split(",").map((x) => x.trim()).filter(Boolean),
          live_url: live.value.trim() || null, plan: plan.value.trim() || null,
          edits_per_month: edits.value.trim() ? Number(edits.value) : null,
          alert_push: pushOn.checked, alert_preview: preview.checked, alert_symbol: symbol.value.trim(),
        };
        try { await db.patch(`sites?id=eq.${s.id}`, patch); toast("Saved."); await loadSites(); } catch (x) { toast(x.message, true); }
      },
    },
    fld("s-notify", "Lead emails go to", notify),
    fld("s-origins", "Websites allowed to send forms", origins, "Comma-separated, like https://example.com, https://www.example.com"),
    fld("s-live", "Live site address", live),
    fld("s-plan", "Plan", plan),
    fld("s-edits", "Better Tym edits a month", edits),
    h("label", { class: "check", for: "s-push" }, pushOn, "Send lead alerts to their phones and computers"),
    h("label", { class: "check", for: "s-preview" }, preview, "Show the message on the lock screen (off: just \"New lead\")"),
    fld("s-symbol", "Alert symbol", symbol, "Starts every lead alert so it stands out, like 🔔 New lead: Dana. Leave empty for none."),
    h("p", { class: "muted small" }, `Content: ${s.repo || "not set"} · ${s.branch} · ${s.content_path}`),
    h("button", { class: "btn", type: "submit" }, "Save")),
    h("h2", {}, "People"),
    h("ul", { class: "list card" }, members.map((m) => h("li", {}, h("div", { class: "item" },
      h("span", { class: "grow" }, m.email || m.user_id), h("span", { class: "pill" }, roleName(m.role)),
      h("button", { class: "btn danger small", onclick: async () => {
        if (!(await confirmBox("Remove access?", `${m.email} will no longer be able to sign in to ${s.name}.`, "Remove", true))) return;
        try { await db.del(`site_members?site_id=eq.${s.id}&user_id=eq.${m.user_id}`); toast("Removed."); adminSite(id); } catch (x) { toast(x.message, true); }
      } }, "Remove"))))),
    h("p", {}, h("a", { href: "#/admin/invite" }, "Invite someone")));
}

// ---------- routing ----------
const routes = [
  [/^#?\/?$/, home],
  [/^#\/edit$/, editHome],
  [/^#\/edit\/([\w-]+)$/, editSection],
  [/^#\/preview$/, preview],
  [/^#\/history$/, versions],
  [/^#\/leads(?:\?f=(\w+))?$/, leads],
  [/^#\/lead\/([\w-]+)$/, lead],
  [/^#\/customers(?:\?(.*))?$/, customers],
  [/^#\/customer\/new$/, newCustomer],
  [/^#\/customer\/([\w-]+)$/, customer],
  [/^#\/account$/, account],
  [/^#\/admin$/, admin],
  [/^#\/admin\/requests$/, adminRequests],
  [/^#\/admin\/activity$/, adminActivity],
  [/^#\/admin\/invite$/, adminInvite],
  [/^#\/admin\/site\/([\w-]+)$/, adminSite],
];
function setTab(hash) {
  const tab = hash.startsWith("#/edit") || hash.startsWith("#/preview") || hash.startsWith("#/history") ? "edit"
    : hash.startsWith("#/lead") ? "leads" : hash.startsWith("#/customer") ? "customers" : hash.startsWith("#/account") ? "account" : hash.startsWith("#/admin") ? "admin" : "home";
  document.querySelectorAll(".tabs a").forEach((a) => (a.dataset.tab === tab ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
}
async function route() {
  if (!session) return showSignIn();
  const hash = location.hash || "#/";
  for (const [re, view] of routes) {
    const m = re.exec(hash);
    if (!m) continue;
    setTab(hash);
    try { await view(...m.slice(1)); }
    catch (e) {
      if (e instanceof AuthError) return showSignIn("You were signed out. Sign in again to carry on.");
      if (quiet) return; // a background check failed (often the phone has no signal yet): keep what's on screen
      page(h("h1", {}, "Something went wrong"), banner(e.message, "bad"), h("p", {}, h("a", { href: "#/" }, "Back to home")));
    }
    return;
  }
  location.hash = "#/";
}
async function start() {
  await loadSites();
  if (!location.hash.startsWith("#/")) history.replaceState(null, "", location.pathname + "#/");
  route();
}

// Coming back to the portal shows what's new. Phones freeze a tab while it's in the
// background, so an open portal checks again whenever it's shown, right away when a lead
// alert arrives while it's on screen, and every few minutes while it's left open.
// Only screens that show information are checked again, never one with typing on it.
const LIVE = /^#\/(?:leads(?:\?f=\w+)?|lead\/[\w-]+|customers(?:\?.*)?|customer\/(?!new$)[\w-]+|account|admin(?:\/(?:requests|activity))?)?$/;
let freshening = null, hiddenAt = 0, missed = false;
function canFreshen() {
  return Boolean(session) && !typed && LIVE.test(location.hash || "#/");
}
function freshen() {
  if (!canFreshen()) return refreshLeadCount();
  freshening ||= (async () => {
    const y = window.scrollY;
    quiet = true;
    try { await Promise.all([route(), refreshLeadCount()]); }
    finally { quiet = false; freshening = null; }
    if (window.scrollY !== y) window.scrollTo(0, y);
  })();
  return freshening;
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
  const away = Date.now() - hiddenAt;
  if (!session) return;
  if (missed || away > 3000) { missed = false; freshen(); }
  // A tab left open never reloads, so look for a new version of the portal too.
  if (away > 60000) navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
});
window.addEventListener("pageshow", (e) => { if (e.persisted && session) freshen(); });
window.addEventListener("online", () => session && freshen());
setInterval(() => { if (session && document.visibilityState === "visible") freshen(); }, 5 * 60 * 1000);
navigator.serviceWorker?.addEventListener("message", (e) => {
  if (e.data?.type !== "lead-alert" || !session) return;
  if (document.visibilityState === "hidden") { missed = true; return; }
  const isLead = String(e.data.tag || "").startsWith("lead-");
  if (isLead && !canFreshen()) toast(`${e.data.title || "New lead"}. It's in Leads.`);
  freshen();
});

async function boot() {
  window.addEventListener("hashchange", () => session && route());
  const hp = new URLSearchParams(location.hash.slice(1));
  if (hp.get("token_hash")) {
    history.replaceState(null, "", location.pathname + "#/");
    // Already signed in here: leave the code unused, so it still works in the phone app.
    if (!session) return confirmLink(hp.get("token_hash"), hp.get("type") || "magiclink");
  }
  if (!session) return showSignIn();
  try { await start(); }
  catch (e) {
    if (e instanceof AuthError) return showSignIn("You were signed out. Sign in again to carry on.");
    page(h("h1", {}, "Can't reach the portal"), banner(e.message, "bad"), h("button", { class: "btn", onclick: () => location.reload() }, "Try again"));
  }
}

// Offline support. When a new version of the portal arrives, switch to it right away,
// unless the person is in the middle of typing something.
if ("serviceWorker" in navigator && location.protocol === "https:") {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(() => {});
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return;
    if (typed) return toast("A new version of the portal is ready. It loads the next time you open it.");
    reloading = true;
    location.reload();
  });
}
boot();
