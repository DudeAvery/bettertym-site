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
const canEdit = () => ["staff", "owner", "editor"].includes(state.site?.role); // the website
const canWork = () => ["staff", "owner", "editor", "leads"].includes(state.site?.role); // leads and customers
const isOwner = () => ["staff", "owner"].includes(state.site?.role); // team, export, import, delete on request
const ROLES = [
  ["owner", "Owner", "Everything: the website, leads, customers, the team, exports and deleting someone's information."],
  ["editor", "Website & leads", "Edits the website and works leads and customers."],
  ["leads", "Leads & customers", "Sees and follows up on leads and customers. Can't change the website."],
  ["viewer", "View only", "Sees leads and customers. Can't change anything."],
];
const roleName = (r) => (r === "staff" ? "Better Tym staff" : (ROLES.find(([k]) => k === r) || [r, r])[1]);
const plural = (n, one, many = `${one}s`) => `${Number(n).toLocaleString()} ${Number(n) === 1 ? one : many}`;
const listWords = (a) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`);

function chrome(on) {
  document.getElementById("top").hidden = !on;
  document.getElementById("tabs").hidden = !on;
  document.body.classList.toggle("no-tabs", !on);
  document.getElementById("site-name").textContent = on ? state.site?.name || "" : "";
  document.getElementById("admin-tab").hidden = !(on && isStaff());
  document.querySelector('.tabs [data-tab="edit"]').hidden = on && !!state.site && !canEdit();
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
    statsHomeCard(),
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
    isOwner() ? h("p", { class: "row", style: "margin:-4px 0 12px" }, h("button", { class: "btn ghost small", type: "button", onclick: () => exportDialog("leads", exportLeads) }, "Export leads")) : null,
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
      : !l.is_spam && canWork() ? h("p", {}, h("button", { class: "btn ghost small", type: "button", onclick: () => saveAsCustomer(l) }, "Save as a customer")) : null,
    h("div", { class: "row" },
      l.email ? h("a", { class: "btn", href: `mailto:${l.email}?subject=${encodeURIComponent(`Re: your message to ${site.name}`)}` }, "Reply by email") : null,
      l.phone ? h("a", { class: "btn ghost", href: `tel:${l.phone.replace(/[^\d+]/g, "")}` }, "Call") : null),
    canWork() ? h("p", { class: "row", style: "margin-top:16px" },
      l.handled ? h("button", { class: "btn ghost small", onclick: () => set({ handled: false }, "Marked as new.") }, "Mark as new")
        : h("button", { class: "btn ghost small", onclick: () => set({ handled: true }, "Marked handled.") }, "Mark handled"),
      l.is_spam ? h("button", { class: "btn ghost small", onclick: () => set({ is_spam: false }, "Moved back to leads.") }, "Not spam")
        : h("button", { class: "btn ghost small", onclick: () => set({ is_spam: true }, "Moved to spam.") }, "This is spam")) : null,
    isOwner() ? h("p", { class: "danger-zone" }, h("button", { class: "linkbtn small danger-link", type: "button",
      onclick: () => forgetPerson({ lead: l.id, name: l.name || l.email || l.phone || "this person", after: "#/leads" }) }, "Delete everything from this person…")) : null);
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
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function followPill(iso, at = null) {
  if (!iso) return null;
  const t = todayISO();
  const time = at ? ` at ${clock(at)}` : "";
  return h("span", { class: `pill ${iso <= t ? "warn" : ""}` }, iso < t ? `Overdue since ${fmtDay(iso)}` : iso === t ? `Follow up today${time}` : `Follow up ${fmtDay(iso)}${time}`);
}
// "HH:MM" in this device's time for a stored follow-up time
const timeOf = (at) => { if (!at) return ""; const d = new Date(at); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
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
    h("div", { class: "spread" }, h("h1", {}, "Customers"), canWork() ? h("a", { class: "btn small", href: "#/customer/new" }, "+ Add") : null),
    h("p", { class: "lede" }, "Everyone who's filled in a form on your site, plus anyone you add."),
    isOwner() ? h("p", { class: "row", style: "margin:-6px 0 14px" },
      h("a", { class: "btn ghost small", href: "#/import" }, "Import"),
      h("button", { class: "btn ghost small", type: "button", onclick: () => exportDialog("customers", exportCustomers) }, "Export")) : null,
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
  if (!canWork()) { location.hash = "#/customers"; return; }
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
  const can = canWork();
  const reload = () => customer(id);

  // Details: a form for people who can edit, a plain list for view-only logins
  let details;
  if (can) {
    const name = h("input", { type: "text", id: "c-name", value: c.name || "", maxlength: "200", autocomplete: "off" });
    const email = h("input", { type: "email", id: "c-email", value: c.email || "", maxlength: "320", autocomplete: "off" });
    const phone = h("input", { type: "tel", id: "c-phone", value: c.phone || "", maxlength: "50", autocomplete: "off" });
    const status = h("select", { id: "c-status" }, STATUSES.map(([k, label]) => h("option", { value: k, selected: k === c.status }, label)));
    const follow = h("input", { type: "date", id: "c-follow", value: c.follow_up_on || "", "aria-describedby": "c-follow-help" });
    const at = h("input", { type: "time", id: "c-follow-time", value: timeOf(c.follow_up_at), step: "300", "aria-label": "Time (optional)" });
    const tags = h("input", { type: "text", id: "c-tags", value: (c.tags || []).join(", "), maxlength: "400", autocomplete: "off", "aria-describedby": "c-tags-help" });
    const pick = (days) => h("button", { class: "btn ghost small", type: "button", onclick: () => { follow.value = days == null ? "" : todayISO(days); if (days == null) at.value = ""; } },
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
        if (at.value && !follow.value) return toast("Pick a day for the follow-up too.", true);
        const next = { ...base, status: status.value, follow_up_on: follow.value || null, tags: tagList };
        const patch = Object.fromEntries(Object.entries(next).filter(([k, v]) => !same(v, k === "tags" ? c.tags || [] : c[k] ?? null)));
        const when = follow.value && at.value ? new Date(`${follow.value}T${at.value}`).toISOString() : null;
        if ((when ? Date.parse(when) : null) !== (c.follow_up_at ? Date.parse(c.follow_up_at) : null)) patch.follow_up_at = when;
        if (!Object.keys(patch).length) return toast("Nothing has changed.");
        save.disabled = true;
        try { await db.patch(`contacts?id=eq.${c.id}`, patch); toast("Saved."); reload(); }
        catch (x) { toast(crmError(x), true); save.disabled = false; }
      },
    },
      h("div", { class: "two" }, fieldBox("c-name", "Name", name), fieldBox("c-status", "Status", status)),
      h("div", { class: "two" }, fieldBox("c-email", "Email", email), fieldBox("c-phone", "Phone", phone)),
      fieldBox("c-follow", "Follow up on", h("div", {}, h("div", { class: "when-pair" }, follow, at), h("div", { class: "quick" }, pick(1), pick(7), pick(30), pick(null))),
        "Shows up under Follow-ups due on that day. Add a time and you'll get an alert then (on your phone if alerts are on, otherwise by email)."),
      fieldBox("c-tags", "Tags", tags, "Separate with commas, like: wedding, repeat customer"),
      save);
  } else {
    details = h("div", { class: "card" }, h("dl", { class: "kv" },
      [["Email", c.email], ["Phone", c.phone], ["Status", statusName(c.status)], ["Follow up on", c.follow_up_on && `${fmtDay(c.follow_up_on)}${c.follow_up_at ? ` at ${clock(c.follow_up_at)}` : ""}`], ["Tags", (c.tags || []).join(", ")]]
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
    h("p", { class: "tags" }, statusPill(c.status), followPill(c.follow_up_on, c.follow_up_at), h("span", { class: "muted small" }, `Added ${fmtWhen(c.created_at)}`)),
    h("div", { class: "row", style: "margin:4px 0 8px" },
      c.email ? h("a", { class: "btn small", href: `mailto:${c.email}?subject=${encodeURIComponent(`Following up from ${s.name}`)}` }, "Email") : null,
      c.phone ? h("a", { class: "btn ghost small", href: `tel:${digitsOf(c.phone)}` }, "Call") : null,
      c.phone ? h("a", { class: "btn ghost small", href: `sms:${digitsOf(c.phone)}` }, "Text") : null),
    h("h2", {}, "Details"), details,
    h("h2", {}, "Notes"), notesBlock,
    h("h2", {}, `Website messages${real.length ? ` (${real.length})` : ""}`), msgBlock,
    isOwner() ? h("p", { class: "danger-zone" }, h("button", { class: "linkbtn small danger-link", type: "button",
      onclick: () => forgetPerson({ contact: c.id, name: who(c), after: "#/customers" }) }, "Delete this person's information…")) : null);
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
async function account(fbResult) {
  if (!state.site) return noSite();
  const s = state.site;
  // Back from Facebook's sign-in: tidy the address, then say how it went (or offer the Pages).
  let fbPending = null;
  if (fbResult) {
    history.replaceState(null, "", location.pathname + location.search + "#/account");
    if (FB_RESULTS[fbResult]) toast(FB_RESULTS[fbResult][0], FB_RESULTS[fbResult][1]);
    else if (/^[0-9a-f-]{36}$/i.test(fbResult)) fbPending = fbResult;
  }
  page(h("h1", {}, "Account"), h("p", { class: "loading" }, "Loading…"));
  const [siteRow, members, reqs, fbRow] = await Promise.all([
    db.get(`sites?select=notify_email,alert_push,reminders_on,timezone,google_analytics&id=eq.${s.id}`).then((r) => r[0]).catch(() => null),
    isOwner() ? db.get(`site_members?select=role&site_id=eq.${s.id}`).catch(() => []) : Promise.resolve(null),
    db.get(`requests?select=id,body,status,created_at,responded_at&site_id=eq.${s.id}&order=created_at.desc&limit=20`).catch(() => []),
    isOwner() ? db.get(`site_facebook?select=page_name,page_picture,connected_at,connected_by_email&site_id=eq.${s.id}`).then((r) => r[0] || null).catch(() => undefined) : Promise.resolve(undefined),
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
      h("span", { class: "grow" }, h("span", { class: "sub" }, r.body),
        h("span", { class: "when" }, fmtWhen(r.created_at), r.responded_at ? ` · Better Tym replied by email ${fmtWhen(r.responded_at)}` : "")),
      reqPill(r))))) : null,
    members ? [h("h2", {}, "Team"), h("div", { class: "card team-card" },
      h("div", { class: "spread" },
        h("div", {}, h("p", { class: "team-count" }, h("b", {}, members.length), members.length === 1 ? " person can sign in" : " people can sign in"),
          h("p", { class: "muted small" }, "Add your staff, choose what each person can do, see recent changes.")),
        h("a", { class: "btn small", href: "#/team" }, "Manage team")))] : null,
    fbRow !== undefined ? [h("h2", {}, "Facebook"), facebookCard(fbRow, reqs)] : null,
    isOwner() && siteRow ? [h("h2", {}, "Google Analytics"), gaCard(siteRow.google_analytics || null)] : null,
    h("h2", {}, "Emails"),
    remindersCard(siteRow),
    h("h2", {}, "This device"),
    alertsCard(siteRow?.alert_push),
    installCard(),
    h("button", { class: "btn ghost", onclick: signOut }, "Sign out"));
  if (fbPending) pickFacebookPage(fbPending);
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
  const rows = await db.get("requests?select=id,body,status,created_at,responded_at,responded_by,sites(name)&order=created_at.desc&limit=100");
  page(back("#/admin", "Admin"), h("h1", {}, "Requests"),
    rows.length ? h("ul", { class: "list card" }, rows.map((r) => {
      const sel = h("select", { "aria-label": "Status", onchange: async (e) => {
        try { await db.patch(`requests?id=eq.${r.id}`, { status: e.target.value }); toast("Updated."); } catch (x) { toast(x.message, true); }
      } }, REQ_STATUS.map(([v, t]) => h("option", { value: v, selected: v === r.status }, t)));
      return h("li", {}, h("div", { class: "item" }, h("span", { class: "grow" }, h("span", { class: "title" }, r.sites?.name || ""), h("span", { class: "sub" }, r.body),
        h("span", { class: "when" }, fmtWhen(r.created_at), r.responded_at ? ` · ${r.responded_by || "Better Tym"} replied ${fmtWhen(r.responded_at)}` : "")), h("span", { style: "width:150px" }, sel)));
    })) : h("p", { class: "card muted" }, "No requests yet."));
}
async function adminActivity() {
  if (staffOnly()) return;
  const [pubs, ls, acts] = await Promise.all([
    db.get("publishes?select=summary,created_at,user_email,kind,sites(name)&order=created_at.desc&limit=40"),
    db.get("leads?select=id,name,email,created_at,is_spam,sites(name)&order=created_at.desc&limit=40"),
    db.get("activity_log?select=summary,created_at,user_email,kind,sites(name)&order=created_at.desc&limit=40").catch(() => []),
  ]);
  const items = [
    ...acts.map((a) => ({ at: a.created_at, title: `${a.sites?.name}: ${a.summary}`, sub: a.user_email || "" })),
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
  const role = h("select", { id: "inv-role" }, ROLES.map(([v, t]) => h("option", { value: v, selected: v === "owner" }, t)));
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
  const [[s], members, [fbRow]] = await Promise.all([
    db.get(`sites?select=*&id=eq.${encodeURIComponent(id)}`),
    db.get(`site_members?select=user_id,email,role&site_id=eq.${encodeURIComponent(id)}&order=email`),
    db.get(`site_facebook?select=page_name,connected_at,connected_by_email&site_id=eq.${encodeURIComponent(id)}`).catch(() => [null]),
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
  const teamOn = h("input", { type: "checkbox", id: "s-team", checked: s.team_on !== false });
  const remindOn = h("input", { type: "checkbox", id: "s-remind", checked: s.reminders_on !== false });
  const statsOn = h("input", { type: "checkbox", id: "s-stats", checked: !!s.stats_on });
  const tz = h("select", { id: "s-tz" }, TIMEZONES.map(([v, t]) => h("option", { value: v, selected: v === s.timezone }, t)));
  if (!TIMEZONES.some(([v]) => v === s.timezone)) tz.prepend(h("option", { value: s.timezone, selected: true }, s.timezone));
  const thanksOn = h("input", { type: "checkbox", id: "s-thanks", checked: !!s.thanks_on });
  const fromName = h("input", { id: "s-from-name", value: s.thanks_from_name || "", placeholder: s.name, maxlength: "100", autocomplete: "off" });
  const fromEmail = h("input", { id: "s-from-email", type: "email", value: s.thanks_from_email || "", placeholder: `hello@${s.domain || "theirdomain.com"}`, autocomplete: "off" });
  const replyTo = h("input", { id: "s-reply-to", type: "email", value: s.thanks_reply_to || "", placeholder: s.notify_email || "", autocomplete: "off" });
  const subject = h("input", { id: "s-subject", value: s.thanks_subject || "", placeholder: THANKS_SUBJECT, maxlength: "150", autocomplete: "off" });
  const message = h("textarea", { id: "s-message", rows: 8, maxlength: "3000", placeholder: THANKS_BODY }, s.thanks_body || "");
  const testBtn = h("button", { class: "btn ghost small", type: "button" }, "Send a test to me");
  const fld = (id, label, input, help) => h("div", { class: "field" }, h("label", { class: "label", for: id }, label), help ? h("span", { class: "help" }, help) : null, input);
  async function saveSite() {
    const from = fromEmail.value.trim().toLowerCase(), rt = replyTo.value.trim().toLowerCase();
    if (from && !EMAIL_RE.test(from)) { toast("Check the thank-you From address.", true); return false; }
    if (rt && !EMAIL_RE.test(rt)) { toast("Check the Replies go to address.", true); return false; }
    if (thanksOn.checked && !from) { toast("Add the address thank-you emails come from.", true); return false; }
    const patch = {
      notify_email: notify.value.trim() || null,
      allowed_origins: origins.value.split(",").map((x) => x.trim()).filter(Boolean),
      live_url: live.value.trim() || null, plan: plan.value.trim() || null,
      edits_per_month: edits.value.trim() ? Number(edits.value) : null,
      alert_push: pushOn.checked, alert_preview: preview.checked, alert_symbol: symbol.value.trim(),
      team_on: teamOn.checked, reminders_on: remindOn.checked, timezone: tz.value, stats_on: statsOn.checked,
      thanks_on: thanksOn.checked, thanks_from_name: fromName.value.trim() || null, thanks_from_email: from || null,
      thanks_reply_to: rt || null, thanks_subject: subject.value.trim() || null, thanks_body: message.value.trim() || null,
    };
    try { await db.patch(`sites?id=eq.${s.id}`, patch); toast("Saved."); await loadSites(); return true; } catch (x) { toast(x.message, true); return false; }
  }
  testBtn.onclick = async () => {
    if (!fromEmail.value.trim()) return toast("Add the From address first.", true);
    testBtn.disabled = true;
    try {
      if (!(await saveSite())) return;
      const r = await fn("mail", { action: "thanks-test", site_id: s.id });
      toast(`Test sent to ${r.to}. It says “Hi Dana”.`);
    } catch (x) { toast(x.message, true); }
    finally { testBtn.disabled = false; }
  };
  page(back("#/admin", "Admin"), h("h1", {}, s.name),
    h("form", {
      class: "card",
      onsubmit: async (e) => {
        e.preventDefault();
        await saveSite();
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
    h("label", { class: "check", for: "s-team" }, teamOn, "Owners can add and remove their own team"),
    h("label", { class: "check", for: "s-remind" }, remindOn, "Offer email reminders (each person still turns them on for themselves)"),
    h("label", { class: "check", for: "s-stats" }, statsOn, "Website stats in their portal (top plan). Better Tym always sees them."),
    fld("s-tz", "Time zone", tz, "Reminders go out at 8 AM here."),
    h("h3", { style: "margin-top:24px" }, "Thank-you email"),
    h("p", { class: "muted small" }, "Goes to everyone who fills in the form, from the client's own address. That address's domain has to be set up in Resend first (its DNS records), or it won't send. One per person per day, and only a plain first name is used."),
    h("label", { class: "check", for: "s-thanks" }, thanksOn, "Send a thank-you email"),
    h("div", { class: "form-grid" }, h("div", { class: "two" }, fld("s-from-name", "From name", fromName), fld("s-from-email", "From address", fromEmail))),
    fld("s-reply-to", "Replies go to", replyTo, "Leave empty to use the lead email address above."),
    fld("s-subject", "Subject", subject),
    fld("s-message", "Message", message, "Use {first_name} and {business}. Leave empty for the standard message shown."),
    h("p", { class: "row" }, testBtn),
    h("p", { class: "muted small" }, `Content: ${s.repo || "not set"} · ${s.branch} · ${s.content_path}`),
    h("button", { class: "btn", type: "submit" }, "Save")),
    h("h2", {}, "People"),
    h("ul", { class: "list card" }, members.map((m) => h("li", {}, h("div", { class: "item" },
      h("span", { class: "grow" }, m.email || m.user_id), h("span", { class: "pill" }, roleName(m.role)),
      h("button", { class: "btn danger small", onclick: async () => {
        if (!(await confirmBox("Remove access?", `${m.email} will no longer be able to sign in to ${s.name}.`, "Remove", true))) return;
        try { await db.del(`site_members?site_id=eq.${s.id}&user_id=eq.${m.user_id}`); toast("Removed."); adminSite(id); } catch (x) { toast(x.message, true); }
      } }, "Remove"))))),
    h("p", {}, h("a", { href: "#/admin/invite" }, "Invite someone")),
    h("h2", {}, "Facebook"),
    fbRow ? h("div", { class: "card" },
      h("p", { style: "margin:0" }, "Connected to ", h("b", {}, fbRow.page_name), ` since ${fbDate(fbRow.connected_at)}${fbRow.connected_by_email ? ` by ${fbRow.connected_by_email}` : ""}.`),
      h("p", { class: "muted small", style: "margin:10px 0 0" }, "Feed address for their website (newest 3 posts, refreshed every 5 minutes):"),
      feedAddress(`${CFG.url}/functions/v1/facebook?site=${encodeURIComponent(s.slug)}&limit=3`))
      : h("p", { class: "card muted" }, "Not connected. The owner connects it under Account → Facebook."));
}
function feedAddress(url) {
  const copy = h("button", { class: "btn ghost small", type: "button" }, "Copy");
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(url); toast("Copied."); } catch { toast("Couldn't copy. Select the address instead.", true); }
  };
  return h("div", { class: "feed-url" }, h("code", {}, url), copy);
}

// ---------- website stats (built in; the top plan, and Better Tym for every site) ----------
const RANGES = [[7, "7 days"], [30, "30 days"], [90, "90 days"]];
const SOCIAL = new Set(["Facebook", "Instagram", "X", "LinkedIn", "TikTok", "YouTube", "Pinterest", "Reddit", "Nextdoor", "Threads"]);
const CLICK_KIND = { call: "Call", email: "Email", text: "Text", directions: "Directions", facebook: "Facebook", "facebook-post": "Facebook post",
  social: "Social", outbound: "Other website", link: "Link", button: "Button" };
const DEVICE = { phone: "Phones", tablet: "Tablets", desktop: "Computers" };
const fmtNum = (n) => { n = Number(n) || 0; return n < 10000 ? n.toLocaleString() : new Intl.NumberFormat([], { notation: "compact", maximumFractionDigits: 1 }).format(n); };
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const statDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });
const fmtSecs = (s) => { s = Math.round(Number(s) || 0); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`; };
const partLabel = (x) => { x = String(x || ""); return /[A-Z ]/.test(x) ? x : x.length <= 3 ? x.toUpperCase() : (x.charAt(0).toUpperCase() + x.slice(1)).replace(/[-_]+/g, " "); };

// "▲ 12% vs the 30 days before", with the arrow and words carrying it as well as the color.
function delta(cur, prev, days) {
  cur = Number(cur) || 0; prev = Number(prev) || 0;
  const span = `the ${days} days before`;
  if (!prev && !cur) return null;
  if (!prev) return h("span", { class: "delta up" }, `▲ New, none ${span}`);
  const d = Math.round(((cur - prev) / prev) * 100);
  if (d === 0) return h("span", { class: "delta flat" }, `Same as ${span}`);
  return h("span", { class: `delta ${d > 0 ? "up" : "down"}` }, `${d > 0 ? "▲" : "▼"} ${Math.abs(d)}% vs ${span}`);
}

// One series over time: a 2px line with a light wash, a crosshair that snaps to the nearest day,
// the same readout on keyboard focus (arrow keys), and a table view.
const SVGNS = "http://www.w3.org/2000/svg";
function sv(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
  for (const kid of kids) if (kid != null) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
function niceMax(v) {
  if (v <= 2) return 2;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 4, 5, 10]) if (m * p >= v && (m * p) % 2 === 0) return m * p;
  return 10 * p;
}
function lineChart(rows, key, name) {
  const wrap = h("div", { class: "chart" });
  const tip = h("div", { class: "chart-tip", hidden: true });
  let svg = null, at = rows.length - 1, lastW = 0;
  function draw() {
    const W = Math.max(260, Math.round(wrap.clientWidth || 600)), H = 190, L = 40, R = 14, T = 14, B = 28;
    if (W === lastW && svg) return;
    lastW = W;
    const vals = rows.map((r) => Number(r[key]) || 0), max = niceMax(Math.max(1, ...vals));
    const x = (i) => L + (rows.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (rows.length - 1));
    const y = (v) => T + (H - T - B) * (1 - v / max);
    const line = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    const area = `${line}L${x(vals.length - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`;
    const ticks = [0, max / 2, max];
    const xl = rows.length > 2 ? [0, Math.floor((rows.length - 1) / 2), rows.length - 1] : rows.map((_, i) => i);
    const cross = sv("line", { class: "cross", y1: T, y2: H - B, x1: 0, x2: 0, visibility: "hidden" });
    const dot = sv("circle", { class: "dot", r: 4, cx: 0, cy: 0, visibility: "hidden" });
    svg = sv("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", tabindex: "0",
      "aria-label": `${name} per day, ${statDay(rows[0].day)} to ${statDay(rows[rows.length - 1].day)}. Use the arrow keys to read each day.` },
      ...ticks.map((t) => sv("line", { class: "grid", x1: L, x2: W - R, y1: y(t), y2: y(t) })),
      ...ticks.map((t) => sv("text", { class: "tick", x: L - 8, y: y(t) + 4, "text-anchor": "end" }, fmtNum(t))),
      ...xl.map((i) => sv("text", { class: "tick", x: x(i), y: H - 8, "text-anchor": i === 0 && rows.length > 1 ? "start" : i === rows.length - 1 && rows.length > 1 ? "end" : "middle" }, statDay(rows[i].day))),
      sv("path", { class: "area", d: area }),
      sv("path", { class: "line", d: line }),
      sv("circle", { class: "dot end", r: 4, cx: x(vals.length - 1), cy: y(vals[vals.length - 1]) }),
      cross, dot,
      sv("rect", { class: "hit", x: L, y: T, width: W - L - R, height: H - T - B }));
    const show = (i) => {
      at = Math.max(0, Math.min(rows.length - 1, i));
      const cx = x(at), cy = y(vals[at]);
      cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
      dot.setAttribute("cx", cx); dot.setAttribute("cy", cy); dot.setAttribute("visibility", "visible");
      fill(tip, h("b", {}, fmtNum(vals[at])), h("span", {}, `${name} · ${statDay(rows[at].day)}`));
      tip.hidden = false;
      const tw = tip.offsetWidth || 120;
      tip.style.left = `${Math.max(0, Math.min(W - tw, cx - tw / 2))}px`;
      tip.style.top = `${Math.max(0, cy - 56)}px`;
    };
    const hide = () => { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); tip.hidden = true; };
    const nearest = (e) => {
      const r = svg.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W;
      return rows.length === 1 ? 0 : Math.round(((px - L) / (W - L - R)) * (rows.length - 1));
    };
    svg.addEventListener("pointermove", (e) => show(nearest(e)));
    svg.addEventListener("pointerdown", (e) => show(nearest(e)));
    svg.addEventListener("pointerleave", hide);
    svg.addEventListener("focus", () => show(at));
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); show(at + (e.key === "ArrowRight" ? 1 : -1)); }
      if (e.key === "Home") { e.preventDefault(); show(0); }
      if (e.key === "End") { e.preventDefault(); show(rows.length - 1); }
    });
    fill(wrap, svg, tip);
  }
  requestAnimationFrame(draw);
  if ("ResizeObserver" in window) new ResizeObserver(() => draw()).observe(wrap);
  const table = h("details", { class: "table-view" }, h("summary", {}, "Show as a table"),
    h("table", { class: "simple" },
      h("thead", {}, h("tr", {}, ["Day", "Visitors", "Visits", "Page views"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, rows.slice().reverse().map((r) => h("tr", {}, h("td", {}, statDay(r.day)), h("td", {}, fmtNum(r.visitors)), h("td", {}, fmtNum(r.visits)), h("td", {}, fmtNum(r.pageviews)))))));
  return [wrap, table];
}

// Ranked bars: name and value on one line, the bar underneath (one hue; the numbers are printed).
function barList(rows, total, opts = {}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return h("ul", { class: "bars" }, rows.map((r) => h("li", {},
    h("div", { class: "bar-top" },
      h("span", { class: "bar-name" }, r.name, r.chip ? h("span", { class: "chip" }, r.chip) : null, r.sub ? h("span", { class: "bar-sub" }, r.sub) : null),
      h("span", { class: "bar-val" }, opts.percent ? `${pct(r.value, total)}%` : fmtNum(r.value), opts.percent ? h("span", { class: "bar-of" }, ` · ${fmtNum(r.value)}`) : null)),
    h("span", { class: "bar-track", "aria-hidden": "true" }, h("span", { class: "bar-fill", style: `width:${Math.max(1, (r.value / max) * 100).toFixed(1)}%` })))));
}

function statsGate(x) {
  if (x && x.status === 403) return banner("Website stats come with the top plan. Ask Better Tym under Account if you'd like them.");
  return banner(x?.message || "Couldn't load the stats. Try again in a minute.", "bad");
}

async function statsPage(daysArg) {
  if (!state.site) return noSite();
  const s = state.site;
  const days = RANGES.some(([d]) => d === Number(daysArg)) ? Number(daysArg) : 30;
  const body = h("div", { class: "stats-body" }, h("p", { class: "loading" }, "Loading…"));
  const range = h("div", { class: "seg", role: "group", "aria-label": "Time range" }, RANGES.map(([d, t]) =>
    h("a", { class: "seg-btn", href: `#/stats?d=${d}`, "aria-current": d === days ? "true" : null }, t)));
  page(h("h1", {}, "Website stats"),
    h("p", { class: "lede" }, s.name, s.live_url ? [" · ", h("a", { href: s.live_url, target: "_blank", rel: "noopener" }, "View the live site ↗")] : null),
    siteSwitcher(), range, body);
  let d, on = true;
  try {
    [d, on] = await Promise.all([
      db.rpc("stats_summary", { p_site: s.id, p_days: days }),
      isStaff() ? db.get(`sites?select=stats_on&id=eq.${s.id}`).then((r) => r[0]?.stats_on !== false).catch(() => true) : true,
    ]);
  } catch (x) { if (x instanceof AuthError) throw x; return fill(body, statsGate(x)); }
  fill(body, on ? null : banner("This client's plan doesn't include stats, so only Better Tym sees this. Turn them on in Admin."), statsView(d, s));
}

function statsView(d, s) {
  const t = d.totals || {}, p = t.prev || {};
  const own = s.live_url ? `${s.live_url.replace(/\/?$/, "/")}?bt-ignore=1` : "";
  const note = h("p", { class: "muted small stats-note" },
    "No cookies and nothing personal: visitors are counted without knowing who they are. ",
    own ? ["To leave out your own visits, open ", h("a", { href: own, target: "_blank", rel: "noopener" }, own.replace(/^https?:\/\//, "")), " once on each phone and computer you use."] : null);
  if (!d.first_event) {
    return [h("div", { class: "card" }, h("h2", { style: "margin-top:0" }, "No visits yet"),
      h("p", {}, "Stats start with the next visit to the website."),
      isStaff() ? h("p", { class: "muted small" }, "Better Tym: the site needs ", h("code", {}, `<script defer src="https://bettertym.com/stats.js" data-site="${s.slug}"></script>`), " in its <head>, and its address in Admin → Websites allowed to send forms.") : null),
      note];
  }
  const out = [];

  // The headline: visitors, the trend, and the table view.
  out.push(h("section", { class: "card stats-hero", "aria-labelledby": "st-visitors" },
    h("p", { class: "tile-label", id: "st-visitors" }, `Visitors, last ${d.days} days`),
    h("p", { class: "hero-fig" }, fmtNum(t.visitors)),
    delta(t.visitors, p.visitors, d.days),
    lineChart(d.daily || [], "visitors", "Visitors")));

  const tile = (label, value, dl, sub) => h("div", { class: "card tile" }, h("p", { class: "tile-label" }, label), h("p", { class: "tile-fig" }, value), dl, sub ? h("p", { class: "muted small", style: "margin:4px 0 0" }, sub) : null);
  out.push(h("div", { class: "tiles" },
    tile("Visits", fmtNum(t.visits), delta(t.visits, p.visits, d.days)),
    tile("Page views", fmtNum(t.pageviews), delta(t.pageviews, p.pageviews, d.days)),
    tile("Form messages", fmtNum(t.leads), delta(t.leads, p.leads, d.days), "Leads that came in, spam left out"),
    tile("Calls, emails & directions", fmtNum(t.contact_clicks), delta(t.contact_clicks, p.contact_clicks, d.days), "Taps on your phone number, email or map"),
    tile("Time on a page", t.avg_seconds != null ? fmtSecs(t.avg_seconds) : "–", null, "On average")));

  // Where visits come from, social media called out.
  const sources = (d.sources || []).map((x) => ({ name: x.source, value: Number(x.visits) || 0 }));
  const visits = sources.reduce((a, b) => a + b.value, 0);
  const social = sources.filter((x) => SOCIAL.has(x.name)).reduce((a, b) => a + b.value, 0);
  const fb = sources.find((x) => x.name === "Facebook")?.value || 0;
  const top = sources.slice(0, 8), rest = sources.slice(8).reduce((a, b) => a + b.value, 0);
  if (rest) top.push({ name: "Everything else", value: rest });
  top.forEach((x) => { if (SOCIAL.has(x.name)) x.chip = "Social"; if (x.name === "Direct") x.sub = "Typed in, bookmarks, texts and apps"; });
  out.push(h("section", { class: "card", "aria-labelledby": "st-src" }, h("h2", { id: "st-src" }, "Where visitors come from"),
    visits ? h("p", { class: "stat-line" }, social ? `Social media brought ${pct(social, visits)}% of visits${fb ? ` (Facebook ${pct(fb, visits)}%)` : ""}.` : "No visits from social media yet.") : null,
    visits ? barList(top, visits, { percent: true }) : h("p", { class: "muted" }, "No visits in this period."),
    (d.referrers || []).length ? h("details", { class: "more" }, h("summary", {}, "Websites that sent visitors"),
      barList(d.referrers.map((r) => ({ name: r.site, value: Number(r.visits) || 0 })), visits)) : null,
    (d.campaigns || []).length ? h("details", { class: "more" }, h("summary", {}, "Campaign links (utm_campaign)"),
      barList(d.campaigns.map((r) => ({ name: r.campaign, value: Number(r.visits) || 0 })), visits)) : null));

  // How far down the page people get.
  const views = Number(t.pageviews) || 0;
  if ((d.sections || []).length && views) {
    out.push(h("section", { class: "card", "aria-labelledby": "st-parts" }, h("h2", { id: "st-parts" }, "How far people get"),
      h("p", { class: "muted small" }, "Share of page views that reached each part of the page, top to bottom."),
      barList(d.sections.map((x) => ({ name: partLabel(x.section), value: Math.min(Number(x.reached) || 0, views) })), views, { percent: true })));
  }

  // What gets clicked.
  const clicks = (d.clicks || []).map((c) => ({ name: c.label, chip: CLICK_KIND[c.kind] || null, sub: c.section ? partLabel(c.section) : null, value: Number(c.clicks) || 0 }));
  out.push(h("section", { class: "card", "aria-labelledby": "st-clicks" }, h("h2", { id: "st-clicks" }, "What people click"),
    clicks.length ? barList(clicks, 0) : h("p", { class: "muted" }, "No clicks in this period.")));

  // Forms: started, sent, and the leads that arrived.
  const forms = d.forms || [];
  out.push(h("section", { class: "card", "aria-labelledby": "st-forms" }, h("h2", { id: "st-forms" }, "Forms"),
    forms.length ? h("ul", { class: "list plain" }, forms.map((f) => h("li", { class: "form-row" },
      h("b", {}, f.form),
      h("span", {}, `${fmtNum(f.started)} started filling it in · ${fmtNum(f.sent)} sent`, f.started ? ` (${pct(f.sent, f.started)}%)` : "")))) : h("p", { class: "muted" }, "Nobody started a form in this period."),
    h("p", { class: "muted small" }, `${fmtNum(t.leads)} message${Number(t.leads) === 1 ? "" : "s"} arrived as leads (spam left out). `, h("a", { href: "#/leads" }, "See leads"))));

  // Facebook.
  const f = d.facebook || {};
  out.push(h("section", { class: "card", "aria-labelledby": "st-fb" }, h("h2", { id: "st-fb" }, "Facebook"),
    h("div", { class: "mini-tiles" },
      h("div", {}, h("p", { class: "tile-fig" }, fmtNum(f.visits)), h("p", { class: "tile-label" }, "Visits from Facebook")),
      h("div", {}, h("p", { class: "tile-fig" }, fmtNum(f.page_clicks)), h("p", { class: "tile-label" }, "Taps to your Facebook Page")),
      h("div", {}, h("p", { class: "tile-fig" }, fmtNum(f.post_clicks)), h("p", { class: "tile-label" }, "Taps on your posts on the site")))));

  // Devices and pages.
  const dev = (d.devices || []).map((x) => ({ name: DEVICE[x.device] || x.device, value: Number(x.visits) || 0 }));
  const devTotal = dev.reduce((a, b) => a + b.value, 0);
  const pages = d.pages || [];
  out.push(h("div", { class: "two-cards" },
    h("section", { class: "card", "aria-labelledby": "st-dev" }, h("h2", { id: "st-dev" }, "Phones or computers"),
      devTotal ? barList(dev, devTotal, { percent: true }) : h("p", { class: "muted" }, "No visits in this period.")),
    pages.length > 1 ? h("section", { class: "card", "aria-labelledby": "st-pages" }, h("h2", { id: "st-pages" }, "Top pages"),
      barList(pages.map((x) => ({ name: x.path, value: Number(x.views) || 0 })), 0)) : null));
  out.push(note);
  return out;
}

// Home: a small card for sites whose plan includes stats (and for Better Tym).
function statsHomeCard() {
  const slot = h("div", {});
  db.rpc("stats_summary", { p_site: state.site.id, p_days: 7 }).then((d) => {
    const t = d.totals || {};
    const top = (d.sources || [])[0];
    fill(slot, h("a", { class: "card stats-home", href: "#/stats?d=7" },
      h("p", { class: "tile-label" }, "Your website, last 7 days"),
      d.first_event ? [
        h("p", { class: "tile-fig" }, `${fmtNum(t.visitors)} visitor${Number(t.visitors) === 1 ? "" : "s"}`),
        delta(t.visitors, (t.prev || {}).visitors, 7),
        h("p", { class: "muted small", style: "margin:6px 0 0" },
          [top ? `Most came from ${top.source}` : null, `${fmtNum(t.leads)} form message${Number(t.leads) === 1 ? "" : "s"}`].filter(Boolean).join(" · ")),
      ] : h("p", { class: "muted small" }, "Counting starts with the next visit."),
      h("span", { class: "more-link" }, "See all stats →")));
  }).catch(() => slot.remove());
  return slot;
}

// ---------- Google Analytics (the client's own; owners connect it, it's on the site in minutes) ----------
const GA_RE = /^G-[A-Z0-9]{4,20}$/;
function gaCard(current) {
  const s = state.site;
  const card = h("div", { class: "card ga-card" });
  const save = async (id, btn) => {
    btn.disabled = true;
    try {
      const v = await db.rpc("site_google_analytics", { p_site: s.id, p_id: id });
      toast(v ? "Saved. It's on your website within a few minutes." : "Google Analytics is off.");
      fill(card, ...view(v || null));
    } catch (x) { btn.disabled = false; toast(x.message, true); }
  };
  const help = () => h("details", { class: "more" }, h("summary", {}, "Where do I find it?"),
    h("ol", { class: "small" },
      h("li", {}, "Open ", h("a", { href: "https://analytics.google.com/", target: "_blank", rel: "noopener" }, "Google Analytics ↗"), " and sign in."),
      h("li", {}, "Go to Admin (the gear), then Data streams, then your website."),
      h("li", {}, "Copy the Measurement ID. It starts with G-, like G-AB12CD34EF.")),
    h("p", { class: "muted small" }, "No Google Analytics account yet? Create one there for free, add a web data stream for your website's address, then come back with the ID."));
  function form(value) {
    const input = h("input", { id: "ga-id", value: value || "", placeholder: "G-AB12CD34EF", autocomplete: "off", autocapitalize: "characters", spellcheck: "false", inputmode: "text", maxlength: "24" });
    const btn = h("button", { class: "btn blue small", type: "submit" }, "Save");
    return h("form", {
      class: "ga-form",
      onsubmit: (e) => {
        e.preventDefault();
        const v = input.value.trim().toUpperCase();
        if (!GA_RE.test(v)) { toast("That doesn't look like a Measurement ID. It starts with G-, like G-AB12CD34EF.", true); input.focus(); return; }
        save(v, btn);
      },
    }, h("label", { class: "label", for: "ga-id" }, "Measurement ID"), h("div", { class: "ga-row" }, input, btn));
  }
  function view(id) {
    if (!id) {
      return [h("p", { class: "fb-title" }, "See your visitors in your own Google Analytics too"),
        h("p", { class: "muted small" }, "Paste your Measurement ID and it's on your website within a few minutes. Visitors are asked first; Google Analytics only runs for people who tap OK."),
        form(""), help()];
    }
    const change = h("button", { class: "linkbtn", type: "button" }, "Change ID");
    change.onclick = () => fill(card, h("p", { class: "fb-title" }, "Change your Measurement ID"), form(id), help(),
      h("p", { class: "row" }, h("button", { class: "linkbtn", type: "button", onclick: () => fill(card, ...view(id)) }, "Cancel")));
    const off = h("button", { class: "linkbtn danger-link", type: "button" }, "Turn off");
    off.onclick = async () => {
      if (!(await confirmBox("Turn off Google Analytics?", "Your website stops sending visits to Google Analytics within a few minutes. What's already in Google Analytics stays there.", "Turn off", true))) return;
      save("", off);
    };
    return [h("p", { class: "fb-title" }, "Connected: ", h("b", {}, id)),
      h("p", { class: "muted small" }, "Visitors are asked first, and Google Analytics only runs for people who tap OK. Your website's footer has a Cookie choices link so they can change their mind."),
      h("p", { class: "row fb-actions" }, h("a", { href: "https://analytics.google.com/", target: "_blank", rel: "noopener" }, "Open Google Analytics ↗"), change, off)];
  }
  return fill(card, ...view(current));
}

// ---------- requests to Better Tym ----------
const REQ_STATUS = [["open", "Waiting"], ["responded", "Responded"], ["in_progress", "In progress"], ["done", "Done"]];
const reqLabel = (st) => Object.fromEntries(REQ_STATUS)[st] || "Waiting";
const reqPill = (r) => h("span", { class: `pill ${r.status === "done" ? "ok" : r.status === "responded" ? "replied" : ""}` }, reqLabel(r.status));

// ---------- Facebook Page (owners connect it; Better Tym adds the feed to their site) ----------
const FB_PATH = "M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a9 9 0 0 1 1.141.195v3.325a9 9 0 0 0-.653-.036 27 27 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.7 1.7 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647"; // Simple Icons, CC0
const FB_RESULTS = {
  cancelled: ["Facebook connection cancelled.", false],
  expired: ["That Facebook sign-in took too long. Click Connect Facebook to try again.", true],
  no_pages: ["That Facebook account doesn't run any Pages. Sign in with the account that manages your business Page.", true],
  error: ["Facebook didn't finish connecting. Try again in a minute.", true],
};
const fbDate = (iso) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
function fbIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("class", "fb-icon");
  path.setAttribute("d", FB_PATH); svg.append(path);
  return svg;
}
function fbAvatar(src, name) {
  const box = h("span", { class: "fb-avatar", "aria-hidden": "true" }, (name || "?").trim().charAt(0).toUpperCase());
  if (src) {
    const img = h("img", { src, alt: "", referrerpolicy: "no-referrer" });
    img.onerror = () => img.remove();
    box.append(img);
  }
  return box;
}
async function connectFacebook(btn) {
  btn.disabled = true;
  try {
    const r = await fn("facebook-connect", { action: "start", site: state.site.id });
    location.href = r.url; // Facebook's sign-in; it sends them back to #/account
  } catch (x) {
    btn.disabled = false;
    toast(x.message === "not_configured" ? "Connecting Facebook isn't switched on yet. Better Tym is finishing the setup." : x.message, true);
  }
}
// After Facebook's sign-in: the person picks (or confirms) the Page while signed in here.
async function pickFacebookPage(pending) {
  let pages;
  try { pages = await db.rpc("facebook_pending_pages", { p_pending: pending }); } catch (x) { return toast(x.message, true); }
  if (!pages || !pages.length) return toast(FB_RESULTS.expired[0], true);
  const siteName = state.sites.find((x) => x.id === pages[0].site_id)?.name || "your website";
  const one = pages.length === 1;
  let chosen = pages[0].page_id;
  const go = h("button", { class: "btn blue", type: "button" }, "Connect");
  const d = dialog(
    h("h2", {}, one ? "Connect this Facebook Page?" : "Which Facebook Page?"),
    h("p", { class: "muted" }, one ? `Its posts can then show on ${siteName}.` : `Pick the Page whose posts should show on ${siteName}.`),
    h("div", { class: "fb-pick", role: one ? null : "radiogroup", "aria-label": "Facebook Pages" }, pages.map((p, i) =>
      h("label", { class: "fb-option" },
        one ? null : h("input", { type: "radio", name: "fb-page", value: p.page_id, checked: i === 0, onchange: () => (chosen = p.page_id) }),
        fbAvatar(p.page_picture, p.page_name), h("span", { class: "fb-name" }, p.page_name)))),
    h("div", { class: "row" }, go, h("button", { class: "btn ghost", type: "button", onclick: () => d.close() }, "Cancel")));
  go.onclick = async () => {
    go.disabled = true;
    try {
      const name = await db.rpc("facebook_choose", { p_pending: pending, p_page: chosen });
      d.close();
      toast(`Connected ${name}.`);
      account();
    } catch (x) { go.disabled = false; toast(x.message, true); }
  };
}
function facebookCard(row, reqs) {
  const s = state.site;
  if (!row) {
    const btn = h("button", { class: "btn blue small", type: "button" }, fbIcon(), "Connect Facebook");
    btn.onclick = () => connectFacebook(btn);
    return h("div", { class: "card fb-card" }, h("div", { class: "spread" },
      h("div", {}, h("p", { class: "fb-title" }, "Show your Facebook posts on your website"),
        h("p", { class: "muted small" }, "Connect the Facebook Page you post on. Better Tym then adds your newest posts to your site, and they update on their own.")),
      btn));
  }
  const asked = reqs.find((r) => r.status !== "done" && /facebook/i.test(r.body));
  const askBtn = h("button", { class: "btn blue small", type: "button" }, "Ask Better Tym to add it");
  askBtn.onclick = async () => {
    askBtn.disabled = true;
    try {
      await db.post("requests", { site_id: s.id, body: `Please add my Facebook posts to my website. Connected Page: ${row.page_name}.` });
      toast("Sent. Better Tym will be in touch.");
      account();
    } catch (x) { askBtn.disabled = false; toast(x.message, true); }
  };
  const again = h("button", { class: "linkbtn", type: "button" }, "Connect a different Page");
  again.onclick = () => connectFacebook(again);
  const off = h("button", { class: "linkbtn danger-link", type: "button" }, "Disconnect");
  off.onclick = async () => {
    if (!(await confirmBox("Disconnect Facebook?", `Posts from ${row.page_name} will stop showing on your website. You can connect again any time.`, "Disconnect", true))) return;
    try { await db.rpc("facebook_disconnect", { p_site: s.id }); toast("Disconnected."); account(); } catch (x) { toast(x.message, true); }
  };
  return h("div", { class: "card fb-card" },
    h("div", { class: "fb-connected" }, fbAvatar(row.page_picture, row.page_name),
      h("div", {}, h("p", { class: "fb-title" }, "Connected to ", h("b", {}, row.page_name)),
        h("p", { class: "muted small" }, `Since ${fbDate(row.connected_at)}${row.connected_by_email ? ` · by ${row.connected_by_email}` : ""}`))),
    h("div", { class: "fb-next" }, asked
      ? h("p", {}, h("b", {}, "Next: "), asked.status === "responded" && asked.responded_at
        ? `Better Tym replied by email on ${fbDate(asked.responded_at)} about adding your posts. Check your inbox.`
        : `you asked Better Tym to add your posts to your website on ${fbDate(asked.created_at)}. They'll be in touch.`)
      : [h("p", {}, h("b", {}, "Next: "), "ask Better Tym to add your posts to your website."),
        canEdit() ? askBtn : h("p", { class: "muted small" }, "Email dude@bettertym.com to get it set up.")]),
    h("p", { class: "row fb-actions" }, again, off));
}

// ---------- email reminders (each person opts in) ----------
const TIMEZONES = [["America/New_York", "Eastern"], ["America/Chicago", "Central"], ["America/Denver", "Mountain"], ["America/Phoenix", "Arizona"],
  ["America/Los_Angeles", "Pacific"], ["America/Anchorage", "Alaska"], ["Pacific/Honolulu", "Hawaii"]];
const THANKS_SUBJECT = "Thanks for reaching out to {business}";
const THANKS_BODY = "Hi {first_name},\n\nThanks for getting in touch with {business}. We got your message and we'll get back to you soon.\n\nIf anything else comes to mind, just reply to this email.\n\n{business}";

function remindersCard(siteRow) {
  const s = state.site;
  const box = h("div", { class: "card" }, h("p", { class: "muted" }, "Loading…"));
  const remindersOn = !(siteRow && siteRow.reminders_on === false);
  const mainAddress = (siteRow?.notify_email || "").toLowerCase() === (session.user.email || "").toLowerCase();
  const zone = (TIMEZONES.find(([v]) => v === siteRow?.timezone) || [null, "Eastern"])[1];
  db.get(`reminder_prefs?select=new_leads,follow_ups,weekly,send_hour,weekly_day&site_id=eq.${s.id}`).catch(() => []).then(([row]) => {
    const nl = h("input", { type: "checkbox", id: "rem-leads", checked: mainAddress || !!row?.new_leads, disabled: mainAddress });
    const fu = h("input", { type: "checkbox", id: "rem-fu", checked: !!row?.follow_ups });
    const wk = h("input", { type: "checkbox", id: "rem-wk", checked: !!row?.weekly });
    const hourName = (n) => (n === 0 ? "12 AM" : n === 12 ? "Noon" : n < 12 ? `${n} AM` : `${n - 12} PM`);
    const hour = h("select", { id: "rem-hour" }, Array.from({ length: 24 }, (_, n) => h("option", { value: n, selected: n === (row?.send_hour ?? 8) }, hourName(n))));
    const day = h("select", { id: "rem-day" }, ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, n) => h("option", { value: n, selected: n === (row?.weekly_day ?? 1) }, d)));
    const sample = h("button", { class: "btn ghost small", type: "button", hidden: !(row?.follow_ups || row?.weekly) }, "Email me a sample now");
    const save = async (e) => {
      try {
        await request(`${CFG.url}/rest/v1/reminder_prefs?on_conflict=user_id,site_id`, {
          method: "POST",
          body: JSON.stringify({ site_id: s.id, new_leads: mainAddress ? !!row?.new_leads : nl.checked, follow_ups: fu.checked, weekly: wk.checked, send_hour: +hour.value, weekly_day: +day.value }),
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        });
        sample.hidden = !(fu.checked || wk.checked);
        timing.hidden = !(fu.checked || wk.checked);
        dayBox.hidden = !wk.checked;
        toast(e.target === nl ? (nl.checked ? "You'll get an email for every new lead." : "Lead emails turned off.")
          : e.target.type === "checkbox" ? (e.target.checked ? "Turned on. They'll come to your email." : "Turned off.")
          : `Saved. ${wk.checked ? `Summary on ${day.selectedOptions[0].text}s, ` : ""}${hour.selectedOptions[0].text} ${zone} time.`);
      } catch (x) { if (e.target.type === "checkbox") e.target.checked = !e.target.checked; toast(x.message, true); }
    };
    for (const el of [nl, fu, wk, hour, day]) el.addEventListener("change", save);
    const dayBox = h("div", { class: "field", hidden: !row?.weekly }, h("label", { class: "label", for: "rem-day" }, "Weekly summary on"), day);
    const timing = h("div", { class: "form-grid", hidden: !(row?.follow_ups || row?.weekly) }, h("div", { class: "two" },
      h("div", { class: "field" }, h("label", { class: "label", for: "rem-hour" }, `Send at (${zone} time)`), hour), dayBox));
    sample.onclick = async () => {
      sample.disabled = true;
      try { const r = await fn("mail", { action: "sample", site_id: s.id }); toast(`Sent to ${r.to}. Check your inbox.`); }
      catch (x) { toast(x.message, true); }
      finally { sample.disabled = false; }
    };
    fill(box,
      h("p", { class: "muted", style: "margin-top:0" }, `Off unless you turn them on. They go to ${session.user.email}.`),
      h("label", { class: "check", for: "rem-leads" }, nl, h("span", {}, "New leads", h("span", { class: "help-inline" },
        mainAddress ? "Already on: this is the site's main address for lead emails." : "An email for every new message from the website form, with a reply button."))),
      remindersOn ? [
        h("label", { class: "check", for: "rem-fu" }, fu, h("span", {}, "Follow-ups due", h("span", { class: "help-inline" }, "On days someone's due for a follow-up, a list of who."))),
        h("label", { class: "check", for: "rem-wk" }, wk, h("span", {}, "Weekly summary", h("span", { class: "help-inline" }, "New leads, follow-ups and website changes for the week."))),
        timing,
        sample,
        h("p", { class: "muted small", style: "margin:12px 0 0" }, "For one person at an exact time, give their follow-up a time on their customer profile."),
      ] : h("p", { class: "muted small", style: "margin:4px 0 0" }, `Reminder emails are switched off for ${s.name}. Ask Better Tym if you'd like them.`));
  });
  return box;
}

// ---------- delete on request ----------
async function forgetPerson({ contact = null, lead = null, name, after }) {
  const s = state.site;
  let preview;
  try { [preview] = await db.rpc("forget_person", { p_site: s.id, p_contact: contact, p_lead: lead, p_dry_run: true }); }
  catch (x) { return toast(x.message, true); }
  const parts = [preview.profile ? "their customer profile" : null, plural(preview.messages, "website message"), preview.notes ? plural(preview.notes, "note") : null].filter(Boolean);
  const sure = h("input", { type: "checkbox", id: "forget-sure" });
  const go = h("button", { class: "btn danger", type: "button", disabled: true }, "Delete permanently");
  const d = dialog(
    h("h2", {}, `Delete everything about ${name}?`),
    h("p", {}, `For when someone asks you to forget them. This permanently deletes ${listWords(parts)}, including any from the same email address or phone number.`),
    h("p", { class: "muted small" }, "Copies in your email inbox aren't touched; delete those in your email. A record that a deletion happened (not who) is kept for you."),
    h("label", { class: "check", for: "forget-sure" }, sure, "I understand this can't be undone"),
    h("div", { class: "row" }, go, h("button", { class: "btn ghost", type: "button", onclick: () => d.close() }, "Cancel")));
  sure.addEventListener("change", () => (go.disabled = !sure.checked));
  go.onclick = async () => {
    go.disabled = true; go.textContent = "Deleting…";
    try {
      await db.rpc("forget_person", { p_site: s.id, p_contact: contact, p_lead: lead, p_dry_run: false });
      d.close();
      toast(`Deleted. ${name}'s information is gone.`);
      refreshLeadCount();
      if (location.hash === after) route(); else location.hash = after;
    } catch (x) { toast(x.message, true); go.disabled = false; go.textContent = "Delete permanently"; }
  };
}

// ---------- export ----------
async function fetchAll(path) {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const rows = await db.get(`${path}&limit=1000&offset=${offset}`);
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}
const fileSafe = (t) => String(t).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
function stamp(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
async function saveFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  // The Home Screen app on iPhone can't download; the share sheet saves to Files or sends it on.
  if (isIOS() && isStandalone() && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function exportDialog(what, run) {
  const xl = h("button", { class: "btn", type: "button" }, "Excel (.xlsx)");
  const csv = h("button", { class: "btn ghost", type: "button" }, "CSV");
  const d = dialog(h("h2", {}, `Download your ${what}`),
    h("p", {}, "Excel opens in Excel, Google Sheets and Numbers. CSV is for moving them into another system."),
    h("div", { class: "row" }, xl, csv, h("button", { class: "btn ghost", type: "button", onclick: () => d.close() }, "Cancel")));
  const go = async (fmt, btn) => {
    xl.disabled = csv.disabled = true;
    const label = btn.textContent;
    btn.textContent = "Preparing…";
    try { const n = await run(fmt); d.close(); toast(`Downloaded ${plural(n, what === "leads" ? "lead" : "customer")}.`); }
    catch (x) { toast(x.message, true); btn.textContent = label; xl.disabled = csv.disabled = false; }
  };
  xl.onclick = () => go("xlsx", xl);
  csv.onclick = () => go("csv", csv);
}
async function exportCustomers(fmt) {
  const s = state.site;
  const [data, rows] = await Promise.all([import("./data.js"), fetchAll(`contacts?select=name,email,phone,status,tags,follow_up_on,created_at,contact_notes(body,created_at,author_email),leads(created_at,is_spam)&site_id=eq.${s.id}&order=created_at.asc`)]);
  const header = ["Name", "Email", "Phone", "Status", "Tags", "Follow up on", "Customer since", "Website messages", "Last message", "Notes"];
  const body = rows.map((c) => {
    const msgs = (c.leads || []).filter((l) => !l.is_spam).map((l) => l.created_at).sort();
    const notes = (c.contact_notes || []).slice().sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((n) => `${stamp(n.created_at).slice(0, 10)}${n.author_email ? ` (${n.author_email})` : ""}: ${n.body}`).join("\n\n");
    return [c.name || "", c.email || "", c.phone || "", statusName(c.status), (c.tags || []).join(", "), c.follow_up_on || "",
      stamp(c.created_at).slice(0, 10), msgs.length, msgs.length ? stamp(msgs.at(-1)).slice(0, 10) : "", notes];
  });
  const name = `${fileSafe(s.name)} customers ${todayISO()}.${fmt}`;
  await saveFile(fmt === "xlsx" ? data.toXlsx({ sheet: "Customers", header, rows: body, widths: [24, 30, 17, 12, 24, 13, 15, 10, 13, 60] }) : data.toCsv(header, body), name);
  db.rpc("note_export", { p_site: s.id, p_summary: `Downloaded ${plural(rows.length, "customer")} (${fmt === "xlsx" ? "Excel" : "CSV"})` }).catch(() => {});
  return rows.length;
}
async function exportLeads(fmt) {
  const s = state.site;
  const [data, rows] = await Promise.all([import("./data.js"), fetchAll(`leads?select=created_at,name,email,phone,message,form,page,fields,handled&site_id=eq.${s.id}&is_spam=eq.false&order=created_at.desc`)]);
  const keys = [...new Set(rows.flatMap((l) => Object.keys(l.fields || {})))].slice(0, 30);
  const pretty = (k) => k.charAt(0).toUpperCase() + k.slice(1).replace(/[_-]/g, " ");
  const header = ["Received", "Name", "Email", "Phone", "Message", "Status", "Form", "Page", ...keys.map(pretty)];
  const body = rows.map((l) => [stamp(l.created_at), l.name || "", l.email || "", l.phone || "", l.message || "", l.handled ? "Handled" : "New",
    l.form || "", l.page || "", ...keys.map((k) => String(l.fields?.[k] ?? ""))]);
  const name = `${fileSafe(s.name)} leads ${todayISO()}.${fmt}`;
  await saveFile(fmt === "xlsx" ? data.toXlsx({ sheet: "Leads", header, rows: body, widths: [17, 22, 28, 16, 60, 10, 10, 30] }) : data.toCsv(header, body), name);
  db.rpc("note_export", { p_site: s.id, p_summary: `Downloaded ${plural(rows.length, "lead")} (${fmt === "xlsx" ? "Excel" : "CSV"})` }).catch(() => {});
  return rows.length;
}

// ---------- team ----------
async function team() {
  if (!state.site) return noSite();
  if (!isOwner()) { location.hash = "#/account"; return; }
  const s = state.site;
  page(back("#/account", "Account"), h("h1", {}, "Team"), h("p", { class: "loading" }, "Loading…"));
  const [siteRow, members, pending, log] = await Promise.all([
    db.get(`sites?select=team_on&id=eq.${s.id}`).then((r) => r[0]).catch(() => null),
    db.rpc("team_members", { p_site: s.id }),
    db.rpc("team_pending", { p_site: s.id }).catch(() => []),
    db.get(`activity_log?select=summary,user_email,created_at&site_id=eq.${s.id}&order=created_at.desc&limit=25`).catch(() => []),
  ]);
  const manage = isStaff() || siteRow?.team_on !== false;
  const roleSelect = (id, value, onchange) => h("select", { id, onchange }, ROLES.map(([v, t]) => h("option", { value: v, selected: v === value }, t)));
  const email = h("input", { id: "t-email", type: "email", autocomplete: "off", required: true, placeholder: "name@example.com" });
  const roleHelp = h("span", { class: "help", id: "t-role-help" });
  const role = roleSelect("t-role", "leads", () => (roleHelp.textContent = ROLES.find(([k]) => k === role.value)[2]));
  role.setAttribute("aria-describedby", "t-role-help");
  roleHelp.textContent = ROLES.find(([k]) => k === "leads")[2];
  const add = h("button", { class: "btn", type: "submit" }, "Send invite");
  const lastSeen = (m) => (m.last_sign_in_at ? `Signed in ${fmtWhen(m.last_sign_in_at).replace(/^(Today|Yesterday)/, (w) => w.toLowerCase())}` : "Hasn't signed in yet");
  const memberRow = (m) => {
    const sel = roleSelect(`t-role-${m.user_id}`, m.role, async () => {
      if (m.is_me && m.role === "owner" && sel.value !== "owner"
        && !(await confirmBox("Change your own access?", "You won't be able to manage the team anymore. Another owner can change it back.", "Change it", true))) { sel.value = m.role; return; }
      try { await db.rpc("team_set_role", { p_site: s.id, p_user: m.user_id, p_role: sel.value }); toast(`${m.email} is now ${roleName(sel.value)}.`); if (m.is_me) { await loadSites(); } team(); }
      catch (x) { toast(x.message, true); sel.value = m.role; }
    });
    sel.setAttribute("aria-label", `What ${m.email} can do`);
    return h("li", {}, h("div", { class: "item member" },
      h("span", { class: "grow" }, h("span", { class: "title" }, m.email, m.is_me ? h("span", { class: "muted" }, " (you)") : null), h("span", { class: "sub" }, lastSeen(m))),
      manage ? h("span", { class: "member-tools" }, sel,
        h("button", { class: "linkbtn small danger-link", type: "button", onclick: async () => {
          if (!(await confirmBox(`Remove ${m.email}?`, `They won't be able to sign in to ${s.name} anymore. Notes they wrote stay.`, "Remove", true))) return;
          try { await db.rpc("team_remove", { p_site: s.id, p_user: m.user_id }); toast("Removed."); if (m.is_me) { await loadSites(); location.hash = "#/"; } else team(); }
          catch (x) { toast(x.message, true); }
        } }, "Remove")) : h("span", { class: "pill" }, roleName(m.role))));
  };
  page(back("#/account", "Account"), h("h1", {}, "Team"),
    h("p", { class: "lede" }, `Everyone who can sign in to ${s.name}'s portal. Each person gets their own login and their own lead alerts.`),
    manage ? h("form", {
      class: "card", novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        const v = email.value.trim().toLowerCase();
        if (!EMAIL_RE.test(v)) return toast("Check the email address.", true);
        add.disabled = true;
        try {
          const r = await db.rpc("team_invite", { p_site: s.id, p_email: v, p_role: role.value });
          if (r === "already") toast(`${v} is already on the team. Change what they can do below.`);
          else { await sendCode(v); toast(`Invite sent to ${v}. They'll get an email with a sign-in code.`); }
          team();
        } catch (x) { toast(x.message, true); add.disabled = false; }
      },
    },
    h("h3", {}, "Add someone"),
    fieldBox("t-email", "Their email", email),
    h("div", { class: "field" }, h("label", { class: "label", for: "t-role" }, "What they can do"), roleHelp, role),
    add) : banner(`Ask Better Tym to add or remove people for ${s.name}.`),
    h("h2", {}, `People (${members.length})`),
    h("ul", { class: "list card" }, members.map(memberRow)),
    pending.length ? [h("h2", {}, "Invites waiting"), h("ul", { class: "list card" }, pending.map((i) => h("li", {}, h("div", { class: "item" },
      h("span", { class: "grow" }, h("span", { class: "title" }, i.email), h("span", { class: "sub" }, `${roleName(i.role)} · invited ${fmtWhen(i.created_at)}`)),
      manage ? h("span", { class: "row" },
        h("button", { class: "btn ghost small", type: "button", onclick: async () => { try { await sendCode(i.email); toast("Sent again."); team(); } catch (x) { toast(x.message, true); } } }, "Resend"),
        h("button", { class: "linkbtn small danger-link", type: "button", onclick: async () => { try { await db.rpc("team_cancel", { p_site: s.id, p_invite: i.id }); toast("Invite cancelled."); team(); } catch (x) { toast(x.message, true); } } }, "Cancel")) : null))))] : null,
    h("details", { class: "card" }, h("summary", {}, "What each kind of access can do"),
      h("dl", { class: "kv", style: "margin-top:12px" }, ROLES.map(([, t, d]) => [h("dt", {}, t), h("dd", {}, d)]))),
    log.length ? [h("h2", {}, "Recent changes"), h("ul", { class: "list card" }, log.map((a) => h("li", {}, h("div", { class: "item" },
      h("span", { class: "grow" }, h("span", { class: "sub" }, a.summary), h("span", { class: "when" }, `${a.user_email || "Better Tym"} · ${fmtWhen(a.created_at)}`))))))] : null);
}

// ---------- import ----------
async function importPage() {
  if (!state.site) return noSite();
  if (!isOwner()) { location.hash = "#/customers"; return; }
  const s = state.site;
  page(back("#/customers", "Customers"), h("h1", {}, "Import customers"), h("p", { class: "loading" }, "Loading…"));
  const [data, past] = await Promise.all([
    import("./data.js"),
    db.get(`imports?select=id,file_name,added,updated,skipped,created_at,undone_at,user_email&site_id=eq.${s.id}&order=created_at.desc&limit=10`).catch(() => []),
  ]);
  const fileInput = h("input", { type: "file", id: "imp-file", class: "sr-only", accept: ".csv,.tsv,.txt,.xlsx,.vcf,.vcard,text/csv,text/plain,text/vcard,text/x-vcard,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const drop = h("label", { class: "drop", for: "imp-file" }, h("b", {}, "Choose a file"), h("span", { class: "muted small" }, "or drag it here. Excel, CSV or contact cards (.vcf)."));
  const paste = h("textarea", { id: "imp-paste", rows: 3, placeholder: "Or copy the rows in a spreadsheet (column names too) and paste them here" });
  const pasteBtn = h("button", { class: "btn ghost small", type: "button" }, "Use pasted rows");
  const err = h("div");
  const open = async (read) => {
    err.replaceChildren();
    try {
      const f = await read();
      if (!f.sheets.length || !f.sheets.some((x) => x.rows.some((r) => r.some((c) => String(c).trim())))) throw new data.FileProblem("There's nothing in that file to import.");
      matchStep(data, f);
    } catch (x) {
      err.replaceChildren(banner(x instanceof data.FileProblem ? x.message : "We couldn't read that file. Save it as .xlsx or .csv and try again.", "bad"));
      fileInput.value = "";
    }
  };
  fileInput.addEventListener("change", () => fileInput.files[0] && open(() => data.readFile(fileInput.files[0])));
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); const f = e.dataTransfer?.files?.[0]; if (f) open(() => data.readFile(f)); });
  pasteBtn.onclick = () => (paste.value.trim() ? open(async () => data.readText(paste.value)) : toast("Paste some rows first.", true));
  const pastRow = (i) => h("li", {}, h("div", { class: "item" },
    h("span", { class: "grow" }, h("span", { class: "title" }, i.file_name || "A list"),
      h("span", { class: "sub" }, `${plural(i.added, "added", "added")}, ${plural(i.updated, "updated", "updated")}${i.skipped ? `, ${i.skipped} skipped` : ""} · ${fmtWhen(i.created_at)}${i.user_email ? ` · ${i.user_email}` : ""}`)),
    i.undone_at ? h("span", { class: "pill" }, "Undone") : h("button", { class: "btn ghost small", type: "button", onclick: () => undoImport(i.id, importPage) }, "Undo")));
  page(back("#/customers", "Customers"), h("h1", {}, "Import customers"),
    h("p", { class: "lede" }, "Bring in a list from a spreadsheet, another system or your phone. You'll see how it matches up before anything is saved, and you can undo it afterwards."),
    err,
    h("div", { class: "card" }, fileInput, drop,
      h("div", { class: "field", style: "margin:14px 0 0" }, h("label", { class: "sr-only", for: "imp-paste" }, "Paste rows"), paste),
      h("p", { class: "row", style: "margin:8px 0 0" }, pasteBtn)),
    h("details", { class: "card" }, h("summary", {}, "Where do I get the file?"), h("ul", { class: "small tips" },
      h("li", {}, h("b", {}, "Excel or Numbers: "), "use the file as it is, or save it as CSV. Any column names work."),
      h("li", {}, h("b", {}, "Google Sheets: "), "File → Download → Microsoft Excel."),
      h("li", {}, h("b", {}, "Google Contacts: "), "Export → Google CSV."),
      h("li", {}, h("b", {}, "iPhone contacts: "), "on iCloud.com, open Contacts, select people, then Export vCard."),
      h("li", {}, h("b", {}, "Another system (HubSpot, Square, Mailchimp, Wix…): "), "use its export to CSV or Excel.")),
    ),
    past.length ? [h("h2", {}, "Earlier imports"), h("ul", { class: "list card" }, past.map(pastRow))] : null);
}

function matchStep(data, f) {
  const s = state.site;
  let sheet = f.sheets[0];
  let analysis = data.analyze(sheet.rows);
  let mapping = {};
  let mode = "fill";
  let existing = null;
  let built = null;
  const cards = h("div");
  const summary = h("div", { class: "card", role: "status" });
  const previewBox = h("div");
  const problemsBox = h("div");
  const go = h("button", { class: "btn", type: "button" }, "Import");
  const headerBox = h("input", { type: "checkbox", id: "imp-header", checked: analysis.hasHeader });
  headerBox.addEventListener("change", () => { analysis = data.analyze(sheet.rows, headerBox.checked); mapping = {}; drawCards(); update(); });
  const sheetPick = f.sheets.length > 1 ? h("select", { id: "imp-sheet", onchange: () => {
    sheet = f.sheets[+sheetPick.value]; analysis = data.analyze(sheet.rows); headerBox.checked = analysis.hasHeader; mapping = {}; drawCards(); update();
  } }, f.sheets.map((x, i) => h("option", { value: i }, `${x.name} (${plural(x.rows.length, "row")})`))) : null;
  const modeSel = h("select", { id: "imp-mode", onchange: () => { mode = modeSel.value; update(); } },
    h("option", { value: "fill" }, "Fill in what's missing (recommended)"), h("option", { value: "skip" }, "Leave them as they are"));

  function drawCards() {
    const card = (col) => {
      const field = mapping[col.index] ?? col.field;
      const sel = h("select", { id: `map-${col.index}`, onchange: () => { mapping[col.index] = sel.value; box.classList.remove("unsure"); flag.hidden = true; update(); } },
        data.FIELDS.map(([k, label]) => h("option", { value: k, selected: k === field }, label)));
      // Only a column given a real field on a weaker match asks to be checked; ones kept in notes are fine as they are.
      const unsure = !col.sure && !["skip", "extra"].includes(field) && mapping[col.index] == null;
      const flag = h("span", { class: "pill warn", hidden: !unsure }, "Check this");
      const box = h("div", { class: `map-card${unsure ? " unsure" : ""}` },
        h("div", { class: "spread" }, h("label", { class: "map-title", for: `map-${col.index}` }, col.title), flag),
        h("div", { class: "map-samples" }, col.samples.length ? col.samples.map((v) => h("span", {}, v.length > 40 ? `${v.slice(0, 39)}…` : v)) : h("span", { class: "muted" }, "(empty)")),
        sel);
      return box;
    };
    const used = analysis.columns.filter((c) => (mapping[c.index] ?? c.field) !== "skip");
    const left = analysis.columns.filter((c) => (mapping[c.index] ?? c.field) === "skip" && !c.empty);
    const empty = analysis.columns.filter((c) => (mapping[c.index] ?? c.field) === "skip" && c.empty).length;
    fill(cards, h("div", { class: "map-list" }, used.map(card)),
      left.length || empty ? h("details", { class: "card" },
        h("summary", {}, `Not imported (${left.length + empty})`),
        h("p", { class: "muted small" }, left.length ? "Bookkeeping columns from the other system. Change any you want to keep." : "", empty ? ` ${plural(empty, "empty column")} too.` : ""),
        left.length ? h("div", { class: "map-list" }, left.map(card)) : null) : null);
  }
  function personCard(p) {
    return h("li", {}, h("div", { class: "item" }, h("span", { class: "grow" },
      h("span", { class: "title" }, p.name || p.email || p.phone),
      h("span", { class: "sub" }, [p.email, p.phone].filter((x) => x && x !== (p.name || p.email || p.phone)).join(" · ") || "No email or phone"),
      h("span", { class: "tags" }, p.status ? statusPill(p.status) : null, followPill(p.follow_up_on || null), p.tags.slice(0, 4).map((t) => h("span", { class: "tag" }, t)),
        p.notes.length ? h("span", { class: "muted small" }, plural(p.notes.length, "note")) : null))));
  }
  function update() {
    built = data.buildPeople(analysis, mapping, todayISO());
    const cols = analysis.columns.map((c) => mapping[c.index] ?? c.field);
    const hasKey = cols.some((f) => ["name", "first", "last", "email", "phone"].includes(f));
    let already = 0;
    if (existing) for (const p of built.people) if ((p.email && existing.has(`e:${p.email}`)) || (data.phoneKey(p.phone) && existing.has(`p:${data.phoneKey(p.phone)}`))) already++;
    const n = built.people.length;
    fill(summary,
      h("p", { style: "margin:0 0 6px" }, h("b", {}, plural(n, "person", "people")), ` from ${plural(built.rows, "row")}`,
        built.combined ? ` (${plural(built.combined, "repeated row")} combined)` : "", "."),
      existing ? h("p", { class: "muted", style: "margin:0" }, n ? `${plural(n - already, "new person", "new people")}, ${plural(already, "already here", "already here")}.` : "") : h("p", { class: "muted", style: "margin:0" }, "Checking who's already here…"),
      !hasKey ? banner("Choose which column has their name, email or phone.", "bad") : null);
    modeBox.hidden = !existing || !already;
    go.disabled = !n || !hasKey;
    go.textContent = n ? `Import ${plural(n, "person", "people")}` : "Import";
    fill(previewBox, n ? [h("h2", {}, "How they'll look"), h("ul", { class: "list card" }, built.people.slice(0, 5).map(personCard)),
      n > 5 ? h("p", { class: "muted small" }, `And ${plural(n - 5, "more")}.`) : null] : null);
    const probs = built.problems;
    fill(problemsBox, probs.length ? h("details", { class: "card" }, h("summary", {}, `${plural(probs.length, "thing")} to know about`),
      h("ul", { class: "small tips" }, probs.slice(0, 50).map((x) => h("li", {}, h("b", {}, `Row ${x.row}: `), x.text)),
        probs.length > 50 ? h("li", {}, `And ${probs.length - 50} more like these.`) : null)) : null);
  }
  const modeBox = h("div", { class: "field", hidden: true }, h("label", { class: "label", for: "imp-mode" }, "People who are already here"),
    h("span", { class: "help" }, "Matched by email or phone. Filling in adds blank details, tags and notes, and never overwrites what's there."), modeSel);
  go.onclick = () => runImport(f.name, built.people.map(data.toRow), mode);
  page(h("button", { class: "back linkbtn", type: "button", onclick: () => importPage() }, "← Choose a different file"),
    h("h1", {}, "Check the columns"),
    h("p", { class: "lede" }, `From ${f.name}. Each column goes where it says. Change any that are wrong; anything not matched is kept in their notes.`),
    sheetPick ? h("div", { class: "field" }, h("label", { class: "label", for: "imp-sheet" }, "Sheet"), sheetPick) : null,
    h("label", { class: "check", for: "imp-header" }, headerBox, "The first row has column names"),
    cards, summary, modeBox, previewBox, problemsBox,
    h("div", { class: "actionbar" }, go));
  drawCards();
  update();
  fetchAll(`contacts?select=email,phone&site_id=eq.${s.id}&order=id`).then((rows) => {
    existing = new Set();
    for (const r of rows) { if (r.email) existing.add(`e:${r.email.toLowerCase()}`); const k = data.phoneKey(r.phone); if (k) existing.add(`p:${k}`); }
    update();
  }).catch(() => { existing = new Set(); update(); });
}

async function runImport(fileName, rows, mode) {
  const s = state.site;
  const bar = h("progress", { max: rows.length, value: 0, class: "progress" });
  const status = h("p", { role: "status" }, `Saving 0 of ${rows.length.toLocaleString()}…`);
  page(h("h1", {}, "Importing"), h("div", { class: "card" }, status, bar), h("p", { class: "muted small" }, "Keep this page open until it's done."));
  const stay = (e) => { e.preventDefault(); e.returnValue = ""; };
  addEventListener("beforeunload", stay);
  let id = null;
  const t = { added: 0, updated: 0, skipped: 0 };
  try {
    for (let i = 0; i < rows.length; i += 500) {
      const [r] = await db.rpc("crm_import", { p_site: s.id, p_import: id, p_rows: rows.slice(i, i + 500), p_mode: mode, p_file: fileName.slice(0, 200) });
      id = r.import_id;
      t.added += r.added; t.updated += r.updated; t.skipped += r.skipped;
      bar.value = Math.min(i + 500, rows.length);
      status.textContent = `Saving ${Math.min(i + 500, rows.length).toLocaleString()} of ${rows.length.toLocaleString()}…`;
    }
    await db.rpc("crm_import_done", { p_import: id }).catch(() => {});
    page(h("h1", {}, "Done"),
      banner(`${plural(t.added, "new person", "new people")} added${t.updated ? `, ${plural(t.updated, "person", "people")} already here ${mode === "fill" ? "updated" : "matched"}` : ""}${t.skipped ? `, ${t.skipped} left as they were` : ""}.`, "good"),
      h("div", { class: "row" },
        h("a", { class: "btn", href: "#/customers" }, "See customers"),
        h("button", { class: "btn ghost", type: "button", onclick: () => undoImport(id, () => { location.hash = "#/customers"; }) }, "Undo this import")),
      h("p", { class: "muted small" }, "You can also undo it later from Customers → Import."));
  } catch (x) {
    page(h("h1", {}, "The import stopped"),
      banner(`${x.message} ${id ? `${plural(t.added + t.updated, "person was", "people were")} saved before it stopped. You can undo them from Customers → Import.` : "Nothing was saved."}`, "bad"),
      h("button", { class: "btn", type: "button", onclick: () => importPage() }, "Back to import"));
  } finally {
    removeEventListener("beforeunload", stay);
    refreshLeadCount();
  }
}

async function undoImport(id, after) {
  if (!(await confirmBox("Undo this import?", "This removes the people it added (unless they've sent a website message or you've added notes since), puts people who were already here back how they were, and removes the notes it added. Changes you made to those people since the import are undone too.", "Undo import", true))) return;
  try {
    const [r] = await db.rpc("crm_import_undo", { p_import: id });
    toast(`Undone: ${r.removed} removed, ${r.restored} put back${r.kept ? `, ${r.kept} kept because they've been used since` : ""}.`);
    after();
  } catch (x) { toast(x.message, true); }
}

// ---------- the "turn these off" link in a reminder email ----------
function stopPage() {
  const token = new URLSearchParams(location.hash.split("?")[1] || "").get("t") || "";
  if (!session) chrome(false);
  const btn = h("button", { class: "btn big", type: "button" }, "Turn off these emails");
  const out = h("div", { role: "status" });
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = "Turning off…";
    try {
      const r = await fetch(`${CFG.url}/functions/v1/mail`, { method: "POST", headers: { "Content-Type": "application/json", apikey: CFG.key }, body: JSON.stringify({ action: "off", token }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "That didn't work. Try again in a minute.");
      const what = j.kind === "weekly" ? "the weekly summary" : j.kind === "all" ? "reminder emails" : "follow-up reminders";
      fill(out, banner(`Done. You won't get ${what}${j.site ? ` for ${j.site}` : ""} anymore. You can turn them back on in the portal under Account.`, "good"));
      btn.hidden = true;
    } catch (x) {
      fill(out, banner(x.message, "bad"));
      btn.disabled = false; btn.textContent = "Turn off these emails";
    }
  };
  page(h("div", { class: "signin" },
    h("span", { class: "logo", "aria-hidden": "true" }, "BT"),
    h("h1", {}, "Turn off reminders?"),
    h("p", { class: "lede" }, "Stops this kind of reminder email. Nothing else changes."),
    token ? [out, btn] : banner("That link is missing a part. You can turn reminders off in the portal under Account.", "bad"),
    h("p", { style: "margin-top:18px" }, h("a", { href: "#/" }, session ? "Back to the portal" : "Open the portal"))));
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
  [/^#\/account(?:\?facebook=([\w-]+))?$/, account],
  [/^#\/stats(?:\?d=(\d+))?$/, statsPage],
  [/^#\/admin$/, admin],
  [/^#\/admin\/requests$/, adminRequests],
  [/^#\/admin\/activity$/, adminActivity],
  [/^#\/admin\/invite$/, adminInvite],
  [/^#\/admin\/site\/([\w-]+)$/, adminSite],
  [/^#\/team$/, team],
  [/^#\/import$/, importPage],
  [/^#\/stop(?:\?.*)?$/, stopPage],
];
function setTab(hash) {
  const tab = hash.startsWith("#/edit") || hash.startsWith("#/preview") || hash.startsWith("#/history") ? "edit"
    : hash.startsWith("#/lead") ? "leads" : hash.startsWith("#/customer") || hash.startsWith("#/import") ? "customers"
    : hash.startsWith("#/account") || hash.startsWith("#/team") ? "account" : hash.startsWith("#/admin") ? "admin" : hash.startsWith("#/stop") ? "" : "home";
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
  // This device belongs to someone with a portal login: leave it out of bettertym.com's stats.
  try { localStorage.setItem("bt.ignore", "1"); } catch { /* storage blocked */ }
  await loadSites();
  if (!location.hash.startsWith("#/")) history.replaceState(null, "", location.pathname + "#/");
  route();
}

// Coming back to the portal shows what's new. Phones freeze a tab while it's in the
// background, so an open portal checks again whenever it's shown, right away when a lead
// alert arrives while it's on screen, and every few minutes while it's left open.
// Only screens that show information are checked again, never one with typing on it.
const LIVE = /^#\/(?:leads(?:\?f=\w+)?|lead\/[\w-]+|customers(?:\?.*)?|customer\/(?!new$)[\w-]+|account|stats(?:\?d=\d+)?|admin(?:\/(?:requests|activity))?)?$/;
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
  window.addEventListener("hashchange", () => {
    if (session) route();
    else if (location.hash.startsWith("#/stop")) stopPage();
    else if (!document.querySelector(".signin form, #code")) showSignIn(); // left the turn-off page while signed out
  });
  const hp = new URLSearchParams(location.hash.slice(1));
  if (hp.get("token_hash")) {
    history.replaceState(null, "", location.pathname + "#/");
    // Already signed in here: leave the code unused, so it still works in the phone app.
    if (!session) return confirmLink(hp.get("token_hash"), hp.get("type") || "magiclink");
  }
  if (location.hash.startsWith("#/stop")) return stopPage(); // a reminder's "turn these off" link works signed out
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
