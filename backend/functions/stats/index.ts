// Better Tym stats collector. Client websites send small reports here from bettertym.com/stats.js:
// page views, where a visit came from, what was clicked, form use, scroll and time on page.
//
// No cookies. The visitor's IP address and browser only go into the database to make that day's
// one-way visitor code; they're never stored. Reports are taken only from the site's own web
// addresses (sites.allowed_origins), never from search-engine bots, and at most 300 per visitor
// per 10 minutes. The page's full referrer never leaves this function: only which site sent the
// visit (its host) and a plain source name (Facebook, Google, Direct...).
//
// A page view's answer carries the site's Google Analytics Measurement ID, when the client has
// connected one in the portal, so stats.js can ask the visitor and then load it. A device that
// isn't counted (Better Tym's own, ?bt-ignore=1) asks for just that with { s, cfg: true }.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const KINDS = new Set(["pageview", "click", "form_start", "form_submit", "engaged"]);
const BOTS = /bot\b|bot\/|crawl|spider|slurp|headless|lighthouse|pagespeed|facebookexternalhit|embedly|whatsapp|telegram|discord|pingdom|uptime|monitor|python|curl|wget|httpclient|java\/|go-http|node-fetch|axios/i;
const SITE_CACHE_MS = 5 * 60 * 1000;
const LIMIT = 300;
const WINDOW_MS = 10 * 60 * 1000;

const sites = new Map<string, { at: number; id: string | null; origins: string[]; host: string; ga: string | null }>();
const hits = new Map<string, { start: number; n: number }>();

function cors(origin: string | null) {
  return origin ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", Vary: "Origin" } : {};
}
const done = (origin: string | null, status = 204) => new Response(null, { status, headers: cors(origin) });
const config = (origin: string | null, ga: string | null) =>
  new Response(JSON.stringify({ ga }), { status: 200, headers: { ...cors(origin), "Content-Type": "application/json", "Cache-Control": "no-store" } });

async function siteFor(slug: string) {
  const hit = sites.get(slug);
  if (hit && Date.now() - hit.at < SITE_CACHE_MS) return hit;
  const { data } = await db.from("sites").select("id, allowed_origins, live_url, google_analytics").eq("slug", slug).maybeSingle();
  const origins = ((data?.allowed_origins ?? []) as string[]).map((o) => o.trim().replace(/\/+$/, "").toLowerCase()).filter(Boolean);
  let host = "";
  try { host = new URL(data?.live_url || origins[0] || "").hostname.replace(/^www\./, ""); } catch { /* none */ }
  const ga = typeof data?.google_analytics === "string" && /^G-[A-Z0-9]{4,20}$/.test(data.google_analytics) ? data.google_analytics : null;
  const row = { at: Date.now(), id: data?.id ?? null, origins, host, ga };
  sites.set(slug, row);
  return row;
}

function limited(key: string, n: number) {
  const now = Date.now();
  if (hits.size > 50000) hits.clear();
  const h = hits.get(key);
  if (!h || now - h.start > WINDOW_MS) { hits.set(key, { start: now, n }); return n > LIMIT; }
  h.n += n;
  return h.n > LIMIT;
}

// ---------- where a visit came from ----------
const BY_HOST: [RegExp, string][] = [
  [/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/, "Facebook"],
  [/(^|\.)instagram\.com$/, "Instagram"],
  [/(^|\.)(t\.co|x\.com|twitter\.com)$/, "X"],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, "LinkedIn"],
  [/(^|\.)tiktok\.com$/, "TikTok"],
  [/(^|\.)(youtube\.com|youtu\.be)$/, "YouTube"],
  [/(^|\.)pinterest\.[a-z.]+$/, "Pinterest"],
  [/(^|\.)reddit\.com$/, "Reddit"],
  [/(^|\.)nextdoor\.[a-z.]+$/, "Nextdoor"],
  [/(^|\.)threads\.(net|com)$/, "Threads"],
  [/(^|\.)yelp\.[a-z.]+$/, "Yelp"],
  [/(^|\.)(chatgpt\.com|openai\.com)$/, "ChatGPT"],
  [/(^|\.)perplexity\.ai$/, "Perplexity"],
  [/(^|\.)claude\.ai$/, "Claude"],
  [/^gemini\.google\.com$/, "Gemini"],
  [/(^|\.)copilot\.microsoft\.com$/, "Copilot"],
  [/^(mail\.google\.com|outlook\.(live|office|office365)\.com|mail\.yahoo\.com|mail\.aol\.com)$/, "Email"],
  [/(^|\.)google\.[a-z.]+$/, "Google"],
  [/(^|\.)bing\.com$/, "Bing"],
  [/(^|\.)duckduckgo\.com$/, "DuckDuckGo"],
  [/(^|\.)yahoo\.[a-z.]+$/, "Yahoo"],
  [/(^|\.)(ecosia\.org|search\.brave\.com)$/, "Other search"],
];
// Phone apps send "android-app://<app>" as the referrer.
const BY_APP: [RegExp, string][] = [
  [/^com\.facebook\.(katana|orca|lite)/, "Facebook"],
  [/^com\.instagram\./, "Instagram"],
  [/^com\.twitter\./, "X"],
  [/^com\.linkedin\./, "LinkedIn"],
  [/^com\.zhiliaoapp\.musically|^com\.ss\.android/, "TikTok"],
  [/^com\.google\.android\.gm/, "Email"],
  [/^com\.google\.android\.(googlequicksearchbox|apps\.searchlite)/, "Google"],
  [/^com\.google\.android\.youtube/, "YouTube"],
  [/^com\.pinterest/, "Pinterest"],
  [/^com\.reddit\./, "Reddit"],
  [/^com\.nextdoor/, "Nextdoor"],
];
const BY_UTM: [RegExp, string][] = [
  [/^(fb|facebook|facebook\.com|meta)$/, "Facebook"],
  [/^(ig|instagram)$/, "Instagram"],
  [/^(x|twitter|t\.co)$/, "X"],
  [/^(linkedin|li)$/, "LinkedIn"],
  [/^tiktok$/, "TikTok"],
  [/^(youtube|yt)$/, "YouTube"],
  [/^nextdoor$/, "Nextdoor"],
  [/^(google|gbp|google-business|googlemybusiness|gmb)$/, "Google"],
  [/^(email|newsletter|mailchimp|e-?mail)$/, "Email"],
  [/^(qr|qr-?code|flyer|print)$/, "QR code / print"],
];

function sourceOf(referrer: string, utmSource: string, utmMedium: string, ownHost: string): { source: string; host: string | null; internal: boolean } {
  let host: string | null = null;
  let source = "";
  try {
    const u = new URL(referrer);
    if (u.protocol === "android-app:") {
      const app = u.hostname.toLowerCase();
      source = BY_APP.find(([re]) => re.test(app))?.[1] ?? "";
    } else if (/^https?:$/.test(u.protocol)) {
      host = u.hostname.toLowerCase().replace(/^www\./, "");
      if (ownHost && (host === ownHost || host.endsWith(`.${ownHost}`))) return { source: "", host: null, internal: true };
      source = BY_HOST.find(([re]) => re.test(host!))?.[1] ?? host;
    }
  } catch { /* no referrer */ }
  const utm = utmSource.trim().toLowerCase().slice(0, 40);
  if (utm) {
    const named = BY_UTM.find(([re]) => re.test(utm))?.[1];
    if (named) source = named;
    else if (!source || source === host) source = utm.replace(/[^a-z0-9 ._-]/g, "").replace(/^./, (c) => c.toUpperCase()) || source;
  } else if (!source && /^(e-?mail|newsletter)$/i.test(utmMedium.trim())) source = "Email";
  return { source: source || "Direct", host, internal: false };
}

const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : undefined);

function clean(e: Record<string, unknown>, ownHost: string) {
  const k = String(e.k ?? "");
  if (!KINDS.has(k)) return null;
  const out: Record<string, unknown> = { k, p: str(e.p, 200), d: str(e.d, 10) };
  if (k === "pageview") {
    out.en = e.en === true;
    if (out.en) {
      const s = sourceOf(String(e.r ?? ""), String(e.u ?? ""), String(e.m ?? ""), ownHost);
      if (s.internal) out.en = false;
      else { out.src = s.source; out.rh = s.host ?? undefined; out.c = str(e.c, 100); }
    }
  } else if (k === "click") {
    out.l = str(e.l, 80); out.ck = str(e.ck, 20); out.sec = str(e.sec, 60);
  } else if (k === "form_start" || k === "form_submit") {
    out.l = str(e.l, 80);
  } else if (k === "engaged") {
    out.s = Number.isFinite(e.s) ? Math.max(0, Math.min(1800, Math.round(e.s as number))) : undefined;
    out.sc = Number.isFinite(e.sc) ? Math.max(0, Math.min(100, Math.round(e.sc as number))) : undefined;
    out.seen = Array.isArray(e.seen) ? e.seen.filter((x) => typeof x === "string").slice(0, 30).map((x) => (x as string).slice(0, 60)) : undefined;
  }
  return out;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return done(origin);
  if (req.method !== "POST") return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });

  const text = await req.text();
  if (text.length > 32_000) return done(origin, 413);
  let body: { s?: unknown; e?: unknown; cfg?: unknown };
  try { body = JSON.parse(text); } catch { return done(origin, 400); }
  const slug = String(body.s ?? "").toLowerCase();
  const cfgOnly = body.cfg === true && !body.e;
  if (!SLUG.test(slug) || (!cfgOnly && (!Array.isArray(body.e) || !body.e.length))) return done(origin, 400);

  const ua = req.headers.get("user-agent") ?? "";
  if (!ua || BOTS.test(ua)) return done(origin);

  const site = await siteFor(slug);
  // Only the site's own pages. A browser always says which site a report came from.
  const from = (origin || (() => { try { return new URL(req.headers.get("referer") ?? "").origin; } catch { return ""; } })()).toLowerCase();
  if (!site.id || !from || !site.origins.includes(from)) return done(origin);
  if (cfgOnly) return config(origin, site.ga);

  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "";
  const events = (body.e as Record<string, unknown>[]).slice(0, 50).map((e) => (e && typeof e === "object" ? clean(e, site.host) : null)).filter(Boolean);
  if (!events.length || limited(`${ip}|${slug}`, events.length)) return done(origin);

  const { error } = await db.rpc("stats_ingest", { p_site: site.id, p_ip: ip, p_ua: ua.slice(0, 300), p_events: events });
  if (error) console.error("stats: ingest:", error.message);
  // A page view gets the Google Analytics setting back (even if saving it hiccuped).
  if (events.some((e) => e!.k === "pageview")) return config(origin, site.ga);
  return done(origin, error ? 500 : 204);
});
