// Better Tym inbound: Resend calls this when an email arrives at the portal's receiving address.
//
// Microsoft 365 sends a hidden copy (Bcc) of every email Better Tym sends outside the company to
// that address (an Exchange mail flow rule). If the email came from a @bettertym.com address and
// went to someone on a client's account, that client's waiting requests show "Responded".
//
// Only the sender and recipient addresses from Resend's notice are used. The email's words are
// never fetched or read, so nothing in an email can make this do anything else.
// Every notice must carry Resend's signature (Svix), checked with RESEND_WEBHOOK_SECRET.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const SECRET = Deno.env.get("RESEND_WEBHOOK_SECRET") ?? "";
const STAFF_DOMAIN = "bettertym.com";
const TOLERANCE_S = 5 * 60;

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// "Name <a@b.com>" or "a@b.com" -> "a@b.com"
function address(v: unknown): string {
  const s = String(v ?? "");
  const m = s.match(/<([^<>]+)>\s*$/);
  return (m ? m[1] : s).trim().toLowerCase();
}
const list = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []).map(address).filter((a) => a.includes("@"));

function b64(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// Svix signature: base64 HMAC-SHA256 of "<id>.<timestamp>.<body>" with the secret after "whsec_".
async function signedByResend(req: Request, body: string) {
  const id = req.headers.get("svix-id") ?? "";
  const ts = req.headers.get("svix-timestamp") ?? "";
  const sigs = (req.headers.get("svix-signature") ?? "").split(" ").map((s) => s.split(",")[1] ?? "").filter(Boolean);
  if (!id || !/^\d+$/.test(ts) || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > TOLERANCE_S) return false;
  let keyBytes: Uint8Array;
  try { keyBytes = Uint8Array.from(atob(SECRET.replace(/^whsec_/, "")), (c) => c.charCodeAt(0)); } catch { return false; }
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = b64(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${body}`))));
  return sigs.some((s) => sameText(s, want));
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply({ ok: true, configured: !!SECRET }, req.method === "GET" ? 200 : 405);
  if (!SECRET) return reply({ error: "not_configured" }, 503);
  const body = await req.text();
  if (body.length > 1_000_000 || !(await signedByResend(req, body))) return reply({ error: "bad signature" }, 400);

  let event: { type?: string; data?: Record<string, unknown> };
  try { event = JSON.parse(body); } catch { return reply({ error: "bad body" }, 400); }
  if (event.type !== "email.received" || !event.data) return reply({ ignored: event.type ?? "unknown" });

  const d = event.data;
  const from = address(d.from);
  if (!from.endsWith(`@${STAFF_DOMAIN}`)) {
    console.log("inbound: not from Better Tym, ignored:", from.replace(/^[^@]*/, "…"));
    return reply({ ignored: "sender" }); // 200, so Resend doesn't retry
  }
  const recipients = [...new Set([...list(d.to), ...list(d.cc)])].filter((a) => !a.endsWith(`@${STAFF_DOMAIN}`)).slice(0, 100);
  if (!recipients.length) return reply({ marked: 0 });

  const sentAt = typeof d.created_at === "string" && !isNaN(Date.parse(d.created_at)) ? d.created_at : null;
  const { data, error } = await db.rpc("request_mark_responded", { p_from: from, p_recipients: recipients, p_sent_at: sentAt });
  if (error) {
    console.error("inbound: mark responded:", error.message);
    return reply({ error: "try again" }, 500); // Resend retries
  }
  return reply({ marked: data ?? 0 });
});
