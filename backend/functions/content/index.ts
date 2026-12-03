// Better Tym Portal content service.
// Reads a site's words (content/home.yml), its editable-field list (content/fields.yml)
// and its design (templates/home.html) from GitHub, and writes edits back as one commit
// per publish. Every limit in fields.yml is enforced here, whatever the browser sends.
import { createClient } from "npm:@supabase/supabase-js@2";
import { parse, parseDocument } from "npm:yaml@2.6.1";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SB_SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GITHUB_TOKEN = Deno.env.get("GITHUB_TOKEN") ?? "";
const admin = createClient(SB_URL, SB_SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const ORIGINS = ["https://bettertym.com", "https://www.bettertym.com", "https://app.bettertym.com"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ---------- plumbing ----------
function headers(origin: string) {
  const h: Record<string, string> = { "Content-Type": "application/json", "Vary": "Origin" };
  if (ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "content-type, authorization, apikey, x-client-info";
  }
  return h;
}

async function gh(path: string, init: RequestInit = {}) {
  const h: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "bettertym-portal",
  };
  if (GITHUB_TOKEN) h.Authorization = `Bearer ${GITHUB_TOKEN}`;
  if (init.body) h["Content-Type"] = "application/json";
  const r = await fetch(`https://api.github.com${path}`, { ...init, headers: h });
  if (!r.ok) {
    const body = await r.text();
    if (r.status === 422 && path.includes("/git/refs/")) throw new HttpError(409, "Someone else published a change a moment ago. Reload to see it, then try again.");
    throw new HttpError(502, `GitHub said ${r.status}: ${body.slice(0, 160)}`);
  }
  return r.status === 204 ? null : r.json();
}

function fromB64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

async function getFile(repo: string, path: string, ref: string) {
  const j = await gh(`/repos/${repo}/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`);
  return { text: new TextDecoder().decode(fromB64(j.content)), sha: j.sha as string };
}

// ---------- paths like "who.cards.1.flag" ----------
const keysOf = (path: string) => path.split(".").map((k) => (/^\d+$/.test(k) ? Number(k) : k));
function getIn(obj: unknown, keys: (string | number)[]): unknown {
  let cur: any = obj;
  for (const k of keys) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[k];
  }
  return cur;
}
function setIn(obj: any, keys: (string | number)[], value: unknown) {
  let cur = obj;
  keys.slice(0, -1).forEach((k, i) => {
    if (cur[k] == null) cur[k] = typeof keys[i + 1] === "number" ? [] : {};
    cur = cur[k];
  });
  cur[keys[keys.length - 1]] = value;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---------- limits ----------
type Field = {
  path: string; label: string; type?: string; max?: number; pattern?: string; pattern_help?: string;
  optional?: boolean; min_items?: number; max_items?: number; fixed?: boolean; links?: boolean;
  item?: Field[]; key?: string; image?: { file: string; width: number; height: number; format: string };
};

function cleanText(v: unknown, f: Field, label: string): string {
  if (typeof v !== "string") throw new HttpError(400, `${label}: add some words.`);
  const s = v.replace(CONTROL, "").replace(/\s*\n\s*/g, " ").trim();
  if (!s && !f.optional) throw new HttpError(400, `${label} can't be empty.`);
  const len = [...s].length;
  if (f.max && len > f.max) throw new HttpError(400, `${label} is ${len} characters. The limit is ${f.max}.`);
  if (s && f.pattern && !new RegExp(f.pattern).test(s)) throw new HttpError(400, `${label}: ${f.pattern_help ?? "that format won't work here"}.`);
  if (s && f.type === "email" && !EMAIL_RE.test(s)) throw new HttpError(400, `${label}: that email address doesn't look right.`);
  return s;
}

function countOk(f: Field, n: number, current: unknown[], label: string) {
  if (f.fixed && n !== current.length) throw new HttpError(400, `${label} must keep ${current.length} entries.`);
  if (!f.fixed && f.min_items != null && n < f.min_items) throw new HttpError(400, `${label} needs at least ${f.min_items}.`);
  if (!f.fixed && f.max_items != null && n > f.max_items) throw new HttpError(400, `${label} can have at most ${f.max_items}.`);
}

function applyField(f: Field, submitted: unknown, current: unknown, out: unknown) {
  const keys = keysOf(f.path);
  const val = getIn(submitted, keys);
  const cur = getIn(current, keys);
  const t = f.type ?? "text";
  if (t === "image") return;
  if (t === "list") {
    if (!Array.isArray(val)) throw new HttpError(400, `${f.label}: expected a list.`);
    countOk(f, val.length, Array.isArray(cur) ? cur : [], f.label);
    setIn(out, keys, val.map((x, i) => cleanText(x, f, `${f.label}, line ${i + 1}`)));
  } else if (t === "items") {
    if (!Array.isArray(val)) throw new HttpError(400, `${f.label}: expected a list.`);
    const curArr = Array.isArray(cur) ? cur : [];
    countOk(f, val.length, curArr, f.label);
    setIn(out, keys, val.map((item, i) => {
      if (!item || typeof item !== "object") throw new HttpError(400, `${f.label} ${i + 1}: expected an entry.`);
      // Keep keys the portal doesn't edit (like a badge) from the saved version
      const base = curArr[i] && typeof curArr[i] === "object" ? structuredClone(curArr[i]) : {};
      for (const sub of f.item ?? []) {
        base[sub.key!] = cleanText((item as any)[sub.key!], sub, `${f.label} ${i + 1}, ${sub.label}`);
      }
      return base;
    }));
  } else {
    setIn(out, keys, cleanText(val, f, f.label));
  }
}

function pngSize(b: Uint8Array) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || !sig.every((x, i) => b[i] === x)) return null;
  const v = new DataView(b.buffer, b.byteOffset);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

// ---------- the site's files ----------
async function loadSite(site: any) {
  const [content, fields, template] = await Promise.all([
    getFile(site.repo, site.content_path, site.branch),
    getFile(site.repo, site.fields_path, site.branch),
    getFile(site.repo, site.template_path, site.branch),
  ]);
  return { content, fields, template, data: parse(content.text, { version: "1.1" }), schema: parse(fields.text) };
}

function allFields(schema: any): Field[] {
  return (schema.sections ?? []).flatMap((s: any) => s.fields ?? []);
}

async function commitFiles(site: any, files: { path: string; content: string; encoding: "utf-8" | "base64" }[], message: string) {
  const repo = site.repo;
  const ref = await gh(`/repos/${repo}/git/ref/heads/${encodeURIComponent(site.branch)}`);
  const head = await gh(`/repos/${repo}/git/commits/${ref.object.sha}`);
  const tree = [];
  const blobs: Record<string, string> = {};
  for (const f of files) {
    const blob = await gh(`/repos/${repo}/git/blobs`, { method: "POST", body: JSON.stringify({ content: f.content, encoding: f.encoding }) });
    blobs[f.path] = blob.sha;
    tree.push({ path: f.path, mode: "100644", type: "blob", sha: blob.sha });
  }
  const newTree = await gh(`/repos/${repo}/git/trees`, { method: "POST", body: JSON.stringify({ base_tree: head.tree.sha, tree }) });
  const commit = await gh(`/repos/${repo}/git/commits`, { method: "POST", body: JSON.stringify({ message, tree: newTree.sha, parents: [ref.object.sha] }) });
  await gh(`/repos/${repo}/git/refs/heads/${encodeURIComponent(site.branch)}`, { method: "PATCH", body: JSON.stringify({ sha: commit.sha, force: false }) });
  return { commit: commit.sha as string, blobs };
}

function liveImageUrl(site: any, file: string) {
  return new URL(file.replace(/^static\//, ""), site.live_url ?? "https://bettertym.com/").href;
}

// ---------- actions ----------
async function handle(action: string, body: any, site: any, access: string, user: { id: string; email: string }) {
  const canEdit = ["staff", "owner", "editor"].includes(access);

  if (action === "load") {
    const s = await loadSite(site);
    const images: Record<string, string> = {};
    for (const f of allFields(s.schema)) if (f.type === "image" && f.image) images[f.path] = liveImageUrl(site, f.image.file);
    return {
      site: { id: site.id, name: site.name, live_url: site.live_url },
      access, can_edit: canEdit, can_publish: canEdit && !!GITHUB_TOKEN,
      content: s.data, content_sha: s.content.sha, fields: s.schema, template: s.template.text, images,
    };
  }

  if (action === "history") {
    const commits = await gh(`/repos/${site.repo}/commits?sha=${encodeURIComponent(site.branch)}&path=${encodeURIComponent(site.content_path)}&per_page=20`);
    const shas = commits.map((c: any) => c.sha);
    const { data: pubs } = await admin.from("publishes").select("commit_sha, user_email, summary, kind").in("commit_sha", shas);
    const bySha = Object.fromEntries((pubs ?? []).map((p: any) => [p.commit_sha, p]));
    return {
      versions: commits.map((c: any, i: number) => ({
        commit: c.sha, date: c.commit.author.date, current: i === 0,
        summary: bySha[c.sha]?.summary ?? c.commit.message.split("\n")[0],
        by: bySha[c.sha]?.user_email ?? "Better Tym", kind: bySha[c.sha]?.kind ?? "edit",
      })),
    };
  }

  if (action === "status") {
    const r = await fetch(`${site.live_url}version.json?t=${Date.now()}`, { headers: { "Cache-Control": "no-cache" } });
    const j = r.ok ? await r.json() : {};
    return { live: !!body.commit && j.commit === body.commit, live_commit: j.commit ?? null };
  }

  if (!canEdit) throw new HttpError(403, "Your login can view this site but not change it.");

  if (action === "publish" || action === "check") {
    const s = await loadSite(site);
    if (body.base_sha && body.base_sha !== s.content.sha) {
      throw new HttpError(409, "Someone else published a change since you opened this page. Reload to see it, then make your edit again.");
    }
    const fields = allFields(s.schema);
    const out = structuredClone(s.data);
    for (const f of fields) applyField(f, body.content, s.data, out);

    // Only touch what changed, so the file keeps its comments and layout
    const doc = parseDocument(s.content.text, { version: "1.1" });
    const changed: string[] = [];
    for (const f of fields) {
      if ((f.type ?? "text") === "image") continue;
      const keys = keysOf(f.path);
      const next = getIn(out, keys);
      if (!same(next, getIn(s.data, keys))) {
        doc.setIn(keys, next);
        changed.push(f.label);
      }
    }
    const files: { path: string; content: string; encoding: "utf-8" | "base64" }[] = [];
    let yaml = s.content.text;
    if (changed.length) {
      yaml = doc.toString({ lineWidth: 0, indentSeq: false });
      const reread = parse(yaml, { version: "1.1" });
      for (const f of fields) {
        if ((f.type ?? "text") === "image") continue;
        if (!same(getIn(reread, keysOf(f.path)), getIn(out, keysOf(f.path)))) throw new HttpError(500, `Saving ${f.label} didn't read back the same. Nothing was published.`);
      }
      files.push({ path: site.content_path, content: yaml, encoding: "utf-8" });
    }

    for (const [path, dataUrl] of Object.entries(body.images ?? {})) {
      const f = fields.find((x) => x.path === path && x.type === "image");
      if (!f?.image) throw new HttpError(400, "That photo slot doesn't exist.");
      const m = /^data:image\/png;base64,(.+)$/.exec(String(dataUrl));
      if (!m) throw new HttpError(400, `${f.label}: the photo must be a PNG.`);
      const bytes = fromB64(m[1]);
      if (bytes.length > MAX_IMAGE_BYTES) throw new HttpError(400, `${f.label}: the photo is too large.`);
      const size = pngSize(bytes);
      if (!size || size.width !== f.image.width || size.height !== f.image.height) {
        throw new HttpError(400, `${f.label}: the photo must be ${f.image.width} by ${f.image.height}.`);
      }
      files.push({ path: f.image.file, content: toB64(bytes), encoding: "base64" });
      changed.push(f.label);
    }

    if (action === "check") return { ok: true, changed, yaml: access === "staff" ? yaml : undefined };
    if (!files.length) throw new HttpError(400, "Nothing has changed yet.");
    if (!GITHUB_TOKEN) throw new HttpError(503, "Publishing isn't connected yet. Better Tym is setting it up.");

    const summary = String(body.summary ?? "").replace(CONTROL, "").trim().slice(0, 120) || `Updated ${changed.slice(0, 3).join(", ")}${changed.length > 3 ? " and more" : ""}`;
    const { commit, blobs } = await commitFiles(site, files, `${summary}\n\nPublished by ${user.email} from the Better Tym Portal.`);
    await admin.from("publishes").insert({ site_id: site.id, user_id: user.id, user_email: user.email, summary, commit_sha: commit, kind: "publish" });
    return { commit, content_sha: blobs[site.content_path] ?? s.content.sha, changed, summary };
  }

  if (action === "restore") {
    if (!GITHUB_TOKEN) throw new HttpError(503, "Publishing isn't connected yet. Better Tym is setting it up.");
    const current = await getFile(site.repo, site.content_path, site.branch);
    if (body.base_sha && body.base_sha !== current.sha) throw new HttpError(409, "Someone else published a change since you opened this page. Reload and try again.");
    if (!/^[0-9a-f]{40}$/.test(String(body.commit))) throw new HttpError(400, "Pick a version to restore.");
    const old = await getFile(site.repo, site.content_path, body.commit);
    if (old.text === current.text) throw new HttpError(400, "That version is already what's live.");
    parse(old.text, { version: "1.1" });
    const info = await gh(`/repos/${site.repo}/commits/${body.commit}`);
    const when = new Date(info.commit.author.date).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" });
    const summary = `Restored the version from ${when}`;
    const { commit, blobs } = await commitFiles(site, [{ path: site.content_path, content: old.text, encoding: "utf-8" }], `${summary}\n\nRestored by ${user.email} from the Better Tym Portal.`);
    await admin.from("publishes").insert({ site_id: site.id, user_id: user.id, user_email: user.email, summary, commit_sha: commit, kind: "restore" });
    return { commit, content_sha: blobs[site.content_path], summary };
  }

  throw new HttpError(400, "Unknown action.");
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(origin) });
  try {
    if (req.method !== "POST") throw new HttpError(405, "Use POST.");
    if (origin && !ORIGINS.includes(origin)) throw new HttpError(403, "Not allowed from here.");
    const auth = req.headers.get("authorization") ?? "";
    const jwt = auth.replace(/^Bearer\s+/i, "");
    const { data: u } = await admin.auth.getUser(jwt);
    if (!u?.user) throw new HttpError(401, "Please sign in again.");

    const body = await req.json().catch(() => ({}));
    const asUser = createClient(SB_URL, SB_ANON, { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false } });
    const { data: access } = await asUser.rpc("my_access", { p_site: body.site });
    if (!access) throw new HttpError(403, "You don't have access to that site.");
    const { data: site } = await admin.from("sites").select("*").eq("id", body.site).single();
    if (!site?.repo) throw new HttpError(404, "That site isn't set up for editing yet.");

    const result = await handle(String(body.action ?? ""), body, site, access, { id: u.user.id, email: u.user.email ?? "" });
    return new Response(JSON.stringify(result), { status: 200, headers: headers(origin) });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500) console.error("content error", e);
    const message = e instanceof HttpError ? e.message : "Something went wrong. Try again in a minute.";
    return new Response(JSON.stringify({ error: message }), { status, headers: headers(origin) });
  }
});
