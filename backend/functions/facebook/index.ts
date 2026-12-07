// Better Tym Facebook feed (test). Reads the newest posts from the Better Tym Facebook Page
// and returns them as plain JSON for the unlisted test page at bettertym.com/facebooktest/.
// Public and read-only: the posts are public anyway. The Page access token stays here on the
// server and never reaches the browser. Posts are cached for 5 minutes and the Page's name and
// picture for 30, which keeps a small Page well inside Facebook's daily limit on reads.
//
// Each post comes with its like (reaction), comment and share counts. Only counts: never who
// commented or what they wrote, so nobody's name ends up on a website without asking them.
//
// Secret: FB_PAGE_TOKEN, a long-lived Page access token (pages_show_list + pages_read_engagement;
// add pages_read_user_content for like, comment and share counts).

const GRAPH = "https://graph.facebook.com/v25.0";
const TOKEN = Deno.env.get("FB_PAGE_TOKEN") ?? "";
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
let firstAttempt = 0; // remembers what worked, so a missing permission doesn't cost a failed call every time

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

let cache: { at: number; limit: number; body: Feed } | null = null;
let pageCache: { at: number; page: Record<string, any> } | null = null;

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept",
  "Content-Type": "application/json",
};
const reply = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });

async function graph(path: string, params: Record<string, string>) {
  const url = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    // The token goes in a header, so it never shows up in a logged URL.
    const r = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: ctl.signal });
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

function toPost(p: Record<string, any>, have: Have): Post | null {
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
    link: String(p.permalink_url ?? `https://www.facebook.com/${p.id}`),
    image,
    kind,
    photos: subs.length || (image ? 1 : 0),
    likes: have.likes ? num(p.reactions?.summary?.total_count) ?? 0 : null,
    comments: have.comments ? num(p.comments?.summary?.total_count) ?? 0 : null,
    shares: have.shares ? num(p.shares?.count) ?? 0 : null,
  };
}

async function loadPosts(limit: number) {
  const n = String(limit + 4); // a few extra, since some posts are skipped
  for (let i = firstAttempt; i < ATTEMPTS.length; i++) {
    try {
      const r = await graph("me/posts", { fields: ATTEMPTS[i].fields, limit: n });
      firstAttempt = i;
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

async function load(limit: number): Promise<Feed> {
  const fresh = pageCache && Date.now() - pageCache.at < PAGE_CACHE_MS;
  const [page, posts] = await Promise.all([
    fresh ? pageCache!.page : graph("me", { fields: "id,name,link,picture.type(large){url}" }),
    loadPosts(limit),
  ]);
  if (!fresh) pageCache = { at: Date.now(), page };
  return {
    page: {
      name: String(page.name ?? "Better Tym"),
      link: String(page.link ?? `https://www.facebook.com/profile.php?id=${page.id}`),
      picture: page.picture?.data?.url ?? null,
    },
    posts: posts.data.map((p: Record<string, any>) => toPost(p, posts.have)).filter(Boolean).slice(0, limit) as Post[],
    counts: posts.have,
    fetched_at: new Date().toISOString(),
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  if (req.method !== "GET") return reply({ error: "method", message: "Use GET." }, 405);
  if (!TOKEN) {
    return reply({ error: "not_configured", message: "The Facebook Page isn't connected yet. Add the FB_PAGE_TOKEN secret in Supabase." }, 503);
  }
  const asked = Number(new URL(req.url).searchParams.get("limit") ?? 6);
  const limit = Math.min(MAX_POSTS, Math.max(1, Number.isFinite(asked) ? Math.round(asked) : 6));

  if (cache && cache.limit >= limit && Date.now() - cache.at < CACHE_MS) {
    return reply({ ...cache.body, posts: cache.body.posts.slice(0, limit) }, 200, { "Cache-Control": "public, max-age=300" });
  }
  try {
    const body = await load(limit);
    cache = { at: Date.now(), limit, body };
    return reply(body, 200, { "Cache-Control": "public, max-age=300" });
  } catch (e) {
    const err = e as { message?: string; code?: number };
    // 190 = the token expired or was revoked; 10/200 = a missing permission.
    const reason = err.code === 190 ? "token" : err.code === 10 || err.code === 200 ? "permission" : "facebook";
    const message = reason === "token"
      ? "The Facebook token has expired or was turned off. Make a new Page token and replace FB_PAGE_TOKEN."
      : reason === "permission"
      ? "The Facebook token is missing a permission. It needs pages_show_list and pages_read_engagement."
      : "Facebook didn't answer. Try again in a minute.";
    console.error("facebook feed:", err.code, err.message);
    if (cache) return reply({ ...cache.body, stale: true }, 200); // show the last good copy rather than nothing
    return reply({ error: reason, message }, 502);
  }
});
