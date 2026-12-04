// Better Tym Portal sign-in: emails a one-time code and a one-tap link.
// Only invited people get an email; every address gets the same answer.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const FROM = Deno.env.get("LOGIN_FROM_ADDRESS") ?? "Better Tym Portal <portal@notify.bettertym.com>";
const PORTAL_URL = Deno.env.get("PORTAL_URL") ?? "https://bettertym.com/portal/";
const ORIGINS = ["https://bettertym.com", "https://www.bettertym.com", "https://app.bettertym.com"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SENT = "If that email has a Better Tym login, a sign-in code is on its way.";

function headers(origin: string) {
  const h: Record<string, string> = { "Content-Type": "application/json", "Vary": "Origin" };
  if (ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "content-type, authorization, apikey, x-client-info";
  }
  return h;
}
const reply = (body: unknown, status: number, origin: string) =>
  new Response(JSON.stringify(body), { status, headers: headers(origin) });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

type Invite = { site: string; role: string; by: string };
const CAN: Record<string, string> = {
  owner: "update the website, see your leads and manage your team",
  editor: "update the website and see your leads",
  leads: "see and follow up on website leads and customers",
  viewer: "see website leads and customers",
};
function inviteIntro(invites: Invite[], firstTime: boolean) {
  if (!invites.length) {
    return firstTime ? "You've been invited to the Better Tym Portal, where you can update your website and see your leads."
      : "Here's your code for the Better Tym Portal.";
  }
  const sites = [...new Set(invites.map((i) => i.site))];
  const by = invites.find((i) => i.by)?.by;
  const names = sites.length > 1 ? `${sites.slice(0, -1).join(", ")} and ${sites.at(-1)}` : sites[0];
  return `${by ? `${by} added you` : "You've been added"} to ${names} on the Better Tym Portal, where you can ${CAN[invites[0].role] ?? CAN.viewer}.`;
}

async function sendCode(email: string, code: string, link: string, firstTime: boolean, invites: Invite[]) {
  if (!RESEND_API_KEY) throw new Error("RESEND_API_KEY is not set");
  const intro = inviteIntro(invites, firstTime);
  const text = `${intro}\n\nYour sign-in code: ${code}\n\nIn the portal app on your phone: type this code there.\n\nOn a computer or in a browser: open this link instead:\n${link}\n\nUse one or the other: each code works once, within an hour, and asking for a new code replaces this one. If you didn't ask for this, you can ignore this email.`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#11151F;max-width:480px">
<p>${esc(intro)}</p>
<p style="margin:24px 0 8px">Your sign-in code:</p>
<p style="font-size:34px;font-weight:700;letter-spacing:6px;margin:0 0 8px">${esc(code)}</p>
<p style="margin:0 0 24px;color:#444">In the portal app on your phone: type this code there.</p>
<p style="margin:0 0 8px;color:#444">On a computer or in a browser:</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#11151F;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Sign in on this device</a></p>
<p style="font-size:13px;color:#666">Use one or the other: each code works once, within an hour, and asking for a new code replaces this one. If you didn't ask for this, you can ignore this email.</p>
</div>`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [email], subject: invites.length ? `You're invited to the ${invites[0].site} portal (code ${code})` : `Your Better Tym sign-in code: ${code}`, text, html }),
  });
  if (!r.ok) throw new Error(`email failed ${r.status} ${await r.text()}`);
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(origin) });
  if (req.method !== "POST") return reply({ success: false, error: "Use POST." }, 405, origin);
  if (origin && !ORIGINS.includes(origin)) return reply({ success: false, error: "Not allowed from here." }, 403, origin);

  let email = "";
  try {
    email = String((await req.json()).email ?? "").trim().toLowerCase();
  } catch {
    return reply({ success: false, error: "Send an email address." }, 400, origin);
  }
  if (!EMAIL_RE.test(email) || email.length > 320) return reply({ success: false, error: "That email address doesn't look right." }, 400, origin);

  const { data: allowed } = await db.rpc("portal_login_allowed", { p_email: email });
  if (allowed === false) return reply({ success: false, error: "Too many codes asked for. Try again in an hour." }, 429, origin);

  try {
    let { data: userId } = await db.rpc("portal_user_id", { p_email: email });
    let firstTime = false;
    if (!userId) {
      const { data: invite } = await db.from("invites").select("id").eq("email", email).is("used_at", null).limit(1).maybeSingle();
      if (!invite) return reply({ success: true, message: SENT }, 200, origin);
      const { data: created, error } = await db.auth.admin.createUser({ email, email_confirm: true });
      if (error || !created.user) throw error ?? new Error("could not create user");
      userId = created.user.id;
      firstTime = true;
    }
    // Who invited them and to what, for the email, before the invites are used up.
    const { data: pending } = await db.from("invites").select("role, invited_by, sites(name)").eq("email", email).is("used_at", null).not("site_id", "is", null);
    const invites: Invite[] = [];
    for (const i of pending ?? []) {
      let by = "";
      if (i.invited_by && i.invited_by !== userId) {
        const { data } = await db.auth.admin.getUserById(i.invited_by);
        by = data.user?.email ?? "";
      }
      const site = (i.sites as { name?: string } | null)?.name;
      if (site) invites.push({ site, role: i.role, by });
    }
    await db.rpc("portal_accept_invites", { p_user: userId, p_email: email });
    const { data: hasAccess } = await db.rpc("portal_has_access", { p_user: userId });
    if (!hasAccess) return reply({ success: true, message: SENT }, 200, origin);

    const { data: link, error } = await db.auth.admin.generateLink({ type: "magiclink", email });
    if (error || !link?.properties) throw error ?? new Error("could not make a link");
    const url = `${PORTAL_URL}#token_hash=${encodeURIComponent(link.properties.hashed_token)}&type=magiclink`;
    await sendCode(email, link.properties.email_otp, url, firstTime, invites);
    return reply({ success: true, message: SENT }, 200, origin);
  } catch (e) {
    console.error("login failed", e);
    return reply({ success: false, error: "Something went wrong sending your code. Try again in a minute." }, 500, origin);
  }
});
