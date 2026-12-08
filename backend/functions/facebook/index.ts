// Better Tym Facebook feed. Reads the newest posts from a client's Facebook Page and returns them
// as plain JSON for their website: GET ?site=<site slug>&limit=3. The Page is the one the client
// connected in the portal; its token comes from Vault. With no site, it reads FB_PAGE_TOKEN
// (the Better Tym test page at bettertym.com/facebooktest/).
// Public and read-only: the posts are public anyway. The Page access token stays here on the
// server and never reaches the browser. Posts are cached for 5 minutes and the Page's name and
// picture for 30, which keeps a small Page well inside Facebook's daily limit on reads.
//
// Each post comes with its like (reaction), comment and share counts. Only counts: never who
// commented or what they wrote, so nobody's name ends up on a website without asking them.
//
// Page tokens need pages_show_list + pages_read_engagement; add pages_read_user_content for like,
// comment and share counts.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const GRAPH = "https://graph.facebook.com/v25.0";
const ENV_TOKEN = Deno.env.get("FB_PAGE_TOKEN") ?? "";
const TOKEN_CACHE_MS = 5 * 60 * 1000;
const NONE_CACHE_MS = 30 * 1000; // "not connected" is remembered briefly, so a new connection shows up fast
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CACHE_MS = 5 * 60 * 1000;
const PAGE_CACHE_MS = 30 * 60 * 1000;
const MAX_POSTS = 12;

const BASE_FIELDS =
  "id,message,story,created_time,permalink_url,full_picture," +
  "attachments{media_type,type,title,description,media,subattachments.limit(20){media_type}}";
// Counts, from most to least. Facebook asks for pages_read_user_content before it gives any of them;
// the feed uses the first set the token is allowed to read, and shows posts without counts otherwise.
const REACTIONS = "reactions.summary(total_count).limit(0)";
const COMMENTS = "comments.summary(total_count).limit(0)";
type Have = { likes: boolean; comments: boolean; shares: boolean };
const ATTEMPTS: { fields: string; have: Have }[] = [
  { fields: `${BASE_FIELDS},shares,${REACTIONS},${COMMENTS}`, have: { likes: true, comments: true, shares: true } },
  { fields: `${BASE_FIELDS},shares,${REACTIONS}`, have: { likes: true, comments: false, shares: true } },
  { fields: BASE_FIELDS, have: { likes: false, comments: false, shares: false } },
];
const firstAttempt = new Map<string, number>(); // per Page: what worked, so a missing permission doesn't cost a failed call every time

type Post = {
  id: string;
  text: string;
  date: string;
  link: string;
  image: string | null;
  kind: string; // photo, video, link, status...
  photos: number; // how many photos in an album post (1 for a single photo)
  likes: number | null; // null when Facebook didn't give counts
  comments: number | null;
  shares: number | null;
};
type Feed = { page: { name: string; link: string; picture: string | null }; posts: Post[]; counts: Have; fetched_at: string };

// Posts and Page details are kept per site and token ("" = the FB_PAGE_TOKEN test Page), so
// connecting a different Page shows the new one as soon as its token is read.
const cache = new Map<string, { at: number; limit: number; body: Feed }>();
const pageCache = new Map<string, { at: number; page: Record<string, any> }>();
// A Page's public ID (the one in facebook.com/profile.php?id=...), looked up once a day. Facebook's
// API hands back links built on an internal ID that the Facebook app can't open ("This isn't
// available") and a Page link that asks visitors to log in; links built on the public ID open for everyone.
const PUBLIC_ID_MS = 24 * 60 * 60 * 1000;
const RETRY_ID_MS = 60 * 60 * 1000;
const publicIds = new Map<string, { at: number; id: string | null }>();
async function publicIdFor(pageId: string, postNum: string): Promise<string | null> {
  const hit = publicIds.get(pageId);
  if (hit && Date.now() - hit.at < (hit.id ? PUBLIC_ID_MS : RETRY_ID_MS)) return hit.id;
  let id: string | null = null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    // facebook.com/<page id>/posts/<post> redirects to the post's public address, which carries the public ID.
    const r = await fetch(`https://www.facebook.com/${pageId}/posts/${postNum}`, {
      redirect: "manual", signal: ctl.signal,
      // A plain client name: Facebook answers browsers with the page itself, and other clients with the redirect.
      headers: { "User-Agent": "BetterTymFeed/1.0 (+https://bettertym.com)" },
    });
    const m = (r.headers.get("location") ?? "").match(/^https:\/\/(?:www\.)?facebook\.com\/(\d{6,20})\/posts\//);
    if (m && m[1] !== pageId) id = m[1];
    await r.body?.cancel();
  } catch { /* keep the fallback */ } finally {
    clearTimeout(timer);
  }
  publicIds.set(pageId, { at: Date.now(), id });
  return id;
}
const VANITY = /^https:\/\/(?:www\.)?facebook\.com\/(?!profile\.php|people\/|\d+\/|\d+$)[A-Za-z0-9.]+(\/|$)/;
// A post's link: a vanity address (facebook.com/bettertym/posts/...) as Facebook gives it, otherwise
// built on the public ID (or the Page's own ID, which redirects on the web).
function postLink(p: Record<string, any>, publicId: string | null) {
  const permalink = typeof p.permalink_url === "string" ? p.permalink_url : "";
  if (VANITY.test(permalink)) return permalink;
  const [pageId, num] = String(p.id ?? "").split("_");
  if (pageId && num) return `https://www.facebook.com/${publicId ?? pageId}/posts/${num}`;
  return permalink || `https://www.facebook.com/${p.id}`;
}
const tokenCache = new Map<string, { at: number; token: string | null }>();

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept",
  "Content-Type": "application/json",
};
const reply = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });

async function graph(token: string, path: string, params: Record<string, string>) {
  const url = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    // The token goes in a header, so it never shows up in a logged URL.
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.error) {
      const e = data.error ?? {};
      throw Object.assign(new Error(e.message ?? `Facebook answered ${r.status}`), { code: e.code, sub: e.error_subcode });
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// Facebook's automatic posts about a new profile picture or cover photo don't belong in a website feed.
const SKIP_TYPES = new Set(["profile_media", "cover_photo"]);
const SKIP_STORY = /updated (their|his|her|its) (profile picture|cover photo)/i;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function toPost(p: Record<string, any>, have: Have, publicId: string | null = null): Post | null {
  const att = p.attachments?.data?.[0] ?? {};
  if (SKIP_TYPES.has(String(att.type ?? "")) || SKIP_STORY.test(String(p.story ?? ""))) return null;
  const text = String(p.message ?? att.description ?? att.title ?? "").trim();
  const image = p.full_picture ?? att.media?.image?.src ?? null;
  if (!text && !image) return null; // nothing worth showing
  const subs = att.subattachments?.data ?? [];
  const type = String(att.type ?? "");
  const kind = /video/.test(type) || att.media_type === "video" ? "video"
    : String(att.media_type ?? (type || (image ? "photo" : "status"))).toLowerCase();
  return {
    id: String(p.id),
    text: text.slice(0, 5000),
    date: String(p.created_time ?? ""),
    link: postLink(p, publicId),
    image,
    kind,
    photos: subs.length || (image ? 1 : 0),
    likes: have.likes ? num(p.reactions?.summary?.total_count) ?? 0 : null,
    comments: have.comments ? num(p.comments?.summary?.total_count) ?? 0 : null,
    shares: have.shares ? num(p.shares?.count) ?? 0 : null,
  };
}

async function loadPosts(key: string, token: string, limit: number) {
  const n = String(limit + 4); // a few extra, since some posts are skipped
  for (let i = firstAttempt.get(key) ?? 0; i < ATTEMPTS.length; i++) {
    try {
      const r = await graph(token, "me/posts", { fields: ATTEMPTS[i].fields, limit: n });
      firstAttempt.set(key, i);
      return { data: r.data ?? [], have: ATTEMPTS[i].have };
    } catch (e) {
      // Only a missing permission moves on to fewer counts; anything else is a real failure.
      const code = (e as { code?: number }).code;
      if ((code !== 10 && code !== 200 && code !== 100) || i === ATTEMPTS.length - 1) throw e;
      console.error("facebook feed: fewer counts:", code, (e as Error).message);
    }
  }
  throw new Error("unreachable");
}

async function load(key: string, token: string, limit: number): Promise<Feed> {
  const pc = pageCache.get(key);
  const fresh = pc && Date.now() - pc.at < PAGE_CACHE_MS;
  const [page, posts] = await Promise.all([
    fresh ? pc!.page : graph(token, "me", { fields: "id,name,link,picture.type(large){url}" }),
    loadPosts(key, token, limit),
  ]);
  if (!fresh) pageCache.set(key, { at: Date.now(), page });
  const first = String(posts.data[0]?.id ?? "").split("_");
  const pageId = first[0] || String(page.id ?? ""); // posts carry the Page ID their links are built on
  const publicId = pageId && first[1] ? await publicIdFor(pageId, first[1]) : (publicIds.get(pageId)?.id ?? null);
  const graphLink = typeof page.link === "string" ? page.link : "";
  return {
    page: {
      name: String(page.name ?? "Better Tym"),
      link: VANITY.test(graphLink) ? graphLink : `https://www.facebook.com/profile.php?id=${publicId ?? page.id}`,
      picture: page.picture?.data?.url ?? null,
    },
    posts: posts.data.map((p: Record<string, any>) => toPost(p, posts.have, publicId)).filter(Boolean).slice(0, limit) as Post[],
    counts: posts.have,
    fetched_at: new Date().toISOString(),
  };
}

// A connected site's Page token, from Vault (cached a few minutes; "none" for 30 seconds).
async function tokenFor(site: string): Promise<string | null> {
  const hit = tokenCache.get(site);
  if (hit && Date.now() - hit.at < (hit.token ? TOKEN_CACHE_MS : NONE_CACHE_MS)) return hit.token;
  const { data, error } = await db.rpc("facebook_token", { p_site: site });
  if (error) throw new Error(error.message);
  const token = (data as { token: string }[] | null)?.[0]?.token ?? null;
  tokenCache.set(site, { at: Date.now(), token });
  return token;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  if (req.method !== "GET") return reply({ error: "method", message: "Use GET." }, 405);
  const q = new URL(req.url).searchParams;
  const site = (q.get("site") ?? "").toLowerCase();
  const asked = Number(q.get("limit") ?? 6);
  const limit = Math.min(MAX_POSTS, Math.max(1, Number.isFinite(asked) ? Math.round(asked) : 6));

  let token = ENV_TOKEN;
  if (site) {
    if (!SLUG.test(site)) return reply({ error: "not_connected", message: "No Facebook Page is connected for this site." }, 404);
    try { token = (await tokenFor(site)) ?? ""; }
    catch (e) { console.error("facebook feed: token lookup:", (e as Error).message); return reply({ error: "facebook", message: "The feed isn't available right now. Try again in a minute." }, 502); }
    if (!token) return reply({ error: "not_connected", message: "No Facebook Page is connected for this site." }, 404);
  } else if (!token) {
    return reply({ error: "not_configured", message: "The Facebook Page isn't connected yet. Add the FB_PAGE_TOKEN secret in Supabase." }, 503);
  }

  const key = `${site}|${token.slice(-16)}`;
  const hit = cache.get(key);
  if (hit && hit.limit >= limit && Date.now() - hit.at < CACHE_MS) {
    return reply({ ...hit.body, posts: hit.body.posts.slice(0, limit) }, 200, { "Cache-Control": "public, max-age=300" });
  }
  try {
    const body = await load(key, token, limit);
    cache.set(key, { at: Date.now(), limit, body });
    return reply(body, 200, { "Cache-Control": "public, max-age=300" });
  } catch (e) {
    const err = e as { message?: string; code?: number };
    // 190 = the token expired or was revoked; 10/200 = a missing permission.
    const reason = err.code === 190 ? "token" : err.code === 10 || err.code === 200 ? "permission" : "facebook";
    const message = reason === "token"
      ? (site ? "The Facebook connection needs to be redone. The site's owner can reconnect it in the Better Tym portal."
              : "The Facebook token has expired or was turned off. Make a new Page token and replace FB_PAGE_TOKEN.")
      : reason === "permission"
      ? "The Facebook connection is missing a permission. Reconnect it to grant it."
      : "Facebook didn't answer. Try again in a minute.";
    console.error("facebook feed:", site || "(test page)", err.code, err.message);
    if (reason === "token") tokenCache.delete(site);
    if (hit) return reply({ ...hit.body, posts: hit.body.posts.slice(0, limit), stale: true }, 200); // the last good copy beats nothing
    return reply({ error: reason, message }, 502);
  }
});
