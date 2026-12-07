// Better Tym mail: emails the portal sends on a client's behalf.
//   thanks       the form service only: thank whoever just filled in a client's form
//   thanks-test  Better Tym staff: send a client's thank-you email to yourself
//   reminders    runs every 5 minutes: follow-up reminders and weekly summaries at the hour and
//                day each person picked (client's time zone), only for people who turned them on;
//                and alerts for follow-ups given a time, to whoever set it (phone, else email)
//   sample       a signed-in person: email yourself your reminders now, to see them
//   off          the "turn these off" link in a reminder (signed, no sign-in needed)
//   request      a new "Ask Better Tym" request (the database asks right after it's saved):
//                emails Better Tym staff once per request; the reminders run catches any missed
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const PORTAL_URL = Deno.env.get("PORTAL_URL") ?? "https://bettertym.com/portal/";
const REMINDER_FROM = Deno.env.get("LOGIN_FROM_ADDRESS") ?? "Better Tym Portal <portal@notify.bettertym.com>";
const ORIGINS = ["https://bettertym.com", "https://www.bettertym.com", "https://app.bettertym.com"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const THANKS_DAILY_CAP = 100;

const DEFAULT_SUBJECT = "Thanks for reaching out to {business}";
const DEFAULT_BODY = `Hi {first_name},

Thanks for getting in touch with {business}. We got your message and we'll get back to you soon.

If anything else comes to mind, just reply to this email.

{business}`;

function headers(origin: string) {
  const h: Record<string, string> = { "Content-Type": "application/json", Vary: "Origin" };
  if (ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "content-type, authorization, apikey, x-client-info";
  }
  return h;
}
const reply = (body: unknown, status: number, origin = "") => new Response(JSON.stringify(body), { status, headers: headers(origin) });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

async function sha256hex(s: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}
let hmacKey: Promise<CryptoKey> | null = null;
function key() {
  hmacKey ??= crypto.subtle.importKey("raw", new TextEncoder().encode(`${SERVICE_KEY}:reminders-off`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  return hmacKey;
}
async function offToken(user: string, site: string, kind: string) {
  const msg = new TextEncoder().encode(`${user}.${site}.${kind}`);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(), msg));
  return `${b64u(msg)}.${b64u(sig.slice(0, 18))}`;
}
async function readOffToken(token: string) {
  const [m, s] = String(token || "").split(".");
  if (!m || !s) return null;
  try {
    const msg = unb64u(m);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(), msg)).slice(0, 18);
    const given = unb64u(s);
    if (given.length !== sig.length || !given.every((x, i) => x === sig[i])) return null;
    const [user, site, kind] = new TextDecoder().decode(msg).split(".");
    return user && site && ["follow_ups", "weekly", "all"].includes(kind) ? { user, site, kind } : null;
  } catch {
    return null;
  }
}

async function send(payload: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  if (!RESEND_API_KEY) return { ok: false, error: "Email isn't set up (RESEND_API_KEY)." };
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (r.ok) return { ok: true };
    const text = await r.text();
    console.error("email failed", r.status, text);
    let message = text;
    try { message = JSON.parse(text).message || text; } catch { /* plain text */ }
    return { ok: false, error: message };
  } catch (e) {
    console.error("email failed", e);
    return { ok: false, error: "Couldn't reach the email service." };
  }
}

async function userFrom(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || token === SERVICE_KEY) return null;
  const { data } = await db.auth.getUser(token);
  return data.user ?? null;
}
const isService = (req: Request) => (req.headers.get("authorization") ?? "") === `Bearer ${SERVICE_KEY}`;

// ---------- thank-you emails ----------
type Site = {
  id: string; name: string; domain: string | null; live_url: string | null; notify_email: string | null;
  thanks_on: boolean; thanks_from_name: string | null; thanks_from_email: string | null; thanks_reply_to: string | null;
  thanks_subject: string | null; thanks_body: string | null; timezone: string;
};
const SITE_COLS = "id, name, domain, live_url, notify_email, thanks_on, thanks_from_name, thanks_from_email, thanks_reply_to, thanks_subject, thanks_body, timezone";

// Only a plain first name goes into the email, so a form can't be used to send someone a link or a pitch.
function firstName(name: unknown) {
  const first = String(name ?? "").trim().split(/\s+/)[0] ?? "";
  if (!/^\p{L}[\p{L}'’.-]{0,29}$/u.test(first)) return "";
  return first === first.toLowerCase() ? first.charAt(0).toUpperCase() + first.slice(1) : first;
}
const fillIn = (t: string, vars: Record<string, string>) => t.replace(/\{(first_name|business)\}/g, (_, k) => vars[k]);
function paragraphs(text: string) {
  return text.trim().split(/\n\s*\n/).map((p) => `<p style="margin:0 0 16px">${esc(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");
}
function siteHost(s: Site) {
  try { return new URL(s.live_url || `https://${s.domain}`).host.replace(/^www\./, ""); } catch { return s.domain || s.name; }
}
function thanksEmail(s: Site, to: string, name: unknown) {
  const vars = { first_name: firstName(name) || "there", business: s.name };
  const subject = fillIn(s.thanks_subject?.trim() || DEFAULT_SUBJECT, vars).slice(0, 150);
  const body = fillIn(s.thanks_body?.trim() || DEFAULT_BODY, vars);
  const footer = `You got this because you sent a message through ${siteHost(s)}.`;
  return {
    from: `${(s.thanks_from_name || s.name).replace(/[<>"\r\n]/g, "")} <${s.thanks_from_email}>`,
    to: [to],
    reply_to: s.thanks_reply_to || s.notify_email || s.thanks_from_email,
    subject,
    text: `${body}\n\n--\n${footer}`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.55;color:#11151F;max-width:560px">${paragraphs(body)}<p style="margin:28px 0 0;font-size:12px;color:#888">${esc(footer)}</p></div>`,
    // An automatic reply: other auto-replies and out-of-office messages shouldn't answer it.
    headers: { "Auto-Submitted": "auto-replied", "X-Auto-Response-Suppress": "All" },
  };
}

// ---------- reminders ----------
function localNow(tz: string) {
  let f: Intl.DateTimeFormat;
  try { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" }); }
  catch { f = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" }); }
  const p = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}
const fmtDay = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function shell(title: string, inner: string, offLink: string, why: string) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#11151F;max-width:560px">
<p style="font-size:20px;font-weight:700;margin:0 0 14px">${esc(title)}</p>${inner}
<p style="margin:28px 0 0;font-size:12px;color:#888">${esc(why)} <a href="${esc(offLink)}" style="color:#888">Turn these off</a>.</p></div>`;
}
const button = (href: string, label: string) =>
  `<p style="margin:20px 0"><a href="${esc(href)}" style="display:inline-block;background:#11151F;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">${esc(label)}</a></p>`;

type Target = { user_id: string; email: string; site_id: string; site_name: string; timezone: string; follow_ups: boolean; weekly: boolean; send_hour?: number; weekly_day?: number };

async function followUpEmail(t: Target, today: string, sample = false) {
  const { data: due, count } = await db.from("contacts").select("id, name, email, phone, follow_up_on", { count: "exact" })
    .eq("site_id", t.site_id).lte("follow_up_on", today).order("follow_up_on").limit(25);
  const n = count ?? 0;
  if (!n && !sample) return null;
  const token = await offToken(t.user_id, t.site_id, "follow_ups");
  const rows = (due ?? []).map((c) => {
    const who = c.name || c.email || c.phone || "No name";
    const when = c.follow_up_on < today ? `overdue since ${fmtDay(c.follow_up_on)}` : "today";
    return { who, when, href: `${PORTAL_URL}#/customer/${c.id}` };
  });
  const title = n ? `${plural(n, "follow-up")} due for ${t.site_name}` : `No follow-ups due for ${t.site_name}`;
  const list = rows.map((r) => `<li style="margin:0 0 8px"><a href="${esc(r.href)}" style="color:#11151F;font-weight:700">${esc(r.who)}</a> <span style="color:#666">· ${esc(r.when)}</span></li>`).join("");
  const more = n > rows.length ? `<p style="color:#666">And ${n - rows.length} more.</p>` : "";
  const inner = (n ? `<ul style="padding-left:20px;margin:0">${list}</ul>${more}` : `<p>You're all caught up. On a normal day this email only comes when someone's due.</p>`)
    + button(`${PORTAL_URL}#/customers?f=due`, "Open follow-ups");
  const text = `${title}\n\n${rows.map((r) => `- ${r.who} (${r.when})`).join("\n")}${n > rows.length ? `\nAnd ${n - rows.length} more.` : ""}\n\nOpen follow-ups: ${PORTAL_URL}#/customers?f=due\n\nYou turned on follow-up reminders in the Better Tym Portal. Turn them off: ${PORTAL_URL}#/stop?t=${token}`;
  return {
    token,
    payload: {
      from: REMINDER_FROM, to: [t.email], subject: `${sample ? "[Sample] " : ""}${title}`, text,
      html: shell(title, inner, `${PORTAL_URL}#/stop?t=${token}`, "You turned on follow-up reminders in the Better Tym Portal."),
    },
  };
}

async function weeklyEmail(t: Target, today: string, sample = false) {
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const head = { count: "exact" as const, head: true };
  const [leads, open, people, due, pubs] = await Promise.all([
    db.from("leads").select("id", head).eq("site_id", t.site_id).eq("is_spam", false).gte("created_at", since),
    db.from("leads").select("id", head).eq("site_id", t.site_id).eq("is_spam", false).eq("handled", false),
    db.from("contacts").select("id", head).eq("site_id", t.site_id).gte("created_at", since),
    db.from("contacts").select("id", head).eq("site_id", t.site_id).lte("follow_up_on", today),
    db.from("publishes").select("id", head).eq("site_id", t.site_id).gte("created_at", since),
  ]);
  const n = { leads: leads.count ?? 0, open: open.count ?? 0, people: people.count ?? 0, due: due.count ?? 0, pubs: pubs.count ?? 0 };
  const token = await offToken(t.user_id, t.site_id, "weekly");
  const title = n.leads ? `Your week at ${t.site_name}: ${plural(n.leads, "new lead")}` : `Your week at ${t.site_name}: a quiet one`;
  const lines = [
    [plural(n.leads, "new lead"), "came in from the website"],
    [plural(n.open, "lead"), "still marked new"],
    [plural(n.people, "new customer profile"), "added"],
    [plural(n.due, "follow-up"), "due now"],
    [plural(n.pubs, "website update"), "published"],
  ];
  const inner = `<table cellpadding="6" cellspacing="0" border="0" style="font-size:16px">${lines.map(([a, b]) => `<tr><td style="font-weight:700;white-space:nowrap">${esc(a)}</td><td style="color:#555">${esc(b)}</td></tr>`).join("")}</table>`
    + button(PORTAL_URL, "Open the portal");
  const text = `${title}\n\n${lines.map(([a, b]) => `${a} ${b}`).join("\n")}\n\nOpen the portal: ${PORTAL_URL}\n\nYou turned on the weekly summary in the Better Tym Portal. Turn it off: ${PORTAL_URL}#/stop?t=${token}`;
  return {
    token,
    payload: {
      from: REMINDER_FROM, to: [t.email], subject: `${sample ? "[Sample] " : ""}${title}`, text,
      html: shell(title, inner, `${PORTAL_URL}#/stop?t=${token}`, "You turned on the weekly summary in the Better Tym Portal."),
    },
  };
}

function withUnsubscribe(mail: { token: string; payload: Record<string, unknown> }) {
  return {
    ...mail.payload,
    headers: {
      "List-Unsubscribe": `<${SUPABASE_URL}/functions/v1/mail?off=${mail.token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

async function runReminders() {
  const { data: targets, error } = await db.rpc("mail_reminder_targets");
  if (error) throw error;
  let sent = 0, checked = 0;
  for (const t of (targets ?? []) as Target[]) {
    const now = localNow(t.timezone);
    if (now.hour !== (t.send_hour ?? 8)) continue;
    checked++;
    // Claim first, so a second run in the same hour does no work at all.
    if (t.follow_ups) {
      const { data: claimed } = await db.rpc("mail_reminder_claim", { p_user: t.user_id, p_site: t.site_id, p_kind: "follow_ups", p_day: now.date });
      const mail = claimed ? await followUpEmail(t, now.date) : null;
      if (mail && (await send(withUnsubscribe(mail))).ok) sent++;
    }
    if (t.weekly && now.weekday === (t.weekly_day ?? 1)) {
      const { data: claimed } = await db.rpc("mail_reminder_claim", { p_user: t.user_id, p_site: t.site_id, p_kind: "weekly", p_day: now.date });
      if (claimed && (await send(withUnsubscribe(await weeklyEmail(t, now.date)))).ok) sent++;
    }
  }
  return { checked, sent, followups: await timedFollowUps(), requests: await waitingRequests() };
}

// ---------- new requests from the portal, to Better Tym ----------
type Req = { id: string; body: string; created_at: string; site_name: string; site_slug: string; asked_by: string | null; facebook_page: string | null; staff_emails: string[] };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requestEmail(r: Req) {
  const who = r.asked_by || "Someone";
  const oneLine = r.body.replace(/\s+/g, " ").trim();
  const subject = `Request from ${r.site_name}: ${oneLine.length > 60 ? oneLine.slice(0, 57) + "…" : oneLine}`;
  const href = `${PORTAL_URL}#/admin/requests`;
  const feed = r.facebook_page && /facebook/i.test(r.body)
    ? `${SUPABASE_URL}/functions/v1/facebook?site=${encodeURIComponent(r.site_slug)}&limit=3` : null;
  const to = r.staff_emails.length ? r.staff_emails : ["dude@bettertym.com"];
  const replyTo = r.asked_by && EMAIL_RE.test(r.asked_by) ? r.asked_by : undefined;
  const text = `${who} asked Better Tym for this on ${r.site_name}:\n\n${r.body}\n\n` +
    (feed ? `Their connected Facebook Page: ${r.facebook_page}\nFeed address for their site: ${feed}\n\n` : "") +
    `See it in the portal: ${href}` + (replyTo ? `\n\nReply to this email to answer ${replyTo}.` : "");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#11151F;max-width:560px">` +
    `<p style="font-size:20px;font-weight:700;margin:0 0 10px">New request from ${esc(r.site_name)}</p>` +
    `<p style="margin:0 0 10px">${esc(who)} asked:</p>` +
    `<blockquote style="margin:0 0 14px;padding:10px 14px;border-left:4px solid #1F44D1;background:#F3F5FB;white-space:pre-wrap">${esc(r.body)}</blockquote>` +
    (feed ? `<p style="margin:0 0 6px">Their connected Facebook Page: <b>${esc(r.facebook_page!)}</b></p><p style="margin:0 0 6px">Feed address for their site:</p><p style="margin:0;font-family:Consolas,Menlo,monospace;font-size:13px;word-break:break-all">${esc(feed)}</p>` : "") +
    button(href, "Open requests in the portal") +
    (replyTo ? `<p style="margin:24px 0 0;font-size:12px;color:#888">Reply to this email to answer ${esc(replyTo)}.</p>` : "") + `</div>`;
  return { from: REMINDER_FROM, to, subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}) };
}

// Claim, then send; a send that fails is released so the next run tries again.
async function emailRequest(id: string): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  const { data, error } = await db.rpc("request_email_claim", { p_id: id });
  if (error) { console.error("request email claim", error.message); return false; }
  const r = (data as Req[] | null)?.[0];
  if (!r) return false;
  const sent = await send(requestEmail(r));
  if (!sent.ok) await db.rpc("request_email_release", { p_id: id });
  return sent.ok;
}
async function waitingRequests() {
  const { data, error } = await db.rpc("request_email_waiting");
  if (error) { console.error("waiting requests", error.message); return 0; }
  let sent = 0;
  for (const id of (data ?? []) as string[]) if (await emailRequest(String(id))) sent++;
  return sent;
}

// Follow-ups given a time: an alert on the phone of whoever set it, or an email if they have no alerts on.
type Due = { contact_id: string; site_id: string; site_name: string; user_id: string; user_email: string; name: string | null; email: string | null; phone: string | null; follow_up_at: string; timezone: string };
async function timedFollowUps() {
  const { data, error } = await db.rpc("mail_due_followups");
  if (error) { console.error("due follow-ups", error); return 0; }
  let done = 0;
  for (const d of (data ?? []) as Due[]) {
    const who = d.name || d.email || d.phone || "someone";
    const href = `${PORTAL_URL}#/customer/${d.contact_id}`;
    let pushed = 0;
    try {
      const r = await fetch(`${SUPABASE_URL}/functions/v1/push`, {
        method: "POST",
        headers: { Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remind", user_id: d.user_id, title: `⏰ Follow up: ${who}`.slice(0, 80),
          body: [d.phone, d.email].filter(Boolean).join(" · ") || `Your follow-up for ${d.site_name}`, url: `/portal/#/customer/${d.contact_id}`, tag: `follow-${d.contact_id}` }),
      });
      if (r.ok) pushed = (await r.json()).sent ?? 0;
    } catch (e) { console.error("follow-up alert failed", e); }
    if (!pushed) {
      const when = new Date(d.follow_up_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: d.timezone || "America/New_York" });
      const contact = [d.phone && `<a href="tel:${esc(d.phone.replace(/[^\d+]/g, ""))}">${esc(d.phone)}</a>`, d.email && `<a href="mailto:${esc(d.email)}">${esc(d.email)}</a>`].filter(Boolean).join(" · ");
      await send({
        from: REMINDER_FROM, to: [d.user_email], subject: `Time to follow up with ${who}`,
        text: `You set a follow-up with ${who} for ${when}.\n${[d.phone, d.email].filter(Boolean).join(" · ")}\n\nOpen their profile: ${href}\n\nThis came by email because lead alerts aren't on for any of your devices. Turn them on in the portal under Account.`,
        html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#11151F;max-width:560px"><p style="font-size:20px;font-weight:700;margin:0 0 10px">Time to follow up with ${esc(who)}</p><p style="margin:0 0 6px">You set this for ${esc(when)}.</p>${contact ? `<p style="margin:0">${contact}</p>` : ""}${button(href, "Open their profile")}<p style="margin:24px 0 0;font-size:12px;color:#888">This came by email because lead alerts aren't on for any of your devices. Turn them on in the portal under Account.</p></div>`,
      });
    }
    done++;
  }
  return done;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(origin) });

  // One-click turn-off from an email app (RFC 8058): POST ?off=<token>
  if (url.searchParams.has("off")) {
    if (req.method !== "POST") return reply({ error: "Use the link in the email." }, 405, origin);
    const t = await readOffToken(url.searchParams.get("off")!);
    if (!t) return reply({ error: "That link isn't valid." }, 400, origin);
    await db.rpc("mail_reminder_off", { p_user: t.user, p_site: t.site, p_kind: t.kind });
    return reply({ ok: true }, 200, origin);
  }
  if (req.method !== "POST") return reply({ error: "Use POST." }, 405, origin);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty */ }

  try {
    if (body.action === "reminders") return reply(await runReminders(), 200, origin);
    if (body.action === "request") return reply({ sent: await emailRequest(String(body.id ?? "")) }, 200, origin);

    if (body.action === "off") {
      const t = await readOffToken(String(body.token ?? ""));
      if (!t) return reply({ error: "That link isn't valid. You can turn reminders off in the portal under Account." }, 400, origin);
      await db.rpc("mail_reminder_off", { p_user: t.user, p_site: t.site, p_kind: t.kind });
      const { data: site } = await db.from("sites").select("name").eq("id", t.site).maybeSingle();
      return reply({ ok: true, kind: t.kind, site: site?.name ?? "" }, 200, origin);
    }

    if (body.action === "thanks") {
      if (!isService(req)) return reply({ error: "Not allowed." }, 403, origin);
      const email = String(body.email ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(email) || email.length > 320) return reply({ sent: false, skipped: "no email" }, 200, origin);
      const { data: s } = await db.from("sites").select(SITE_COLS).eq("id", String(body.site_id ?? "")).maybeSingle();
      if (!s?.thanks_on || !s.thanks_from_email) return reply({ sent: false, skipped: "off" }, 200, origin);
      const hash = await sha256hex(email);
      const { data: claimed } = await db.rpc("mail_thanks_claim", { p_site: s.id, p_email_hash: hash, p_daily_cap: THANKS_DAILY_CAP });
      if (!claimed) return reply({ sent: false, skipped: "limit" }, 200, origin);
      const r = await send(thanksEmail(s as Site, email, body.name));
      // One that didn't go out doesn't count toward their one a day.
      if (!r.ok) await db.rpc("mail_thanks_release", { p_site: s.id, p_email_hash: hash });
      return reply({ sent: r.ok, error: r.ok ? undefined : r.error }, 200, origin);
    }

    const user = await userFrom(req);
    if (!user) return reply({ error: "Please sign in again." }, 401, origin);

    if (body.action === "thanks-test") {
      const { data: staff } = await db.from("staff").select("user_id").eq("user_id", user.id).maybeSingle();
      if (!staff) return reply({ error: "Only Better Tym can do that." }, 403, origin);
      const { data: s } = await db.from("sites").select(SITE_COLS).eq("id", String(body.site_id ?? "")).maybeSingle();
      if (!s) return reply({ error: "That site isn't here." }, 404, origin);
      if (!s.thanks_from_email) return reply({ error: "Add the address it comes from first." }, 400, origin);
      const mail = thanksEmail(s as Site, user.email!, "Dana");
      const r = await send({ ...mail, subject: `[Test] ${mail.subject}` });
      if (!r.ok && /domain|verif/i.test(r.error ?? "")) {
        const domain = s.thanks_from_email.split("@")[1];
        return reply({ error: `${domain} isn't set up for sending yet. Add its DNS records in Resend, then try again.` }, 400, origin);
      }
      return r.ok ? reply({ sent: true, to: user.email }, 200, origin) : reply({ error: r.error }, 502, origin);
    }

    if (body.action === "sample") {
      const siteId = String(body.site_id ?? "");
      const [{ data: member }, { data: staff }, { data: site }] = await Promise.all([
        db.from("site_members").select("user_id").eq("site_id", siteId).eq("user_id", user.id).maybeSingle(),
        db.from("staff").select("user_id").eq("user_id", user.id).maybeSingle(),
        db.from("sites").select("id, name, timezone").eq("id", siteId).maybeSingle(),
      ]);
      if (!site || (!member && !staff)) return reply({ error: "That site isn't yours." }, 403, origin);
      const now = localNow(site.timezone);
      const { data: claimed } = await db.rpc("mail_reminder_claim", { p_user: user.id, p_site: siteId, p_kind: `sample-${now.hour}`, p_day: now.date });
      if (!claimed) return reply({ error: "A sample already went out this hour. Check your inbox." }, 429, origin);
      const t: Target = { user_id: user.id, email: user.email!, site_id: siteId, site_name: site.name, timezone: site.timezone, follow_ups: true, weekly: true };
      const a = await followUpEmail(t, now.date, true);
      const b = await weeklyEmail(t, now.date, true);
      const r1 = a ? await send(withUnsubscribe(a)) : { ok: true };
      const r2 = await send(withUnsubscribe(b));
      return r1.ok && r2.ok ? reply({ sent: true, to: user.email }, 200, origin) : reply({ error: "The sample didn't send. Try again in a minute." }, 502, origin);
    }
    return reply({ error: "Unknown action." }, 400, origin);
  } catch (e) {
    console.error("mail error", e);
    return reply({ error: "Email isn't working right now. Try again in a minute." }, 500, origin);
  }
});
