// Better Tym lead alerts: notifications on phones and computers (standard web push).
//   key   - signed-in person: the public key their device subscribes with
//   test  - signed-in person: send a test alert to their own devices
//   lead  - the form service only: alert everyone on a site about a new lead
//   remind - the mail service only: alert one person (a follow-up they timed is due)
// The key pair is created once and kept in Supabase Vault.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const SUBJECT = Deno.env.get("PUSH_SUBJECT") ?? "mailto:dude@bettertym.com";
const ORIGINS = ["https://bettertym.com", "https://www.bettertym.com", "https://app.bettertym.com"];

type Target = { id: string; endpoint: string; p256dh: string; auth: string };
type Payload = { title: string; body: string; url: string; tag: string; vibrate?: number[] };
// A buzz pattern that feels different from ordinary notifications (Android; iPhone ignores it).
const LEAD_BUZZ = [200, 100, 200, 100, 400];
const withSymbol = (symbol: string | null | undefined, text: string) => (symbol ? `${symbol} ${text}` : text);

function headers(origin: string) {
  const h: Record<string, string> = { "Content-Type": "application/json", Vary: "Origin" };
  if (ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "content-type, authorization, apikey, x-client-info";
  }
  return h;
}
const reply = (body: unknown, status: number, origin: string) => new Response(JSON.stringify(body), { status, headers: headers(origin) });
const clip = (s: unknown, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

let ready: Promise<string> | null = null;
function vapid(): Promise<string> {
  ready ??= (async () => {
    let { data } = await db.rpc("push_vapid");
    if (!data?.[0]?.public_key) {
      const k = webpush.generateVAPIDKeys();
      await db.rpc("push_vapid_store", { p_public: k.publicKey, p_private: k.privateKey });
      ({ data } = await db.rpc("push_vapid")); // read back: if two requests raced, both use the one that was stored
    }
    const row = data?.[0];
    if (!row?.public_key || !row?.private_key) throw new Error("No alert keys");
    webpush.setVapidDetails(SUBJECT, row.public_key, row.private_key);
    return row.public_key as string;
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

async function send(targets: Target[], payload: Payload) {
  await vapid();
  let sent = 0, failed = 0;
  const ok: string[] = [];
  await Promise.all(targets.map(async (t) => {
    try {
      await webpush.sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, JSON.stringify(payload), { TTL: 86400, urgency: "high" });
      sent++;
      ok.push(t.id);
    } catch (e) {
      failed++;
      const code = (e as { statusCode?: number }).statusCode;
      // The device unsubscribed or the app was removed: forget it.
      if (code === 404 || code === 410) await db.rpc("push_gone", { p_endpoint: t.endpoint });
      else console.error("push failed", code, (e as Error).message);
    }
  }));
  if (ok.length) await db.rpc("push_sent", { p_ids: ok });
  return { sent, failed };
}

async function userFrom(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || token === SERVICE_KEY) return null;
  const { data } = await db.auth.getUser(token);
  return data.user ?? null;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(origin) });
  if (req.method !== "POST") return reply({ error: "Use POST." }, 405, origin);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty body */ }

  try {
    if (body.action === "selftest") {
      // Proves the push library works here, without sending anything anywhere.
      const k = webpush.generateVAPIDKeys();
      const device = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
      const raw = new Uint8Array(await crypto.subtle.exportKey("raw", device.publicKey));
      const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const details = webpush.generateRequestDetails(
        { endpoint: "https://push.example.invalid/x", keys: { p256dh: b64u(raw), auth: b64u(crypto.getRandomValues(new Uint8Array(16))) } },
        JSON.stringify({ title: "t" }),
        { vapidDetails: { subject: SUBJECT, publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 60 },
      );
      return reply({ ok: true, encrypted_bytes: details.body?.length ?? 0, has_vapid: String(details.headers.Authorization ?? "").startsWith("vapid") }, 200, origin);
    }

    if (body.action === "lead") {
      if ((req.headers.get("authorization") ?? "") !== `Bearer ${SERVICE_KEY}`) return reply({ error: "Not allowed." }, 403, origin);
      const siteId = String(body.site_id ?? "");
      const { data: site } = await db.from("sites").select("name, alert_push, alert_preview, alert_symbol").eq("id", siteId).maybeSingle();
      if (!site?.alert_push) return reply({ sent: 0, skipped: "alerts off for this site" }, 200, origin);
      const { data: targets } = await db.rpc("push_targets", { p_site: siteId });
      if (!targets?.length) return reply({ sent: 0 }, 200, origin);
      const who = clip(body.name || body.email || body.phone || "Someone", 60);
      const payload = {
        title: withSymbol(site.alert_symbol, `New lead: ${who}`),
        body: site.alert_preview ? clip(body.message || "(no message)", 140) : `A new message for ${site.name}. Tap to read it.`,
        url: `/portal/#/lead/${encodeURIComponent(String(body.lead_id ?? ""))}`,
        tag: `lead-${body.lead_id ?? Date.now()}`,
        vibrate: LEAD_BUZZ,
      };
      return reply(await send(targets, payload), 200, origin);
    }

    if (body.action === "remind") {
      if ((req.headers.get("authorization") ?? "") !== `Bearer ${SERVICE_KEY}`) return reply({ error: "Not allowed." }, 403, origin);
      const { data: targets } = await db.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("user_id", String(body.user_id ?? ""));
      if (!targets?.length) return reply({ sent: 0, failed: 0 }, 200, origin);
      return reply(await send(targets, {
        title: clip(body.title, 80), body: clip(body.body, 140), url: String(body.url ?? "/portal/#/"),
        tag: clip(body.tag || "remind", 60), vibrate: LEAD_BUZZ,
      }), 200, origin);
    }

    const user = await userFrom(req);
    if (!user) return reply({ error: "Please sign in again." }, 401, origin);

    if (body.action === "key") return reply({ public_key: await vapid() }, 200, origin);

    if (body.action === "test") {
      let q = db.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("user_id", user.id);
      if (body.endpoint) q = q.eq("endpoint", String(body.endpoint));
      const { data: targets } = await q;
      if (!targets?.length) return reply({ error: "Turn on lead alerts on this device first." }, 400, origin);
      // Looks exactly like a lead alert for the site the person is looking at.
      const { data: site } = body.site_id
        ? await db.from("sites").select("alert_symbol").eq("id", String(body.site_id)).maybeSingle()
        : { data: null };
      const r = await send(targets, {
        title: withSymbol(site ? site.alert_symbol : "🔔", "Test alert"),
        body: "Lead alerts are working on this device.", url: "/portal/#/", tag: "test", vibrate: LEAD_BUZZ,
      });
      return reply(r, 200, origin);
    }
    return reply({ error: "Unknown action." }, 400, origin);
  } catch (e) {
    console.error("push error", e);
    return reply({ error: "Alerts aren't working right now. Try again in a minute." }, 500, origin);
  }
});
