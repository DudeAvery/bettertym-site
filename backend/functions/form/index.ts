// Better Tym form endpoint: every client site's forms post here.
// Checks for spam, saves the lead and contact, emails the client, sends lead alerts to their devices,
// and (if the client has it on) thanks the visitor by email.
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false },
});
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const TURNSTILE_SECRET = Deno.env.get("TURNSTILE_SECRET_KEY") ?? "";
const ALERT_FROM = Deno.env.get("ALERT_FROM_ADDRESS") ?? "leads@notify.bettertym.com";
const FLOOD_LIMIT = 30; // real messages per site per 10 minutes before the rest go to spam

const RESERVED = new Set([
  "site", "form", "page", "name", "email", "phone", "message",
  "_honey", "_subject", "_template", "_captcha", "cf-turnstile-response",
]);

const clip = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function headers(origin: string) {
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, accept",
    "Vary": "Origin",
    "Content-Type": "application/json",
  };
}
const reply = (body: unknown, status: number, origin: string) =>
  new Response(JSON.stringify(body), { status, headers: headers(origin) });

async function readBody(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") ?? "";
  const out: Record<string, string> = {};
  if (type.includes("application/json")) {
    const raw = await req.json();
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw)) if (v !== null && typeof v !== "object") out[k] = String(v);
    }
  } else {
    const form = await req.formData();
    for (const [k, v] of form.entries()) if (typeof v === "string") out[k] = v;
  }
  return out;
}

async function turnstileOk(token: string, ip: string): Promise<boolean> {
  if (!TURNSTILE_SECRET) return true; // not switched on yet: honeypot only
  if (!token) return false;
  const body = new FormData();
  body.append("secret", TURNSTILE_SECRET);
  body.append("response", token);
  if (ip) body.append("remoteip", ip);
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
    const j = await r.json();
    return j.success === true;
  } catch {
    return true; // Cloudflare unreachable: keep the lead rather than lose it
  }
}

// The lead email: to the site's main address, and to everyone on the team who turned on
// "Email me new leads". One email each, so nobody sees the others' addresses or gets two.
async function sendAlert(site: { id: string; name: string; notify_email: string | null }, lead: Record<string, string>, extra: Record<string, string>) {
  if (!RESEND_API_KEY) return;
  const { data: team } = await db.rpc("lead_email_recipients", { p_site: site.id });
  const to = [...new Set([site.notify_email, ...((team ?? []) as { email: string }[]).map((r) => r.email)]
    .filter((e): e is string => Boolean(e)).map((e) => e.trim().toLowerCase()))].slice(0, 50);
  if (!to.length) return;
  const who = lead.name || lead.email || lead.phone || "Someone";
  const rows: [string, string][] = [
    ["Name", lead.name], ["Email", lead.email], ["Phone", lead.phone],
    ...Object.entries(extra), ["Message", lead.message], ["Page", lead.page],
  ].filter(([, v]) => v) as [string, string][];
  const text = rows.map(([k, v]) => `${k}: ${v}`).join("\n\n");
  const html = `<table cellpadding="6" cellspacing="0" border="0" style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#11151F">` +
    rows.map(([k, v]) => `<tr><td valign="top" style="color:#555;white-space:nowrap"><b>${esc(k)}</b></td><td>${esc(v).replace(/\n/g, "<br>")}</td></tr>`).join("") +
    `</table><p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#777">Sent by your website through Better Tym. Reply to this email to answer ${esc(who)}.</p>`;
  const base: Record<string, unknown> = {
    from: `${site.name} website <${ALERT_FROM}>`,
    subject: `New message from ${who}`,
    text, html,
  };
  if (EMAIL_RE.test(lead.email)) base.reply_to = lead.email;
  try {
    const r = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(to.map((addr) => ({ ...base, to: [addr] }))),
    });
    if (!r.ok) console.error("alert email failed", r.status, await r.text());
  } catch (e) {
    console.error("alert email failed", e);
  }
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(origin) });
  if (req.method !== "POST") return reply({ success: false, error: "Send the form with POST." }, 405, origin);

  let data: Record<string, string>;
  try {
    data = await readBody(req);
  } catch {
    return reply({ success: false, error: "The form data couldn't be read." }, 400, origin);
  }

  const slug = clip(data.site || new URL(req.url).searchParams.get("site"), 40);
  const { data: site } = await db.from("sites")
    .select("id, slug, name, allowed_origins, notify_email").eq("slug", slug).maybeSingle();
  if (!site) return reply({ success: false, error: "Unknown site." }, 404, origin);
  if (site.allowed_origins.length && !site.allowed_origins.includes(origin)) {
    return reply({ success: false, error: "This form isn't allowed to send from here." }, 403, origin);
  }

  const lead = {
    name: clip(data.name, 200),
    email: clip(data.email, 320),
    phone: clip(data.phone, 50),
    message: clip(data.message, 5000),
    page: clip(data.page || req.headers.get("referer"), 500),
    form: clip(data.form || "contact", 60),
  };
  if (!lead.email && !lead.phone) return reply({ success: false, error: "Add an email or phone number." }, 400, origin);
  if (lead.email && !EMAIL_RE.test(lead.email)) return reply({ success: false, error: "That email address doesn't look right." }, 400, origin);

  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) {
    if (RESERVED.has(k) || k.startsWith("_") || !v.trim() || Object.keys(extra).length >= 30) continue;
    extra[clip(k, 60)] = clip(v, 2000);
  }

  let spam = Boolean(data._honey && data._honey.trim());
  if (!spam) spam = !(await turnstileOk(data["cf-turnstile-response"] ?? "", req.headers.get("cf-connecting-ip") ?? ""));
  if (!spam) {
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { count } = await db.from("leads").select("id", { count: "exact", head: true })
      .eq("site_id", site.id).eq("is_spam", false).gte("created_at", since);
    if ((count ?? 0) >= FLOOD_LIMIT) spam = true;
  }

  const { data: saved, error } = await db.rpc("record_lead", {
    p_site_slug: site.slug, p_form: lead.form, p_page: lead.page, p_name: lead.name, p_email: lead.email,
    p_phone: lead.phone, p_message: lead.message, p_fields: extra, p_is_spam: spam,
  });
  if (error) {
    console.error("record_lead failed", error);
    return reply({ success: false, error: "That didn't save. Please try again." }, 500, origin);
  }

  if (!spam) {
    await sendAlert(site, lead, extra);
    // Phone and computer alerts, and the thank-you email to the visitor (if this client has it on).
    // Both finish after the visitor has their answer.
    const call = (fn: string, payload: Record<string, unknown>) => fetch(`${SUPABASE_URL}/functions/v1/${fn}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).then(async (r) => { if (!r.ok) console.error(`${fn} failed`, r.status, await r.text()); })
      .catch((e) => console.error(`${fn} failed`, e));
    const after = Promise.all([
      call("push", {
        action: "lead", site_id: site.id, lead_id: saved?.[0]?.lead_id,
        name: lead.name, email: lead.email, phone: lead.phone, message: lead.message,
      }),
      lead.email ? call("mail", { action: "thanks", site_id: site.id, name: lead.name, email: lead.email }) : null,
    ]);
    const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
    if (runtime?.waitUntil) runtime.waitUntil(after); else await after;
  }
  return reply({ success: true }, 200, origin); // spam gets the same answer, so bots learn nothing
});
