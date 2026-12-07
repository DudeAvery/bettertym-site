// Better Tym: connect a client's Facebook Page from the portal.
//
//   POST { action: "start", site }   from the portal, signed in as the site's owner (or Better Tym).
//        Answers with Facebook's sign-in address. The site and person ride along in a signed,
//        15-minute "state", so nobody can forge or reuse one.
//   GET  ?code&state                 Facebook sends the person back here after they sign in.
//        Swaps the code for a long-lived sign-in, lists the Pages they manage with a Page token
//        for each (these don't expire), hands them to the database (tokens go straight into Vault)
//        as a pending choice, and sends the person back to the portal to pick and confirm one.
//
// The person must confirm in the portal while signed in, so a sign-in link someone else started
// can't attach their Page to a stranger's site. Facebook's own sign-in token is never stored.
//
// Secrets: FB_APP_ID, FB_APP_SECRET. Optional: FB_LOGIN_CONFIG_ID (overrides the built-in
// Facebook Login for Business configuration "Portal connect"; it's public, it's in every sign-in link), PORTAL_URL.
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
const APP_ID = Deno.env.get("FB_APP_ID") ?? "";
const APP_SECRET = Deno.env.get("FB_APP_SECRET") ?? "";
const CONFIG_ID = Deno.env.get("FB_LOGIN_CONFIG_ID") || "1743766724044637"; // "Portal connect"
const PORTAL_URL = Deno.env.get("PORTAL_URL") ?? "https://bettertym.com/portal/";
const REDIRECT = `${SUPABASE_URL}/functions/v1/facebook-connect`;
const GRAPH = "https://graph.facebook.com/v25.0";
const DIALOG = "https://www.facebook.com/v25.0/dialog/oauth";
const ORIGINS = ["https://bettertym.com", "https://www.bettertym.com", "https://app.bettertym.com"];
const STATE_MINUTES = 15;

function headers(origin: string) {
  const h: Record<string, string> = { "Content-Type": "application/json", Vary: "Origin", "Cache-Control": "no-store" };
  if (ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "content-type, authorization, apikey, x-client-info";
  }
  return h;
}
const reply = (body: unknown, status: number, origin = "") => new Response(JSON.stringify(body), { status, headers: headers(origin) });
const backToPortal = (result: string) =>
  new Response(null, { status: 302, headers: { Location: `${PORTAL_URL}#/account?facebook=${encodeURIComponent(result)}`, "Cache-Control": "no-store" } });

// ---------- signed state ----------
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
let hmacKey: Promise<CryptoKey> | null = null;
const key = () =>
  hmacKey ??= crypto.subtle.importKey("raw", new TextEncoder().encode(`${SERVICE_KEY}:facebook-connect`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);

async function makeState(site: string, user: string) {
  const nonce = b64u(crypto.getRandomValues(new Uint8Array(9)));
  const msg = new TextEncoder().encode(JSON.stringify({ s: site, u: user, x: Date.now() + STATE_MINUTES * 60000, n: nonce }));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(), msg));
  return `${b64u(msg)}.${b64u(sig)}`;
}
async function readState(state: string): Promise<{ s: string; u: string } | null> {
  const [m, s] = String(state || "").split(".");
  if (!m || !s) return null;
  try {
    const msg = unb64u(m);
    const want = new Uint8Array(await crypto.subtle.sign("HMAC", await key(), msg));
    const got = unb64u(s);
    if (got.length !== want.length) return null;
    let diff = 0;
    for (let i = 0; i < want.length; i++) diff |= want[i] ^ got[i];
    if (diff) return null;
    const v = JSON.parse(new TextDecoder().decode(msg));
    if (typeof v.s !== "string" || typeof v.u !== "string" || typeof v.x !== "number" || v.x < Date.now()) return null;
    return { s: v.s, u: v.u };
  } catch {
    return null;
  }
}

// ---------- Facebook ----------
async function graph(path: string, params: Record<string, string>, token?: string) {
  const url = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: ctl.signal });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.error) throw Object.assign(new Error(data.error?.message ?? `Facebook answered ${r.status}`), { code: data.error?.code });
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function pagesFor(code: string) {
  // 1. The code becomes a short sign-in, 2. that becomes a long-lived one (so the Page tokens
  // made from it don't expire), 3. which lists the Pages this person manages, each with its token.
  const short = await graph("oauth/access_token", { client_id: APP_ID, client_secret: APP_SECRET, redirect_uri: REDIRECT, code });
  const long = await graph("oauth/access_token", {
    grant_type: "fb_exchange_token", client_id: APP_ID, client_secret: APP_SECRET, fb_exchange_token: short.access_token,
  });
  const res = await graph("me/accounts", { fields: "id,name,picture.type(large){url},access_token", limit: "100" }, long.access_token);
  return (res.data ?? [])
    .filter((p: Record<string, any>) => p.id && p.access_token)
    .map((p: Record<string, any>) => ({ id: String(p.id), name: String(p.name ?? "Facebook Page"), picture: p.picture?.data?.url ?? null, token: String(p.access_token) }));
}

async function userFrom(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || token === SERVICE_KEY) return null;
  const { data } = await db.auth.getUser(token);
  return data.user ?? null;
}
async function canConnect(site: string, user: string) {
  const [staff, member] = await Promise.all([
    db.from("staff").select("user_id").eq("user_id", user).maybeSingle(),
    db.from("site_members").select("role").eq("site_id", site).eq("user_id", user).maybeSingle(),
  ]);
  return !!staff.data || member.data?.role === "owner";
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(origin) });

  // Facebook sends the person back here.
  if (req.method === "GET") {
    const q = new URL(req.url).searchParams;
    if (!q.has("state") && !q.has("code") && !q.has("error")) return reply({ ok: true, configured: !!(APP_ID && APP_SECRET && CONFIG_ID) }, 200);
    const st = await readState(q.get("state") ?? "");
    if (!st) return backToPortal("expired");
    if (q.get("error")) return backToPortal("cancelled"); // they closed or declined Facebook's sign-in
    const code = q.get("code");
    if (!code) return backToPortal("error");
    try {
      const pages = await pagesFor(code);
      if (!pages.length) return backToPortal("no_pages");
      const { data, error } = await db.rpc("facebook_pending_create", { p_site: st.s, p_user: st.u, p_pages: pages });
      if (error || !data) throw new Error(error?.message ?? "could not save");
      return backToPortal(String(data));
    } catch (e) {
      console.error("facebook-connect callback:", (e as { code?: number }).code ?? "", (e as Error).message);
      return backToPortal("error");
    }
  }

  if (req.method !== "POST") return reply({ error: "Use POST." }, 405, origin);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty */ }
  if (body.action !== "start") return reply({ error: "Unknown action." }, 400, origin);
  if (!APP_ID || !APP_SECRET || !CONFIG_ID) {
    return reply({ error: "not_configured", message: "Connecting Facebook isn't switched on yet. Better Tym is finishing the setup." }, 503, origin);
  }
  const user = await userFrom(req);
  if (!user) return reply({ error: "Sign in again, then try once more." }, 401, origin);
  const site = String(body.site ?? "");
  if (!UUID.test(site) || !(await canConnect(site, user.id))) {
    return reply({ error: "Only the site's owner can connect Facebook." }, 403, origin);
  }
  const url = new URL(DIALOG);
  url.searchParams.set("client_id", APP_ID);
  url.searchParams.set("redirect_uri", REDIRECT);
  url.searchParams.set("config_id", CONFIG_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", await makeState(site, user.id));
  return reply({ url: url.toString() }, 200, origin);
});
