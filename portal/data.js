// Better Tym Portal: reading customer lists people bring in, and writing the ones they take out.
// Reads CSV/TSV/text (any delimiter, UTF-8, UTF-16 or Windows text), Excel .xlsx and contact
// cards (.vcf), matches each column to a customer field by its name AND by what's in it, and
// writes Excel (.xlsx) and CSV files. Plain JavaScript, no libraries, no network.

// ---------- fields people's columns can go to ----------
export const FIELDS = [
  ["name", "Name"],
  ["first", "First name"],
  ["middle", "Middle name"],
  ["last", "Last name"],
  ["email", "Email"],
  ["phone", "Phone"],
  ["status", "Status"],
  ["tags", "Tags"],
  ["follow_up", "Follow up on"],
  ["added", "Customer since"],
  ["notes", "Notes"],
  ["extra", "Keep in notes"],
  ["skip", "Don't import"],
];
export const fieldName = (k) => (FIELDS.find(([f]) => f === k) || [k, k])[1];
const SINGLE = new Set(["name", "first", "middle", "last", "email", "phone", "status", "follow_up", "added"]);

// How each field is usually labelled. Matching ignores case, spaces, punctuation and accents.
const SYNONYMS = {
  name: ["name", "full name", "contact", "contact name", "customer", "customer name", "client", "client name", "display name", "person",
    "lead", "lead name", "patient", "patient name", "member", "member name", "your name", "names", "nombre", "guest", "guest name",
    "account name", "who", "owner name", "homeowner", "attendee"],
  first: ["first name", "first", "given name", "fname", "forename", "given", "first nm", "christian name", "nickname first"],
  middle: ["middle name", "middle", "additional name", "middle initial", "mi"],
  last: ["last name", "last", "surname", "family name", "lname", "last nm", "family"],
  email: ["email", "e mail", "email address", "e mail address", "mail", "primary email", "email 1", "e mail 1 value", "email 1 value",
    "email value", "work email", "home email", "personal email", "contact email", "emailaddress", "email addr", "correo", "e mail 1",
    "email id", "customer email", "client email", "your email", "primary e mail"],
  phone: ["phone", "phone number", "telephone", "tel", "mobile", "mobile phone", "cell", "cell phone", "cellphone", "primary phone",
    "home phone", "work phone", "business phone", "phone 1 value", "phone 1", "contact number", "number", "ph", "mobile number", "phone no",
    "tel no", "telephone number", "whatsapp", "sms", "text", "cell number", "phone value", "main phone", "primary phone number",
    "customer phone", "client phone", "your phone", "best number", "day phone"],
  status: ["status", "stage", "lead status", "lifecycle stage", "lifecycle", "deal stage", "pipeline stage", "customer status",
    "contact status", "client status", "lead stage", "funnel stage", "pipeline"],
  tags: ["tags", "tag", "labels", "label", "groups", "group", "group membership", "categories", "category", "segments", "segment",
    "lists", "list", "interests", "keywords", "audience", "audiences", "type", "customer type", "contact type", "client type"],
  follow_up: ["follow up", "follow up date", "followup", "followup date", "next follow up", "next contact", "next contact date",
    "next step date", "next action date", "reminder", "reminder date", "call back", "callback", "callback date", "due", "due date",
    "next touch", "next activity date", "follow up on", "next appointment", "follow up by"],
  added: ["created", "created at", "created date", "date created", "date added", "added", "added on", "customer since", "member since",
    "signup date", "sign up date", "joined", "first seen", "first visit", "creation date", "create date", "registered", "since",
    "subscribed", "date subscribed", "opt in time", "optin time", "first contact", "first contacted", "became a customer date", "client since"],
  notes: ["notes", "note", "comments", "comment", "description", "about", "memo", "remarks", "details", "background", "biography",
    "summary", "additional info", "additional information", "info", "observations", "message", "notes about"],
  // Columns that are bookkeeping in other systems, not worth keeping.
  skip: ["id", "uuid", "record id", "contact id", "customer id", "client id", "external id", "owner", "owner id", "contact owner",
    "created by", "modified", "last modified", "modified date", "date modified", "updated", "updated at", "last updated", "photo",
    "image", "avatar", "etag", "sync", "row", "index", "website messages", "messages", "last message", "last activity",
    "last activity date", "leid", "euid", "member rating", "optin ip", "confirm ip", "confirm time", "latitude", "longitude",
    "timezone", "gmtoff", "dstoff", "cc", "region", "notes count", "number of notes", "num notes", "last viewed", "last changed"],
};

const norm = (s) => String(s ?? "")
  .replace(/([a-z])([A-Z])/g, "$1 $2")
  .normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const NORM_SYN = Object.fromEntries(Object.entries(SYNONYMS).map(([k, list]) => [k, list.map(norm)]));

function bigrams(s) {
  const t = ` ${s} `;
  const out = new Map();
  for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); out.set(g, (out.get(g) || 0) + 1); }
  return out;
}
function similarity(a, b) {
  if (a === b) return 1;
  const x = bigrams(a), y = bigrams(b);
  let both = 0, total = 0;
  for (const [g, n] of x) { both += Math.min(n, y.get(g) || 0); total += n; }
  for (const n of y.values()) total += n;
  return total ? (2 * both) / total : 0;
}

// How well a column's name fits each field (0..1).
export function headerScores(header) {
  const h = norm(header);
  const out = {};
  if (!h) return out;
  const words = new Set(h.split(" "));
  for (const [field, list] of Object.entries(NORM_SYN)) {
    let best = 0;
    for (const syn of list) {
      if (syn === h) { best = 1; break; }
      const sw = syn.split(" ");
      // every word of the synonym appears in the header: "Primary Email Address" ⊇ "email address"
      if (sw.every((w) => words.has(w))) best = Math.max(best, sw.length > 1 ? 0.92 : (h.split(" ").length <= 3 ? 0.88 : 0.75));
      best = Math.max(best, similarity(h, syn) * 0.9);
    }
    out[field] = best;
  }
  // "Email 2", "Phone 3 - Value", "Other Phone": a second email or phone keeps in notes rather than replacing the first
  if (/\b(2|3|4|5|other|alternate|alt|secondary|fax|pager|assistant)\b/.test(h)) {
    for (const f of ["email", "phone"]) if (out[f]) out[f] *= 0.8;
  }
  // "Organization Name", "File As", "Pet Name": a name, but not the person's
  if (/\bname\b/.test(h) && /\b(organization|organisation|company|business|account|user|username|file|nick|nickname|phonetic|maiden|pet|dog|product|item|event|list|store|shop|brand|street|site|domain|project|job|middle|yomi)\b/.test(h)) {
    out.name = (out.name || 0) * 0.3;
  }
  // Email-marketing settings aren't how a customer is doing
  if (/\b(subscription|subscribed|marketing|newsletter|consent|opt|optin|unsubscribed|bounced)\b/.test(h) && !/\b(date|time|since|on)\b/.test(h)) {
    for (const f of Object.keys(out)) out[f] *= 0.5;
  }
  // Labels of other systems' multi-value columns ("Phone 1 - Type: Mobile") aren't data
  if (/\b(type|label)\b/.test(h) && /\b(phone|email|e mail|address)\b/.test(h)) { for (const f of Object.keys(out)) out[f] *= 0.5; out.skip = 0.9; }
  return out;
}

// ---------- reading values ----------
export const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
export function emailsIn(v) {
  const found = String(v ?? "").replace(/mailto:/gi, " ").match(/[^\s@<>(),;:"']+@[^\s@<>(),;:"']+\.[^\s@<>(),;:"']{2,}/g) || [];
  return [...new Set(found.map((e) => e.toLowerCase().replace(/[.]+$/, "")))].filter((e) => EMAIL_RE.test(e));
}
const PHONE_CHARS = /^[\d\s()+.\-–/]*(?:(?:x|ext\.?|extension|#)\s*\d{1,6})?$/i;
export function phoneInfo(v) {
  let s = String(v ?? "").trim();
  if (!s) return null;
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, ""); // a number that went through a spreadsheet: 3305550142.0
  if (/^\d(\.\d+)?e\+?\d+$/i.test(s)) return { damaged: true, raw: s }; // 3.30555E+09: Excel rounded it
  s = s.replace(/^tel:/i, "");
  const digits = s.replace(/\D/g, "");
  const core = s.replace(/(?:x|ext\.?|extension|#)\s*\d{1,6}$/i, "");
  const coreDigits = core.replace(/\D/g, "");
  if (!PHONE_CHARS.test(s) || coreDigits.length < 7 || coreDigits.length > 15) return null;
  let pretty = s.replace(/\s+/g, " ");
  if (/^\+?1?\d{10}$/.test(core.replace(/[^\d+]/g, "")) && !/[()\-.\s]/.test(core.trim())) {
    const ten = coreDigits.slice(-10);
    if (coreDigits.length === 10 || (coreDigits.length === 11 && coreDigits[0] === "1")) pretty = `${ten.slice(0, 3)}-${ten.slice(3, 6)}-${ten.slice(6)}${s.slice(core.length)}`;
  }
  return { phone: pretty.slice(0, 50), digits };
}
export function phonesIn(v) {
  const parts = String(v ?? "").split(/\s*(?::::|;|\||\n|,(?=\s*\+?\(?\d))\s*/).filter(Boolean);
  const out = [];
  for (const p of parts) { const i = phoneInfo(p); if (i && !i.damaged) out.push(i); }
  return out;
}

const MONTHS = Object.fromEntries(["jan january", "feb february", "mar march", "apr april", "may", "jun june", "jul july", "aug august",
  "sep sept september", "oct october", "nov november", "dec december"].flatMap((names, i) => names.split(" ").map((n) => [n, i + 1])));
const monthOf = (w) => MONTHS[String(w).toLowerCase().replace(/\.$/, "")] || 0;
const pad = (n) => String(n).padStart(2, "0");
const okDate = (y, m, d) => {
  if (y < 100) y += y < 50 ? 2000 : 1900;
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d > last ? null : `${y}-${pad(m)}-${pad(d)}`;
};
export const serialToDate = (n) => {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 864e5);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
// order: "mdy" (US, the default) or "dmy", decided per column
export function parseDate(v, order = "mdy") {
  const s = String(v ?? "").trim().replace(/\s+/g, " ");
  if (!s) return null;
  let m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s))) return okDate(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})(?: .*)?$/.exec(s))) return okDate(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})(?:,? .*)?$/.exec(s))) {
    const [a, b, y] = [+m[1], +m[2], +m[3]];
    return order === "dmy" ? okDate(y, b, a) : okDate(y, a, b);
  }
  // "Dec 4, 2026", "Friday, December 4th 2026"
  if ((m = /^(?:[a-z]+,? )?([a-z]{3,9}\.?) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})(?:,? .*)?$/i.exec(s)) && monthOf(m[1])) return okDate(+m[3], monthOf(m[1]), +m[2]);
  // "4 December 2026", "4th Dec, 2026"
  if ((m = /^(?:[a-z]+,? )?(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3,9}\.?),? (\d{4})(?:,? .*)?$/i.exec(s)) && monthOf(m[2])) return okDate(+m[3], monthOf(m[2]), +m[1]);
  // "4-Dec-2026", "Dec-04-26"
  if ((m = /^(\d{1,2})[-\s]([a-z]{3,9})[-\s](\d{2}|\d{4})$/i.exec(s)) && monthOf(m[2])) return okDate(+m[3], monthOf(m[2]), +m[1]);
  if ((m = /^([a-z]{3,9})[-\s](\d{1,2})[-\s](\d{2}|\d{4})$/i.exec(s)) && monthOf(m[1])) return okDate(+m[3], monthOf(m[1]), +m[2]);
  if (/^\d{5}(\.\d+)?$/.test(s) && +s > 20000 && +s < 80000) return serialToDate(+s); // a date Excel saved as a number
  return null;
}
export function dateOrder(values) {
  for (const v of values) {
    const m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-]\d{2,4}/.exec(String(v).trim());
    if (m && +m[1] > 12 && +m[2] <= 12) return "dmy";
  }
  return "mdy";
}

const STATUS_WORDS = {
  new: ["new", "lead", "new lead", "prospect", "open", "inquiry", "enquiry", "potential", "cold", "subscriber", "interested", "unknown",
    "fresh", "incoming", "not contacted", "uncontacted", "to contact"],
  contacted: ["contacted", "in progress", "working", "follow up", "following up", "attempted", "attempted to contact", "qualified",
    "quoted", "quote sent", "estimate sent", "proposal", "proposal sent", "negotiation", "pending", "engaged", "replied", "responded",
    "appointment set", "appointment scheduled", "scheduled", "warm", "hot", "opportunity", "called", "emailed", "left voicemail",
    "in discussion", "talking", "meeting booked", "consultation", "connected", "open deal"],
  customer: ["customer", "client", "won", "closed won", "active", "paid", "member", "purchased", "sold", "booked", "repeat",
    "regular", "current", "existing", "converted", "customer active", "active client", "active customer", "signed", "hired", "completed", "done"],
  not_a_fit: ["not a fit", "lost", "closed lost", "dead", "unqualified", "disqualified", "junk", "spam", "bad fit", "not interested",
    "cancelled", "canceled", "former", "churned", "do not contact", "dnc", "unsubscribed", "no", "declined", "inactive", "archived",
    "not a good fit", "wrong number", "no answer", "bad timing"],
};
const STATUS_MAP = new Map(Object.entries(STATUS_WORDS).flatMap(([k, list]) => list.map((w) => [norm(w), k])));
export const statusOf = (v) => STATUS_MAP.get(norm(v)) || null;

export function tagsIn(v) {
  return [...new Set(String(v ?? "").split(/\s*(?::::|[,;|\n])\s*/)
    .map((t) => t.replace(/^\*\s*/, "").replace(/^["']+|["']+$/g, "").trim())
    .filter((t) => t && !/^(my ?contacts|starred|imported on .*)$/i.test(t))
    .map((t) => t.slice(0, 30)))];
}

const looksName = (v) => /^[\p{L}][\p{L}'’.\- ]{0,60}$/u.test(String(v).trim()) && String(v).trim().split(/\s+/).length <= 5;
const looksOneWord = (v) => /^[\p{L}][\p{L}'’.\-]{0,30}$/u.test(String(v).trim());

// What a column's values look like (0..1 per field).
export function contentScores(values) {
  const vals = values.map((v) => String(v ?? "").trim()).filter(Boolean).slice(0, 300);
  const out = {};
  if (!vals.length) return { skip: 0.6, n: 0 };
  const rate = (fn) => vals.filter(fn).length / vals.length;
  const order = dateOrder(vals);
  const email = rate((v) => emailsIn(v).length > 0);
  const phone = rate((v) => phonesIn(v).length > 0 || phoneInfo(v)?.damaged);
  const date = rate((v) => parseDate(v, order) !== null);
  const status = rate((v) => statusOf(v) !== null);
  const name = rate(looksName);
  const word = rate(looksOneWord);
  const avgLen = vals.reduce((a, v) => a + v.length, 0) / vals.length;
  const listy = rate((v) => /[,;|]|:::/.test(v) && v.length < 200 && !emailsIn(v).length);
  const distinct = new Set(vals.map(norm)).size;
  out.email = email > 0.6 ? 0.7 + 0.3 * email : email * 0.5;
  out.phone = phone > 0.6 && date < 0.5 ? 0.65 + 0.3 * phone : phone * 0.4;
  out.follow_up = date > 0.7 ? 0.55 : 0;
  out.added = date > 0.7 ? 0.55 : 0;
  out.status = status > 0.6 && distinct <= 12 ? 0.6 + 0.3 * status : 0;
  out.name = name > 0.7 && word < 0.6 && avgLen < 40 ? 0.62 : 0;
  out.first = word > 0.8 && avgLen < 15 ? 0.45 : 0;
  out.last = out.first;
  out.tags = listy > 0.3 || (distinct <= Math.max(3, vals.length / 5) && avgLen < 25 && status < 0.6 && date < 0.5) ? 0.5 : 0;
  out.notes = avgLen > 40 && email < 0.2 ? 0.55 : 0;
  out.n = vals.length;
  out.dateOrder = order;
  return out;
}

// ---------- finding the table in a sheet ----------
function filled(row) { return row.filter((c) => String(c ?? "").trim()).length; }
export function findHeader(rows) {
  let best = -1, bestScore = 0;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const row = rows[i] || [];
    if (filled(row) < 1) continue;
    let hits = 0, dataish = 0;
    for (const c of row) {
      const s = String(c ?? "").trim();
      if (!s) continue;
      const sc = headerScores(s);
      if (Math.max(0, ...Object.values(sc)) >= 0.88) hits++;
      if (emailsIn(s).length || phoneInfo(s) || parseDate(s)) dataish++;
    }
    const score = hits * 2 - dataish * 3 + (filled(row) >= 2 ? 0.5 : 0);
    if (hits && score > bestScore) { best = i; bestScore = score; }
  }
  return best; // -1: no header row, every row is data
}
const colName = (i) => { let s = ""; i++; while (i) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };

// Looks at a sheet and suggests where each column goes.
export function analyze(rows, forceHeader = null) {
  rows = rows.filter((r) => r && filled(r));
  let headerAt = forceHeader === null ? findHeader(rows) : forceHeader ? 0 : -1;
  const width = Math.max(0, ...rows.slice(0, 500).map((r) => r.length));
  const header = headerAt >= 0 ? rows[headerAt] : [];
  const data = rows.slice(headerAt + 1);
  const columns = [];
  for (let c = 0; c < width; c++) {
    const values = data.map((r) => r[c]);
    const title = String(header[c] ?? "").trim() || `Column ${colName(c)}`;
    const hs = headerAt >= 0 ? headerScores(header[c]) : {};
    const cs = contentScores(values);
    const samples = [...new Set(values.map((v) => String(v ?? "").trim()).filter(Boolean))].slice(0, 3);
    const scores = {};
    for (const [f] of FIELDS) {
      if (f === "extra") continue;
      const h = hs[f] || 0, k = cs[f] || 0;
      let s = Math.max(h, k);
      if (h >= 0.75 && k >= 0.45) s = Math.min(1, s + 0.1); // the name and the values agree
      if (!cs.n) s *= 0.3; // an empty column shouldn't claim a field
      // "Last Visit", "Last Contacted": dates, phones or emails aren't names
      if (["name", "first", "middle", "last"].includes(f) && cs.n >= 1 && ((cs.follow_up || 0) > 0 || (cs.email || 0) > 0.5 || (cs.phone || 0) > 0.6)) s *= 0.3;
      // the name says one thing but the values clearly say otherwise
      if (h >= 0.75 && cs.n >= 5) {
        if (f === "email" && (cs.email || 0) < 0.25) s *= 0.4;
        if (f === "phone" && (cs.phone || 0) < 0.25) s *= 0.4;
        if ((f === "follow_up" || f === "added") && !(cs.follow_up > 0)) s *= 0.5;
      }
      scores[f] = s;
    }
    // A column of dates: its name says which kind ("Next call", "Created")
    if ((cs.follow_up || 0) > 0) {
      const t = norm(title);
      if (/\b(next|follow|followup|remind|reminder|callback|call|due|appointment|appt|visit by|contact by)\b/.test(t) && !/\b(last|previous|first)\b/.test(t)) scores.follow_up = Math.max(scores.follow_up, 0.86);
      else if (/\b(created|create|added|since|joined|signup|registered|first|start|opened|subscribed)\b/.test(t)) scores.added = Math.max(scores.added, 0.86);
    }
    columns.push({ index: c, title, samples, scores, hname: hs.name || 0, empty: !cs.n, dateOrder: cs.dateOrder || "mdy" });
  }
  // Each field takes its best column; strongest matches first.
  const pairs = [];
  for (const col of columns) for (const [f, s] of Object.entries(col.scores)) if (s >= 0.6) pairs.push([s, col, f]);
  pairs.sort((a, b) => b[0] - a[0]);
  const taken = new Set();
  for (const [s, col, f] of pairs) {
    if (col.field || (SINGLE.has(f) && taken.has(f))) continue;
    col.field = f; col.sure = s >= 0.85; col.score = s;
    if (SINGLE.has(f)) taken.add(f);
  }
  // Two dates with no clear names: the first is when they joined, the second the follow-up? Too risky; ask.
  for (const col of columns) {
    if (col.field) continue;
    col.field = col.empty ? "skip" : "extra";
    col.sure = col.empty || (col.scores.skip || 0) >= 0.85;
    if ((col.scores.skip || 0) >= 0.85) col.field = "skip";
    // A second email or phone column is kept in notes, and used when the main one is blank.
    if (col.field === "extra" && (col.scores.phone || 0) >= 0.6) col.alt = "phone";
    if (col.field === "extra" && (col.scores.email || 0) >= 0.6) col.alt = "email";
  }
  // "First name" and "Last name" columns beat a guessed "Name" column whose values are single words
  const nameCol = columns.find((c) => c.field === "name");
  const hasParts = columns.some((c) => c.field === "first") && columns.some((c) => c.field === "last");
  if (nameCol && hasParts && nameCol.hname < 0.95) { nameCol.field = "extra"; nameCol.sure = false; }
  return { headerAt, hasHeader: headerAt >= 0, columns, rows: data, total: data.length };
}

// ---------- turning rows into people ----------
// mapping: field per column index. Returns the people to save, problems to show, and counts.
export function buildPeople(analysis, mapping, today = new Date().toISOString().slice(0, 10)) {
  const cols = analysis.columns.map((c) => ({ ...c, field: mapping[c.index] ?? c.field }));
  const by = (f) => cols.filter((c) => c.field === f);
  const nameCols = by("name"), first = by("first")[0], middle = by("middle")[0], last = by("last")[0];
  const emailCols = by("email"), phoneCols = by("phone"), statusCol = by("status")[0];
  const tagCols = by("tags"), followCol = by("follow_up")[0], addedCol = by("added")[0];
  const noteCols = by("notes"), extraCols = by("extra");
  // "Last, First" in a single name column
  let flipNames = false;
  if (nameCols[0] && !first && !last) {
    const vals = analysis.rows.map((r) => String(r[nameCols[0].index] ?? "").trim()).filter(Boolean).slice(0, 200);
    flipNames = vals.length > 0 && vals.filter((v) => /^[^,]+,\s*[^,]+$/.test(v)).length / vals.length >= 0.6;
  }
  const people = [], problems = [];
  const offset = analysis.headerAt + 2; // spreadsheet row numbers, counting the header
  const cell = (r, c) => (c ? String(r[c.index] ?? "").trim() : "");
  analysis.rows.forEach((r, i) => {
    const rowNo = i + offset;
    const p = { name: "", email: "", phone: "", status: "", tags: [], follow_up_on: "", added_on: "", notes: [], _row: rowNo, _extra: [] };
    let name = nameCols.map((c) => cell(r, c)).find(Boolean) || "";
    if (flipNames && /^[^,]+,\s*[^,]+$/.test(name)) name = name.split(/,\s*/).reverse().join(" ");
    if (!name) name = [cell(r, first), cell(r, middle), cell(r, last)].filter(Boolean).join(" ");
    p.name = name.replace(/\s+/g, " ").slice(0, 200);
    const emails = emailCols.flatMap((c) => emailsIn(cell(r, c)));
    for (const c of emailCols) {
      const raw = cell(r, c);
      if (raw && !emailsIn(raw).length) problems.push({ row: rowNo, text: `“${raw.slice(0, 60)}” doesn't look like an email address, so it was left out.` });
    }
    p.email = emails[0] || "";
    if (emails.length > 1) p._extra.push(`Other email: ${emails.slice(1).join(", ")}`);
    const phones = [];
    for (const c of phoneCols) {
      const raw = cell(r, c);
      if (!raw) continue;
      const found = phonesIn(raw);
      if (found.length) phones.push(...found);
      else if (phoneInfo(raw)?.damaged) problems.push({ row: rowNo, text: `The phone number ${raw} was rounded off by Excel, so it was left out. Format that column as Text in Excel and export again to keep it.` });
      else problems.push({ row: rowNo, text: `“${raw.slice(0, 60)}” doesn't look like a phone number, so it was kept in notes.` }), p._extra.push(`${c.title}: ${raw}`);
    }
    p.phone = phones[0]?.phone || "";
    if (phones.length > 1) p._extra.push(`Other phone: ${phones.slice(1).map((x) => x.phone).join(", ")}`);
    if (statusCol) {
      const raw = cell(r, statusCol);
      p.status = statusOf(raw) || "";
      if (raw && !p.status) p.tags.push(raw.slice(0, 30));
    }
    for (const c of tagCols) p.tags.push(...tagsIn(cell(r, c)));
    if (followCol) {
      const raw = cell(r, followCol);
      p.follow_up_on = parseDate(raw, followCol.dateOrder) || "";
      if (raw && !p.follow_up_on) { problems.push({ row: rowNo, text: `“${raw.slice(0, 40)}” isn't a date we can read, so it was kept in notes.` }); p._extra.push(`${followCol.title}: ${raw}`); }
    }
    if (addedCol) {
      const raw = cell(r, addedCol);
      const d = parseDate(raw, addedCol.dateOrder);
      if (d && d <= today) p.added_on = d;
      else if (raw) p._extra.push(`${addedCol.title}: ${raw}`);
    }
    for (const c of noteCols) { const v = cell(r, c); if (v) p.notes.push(noteCols.length > 1 ? `${c.title}: ${v}` : v); }
    for (const c of extraCols) {
      const v = cell(r, c);
      if (!v) continue;
      if (c.alt === "phone" && !p.phone && phonesIn(v).length) { p.phone = phonesIn(v)[0].phone; continue; }
      if (c.alt === "email" && !p.email && emailsIn(v).length) { p.email = emailsIn(v)[0]; continue; }
      p._extra.push(`${c.title}: ${v}`);
    }
    p.tags = [...new Set(p.tags)].slice(0, 20);
    if (!p.name && !p.email && !p.phone) {
      if (filled(r)) problems.push({ row: rowNo, text: "No name, email or phone, so this row was skipped." });
      return;
    }
    people.push(p);
  });
  // The same person on two rows: combine them.
  const merged = [], byKey = new Map();
  let combined = 0;
  for (const p of people) {
    const keys = [p.email && `e:${p.email}`, p.phone && phoneKey(p.phone) && `p:${phoneKey(p.phone)}`].filter(Boolean);
    const hit = keys.map((k) => byKey.get(k)).find(Boolean);
    if (!hit) { merged.push(p); keys.forEach((k) => byKey.set(k, p)); continue; }
    combined++;
    for (const f of ["name", "email", "phone", "status", "follow_up_on", "added_on"]) if (!hit[f] && p[f]) hit[f] = p[f];
    hit.tags = [...new Set([...hit.tags, ...p.tags])].slice(0, 20);
    hit.notes.push(...p.notes);
    hit._extra.push(...p._extra);
    keys.forEach((k) => byKey.set(k, hit));
  }
  for (const p of merged) {
    if (p._extra.length) p.notes.push(`From the import:\n${[...new Set(p._extra)].join("\n")}`);
    p.notes = [...new Set(p.notes)].slice(0, 20).map((n) => n.slice(0, 5000));
  }
  return { people: merged, problems, combined, rows: analysis.rows.length };
}
export function phoneKey(p) {
  const d = String(p ?? "").replace(/\D/g, "");
  const k = d.length === 11 && d[0] === "1" ? d.slice(1) : d;
  return k.length >= 7 ? k : "";
}
// What the server needs for each person.
export const toRow = (p) => ({
  name: p.name || null, email: p.email || null, phone: p.phone || null, status: p.status || null,
  tags: p.tags, follow_up_on: p.follow_up_on || null, added_on: p.added_on || null, notes: p.notes,
});

// ---------- reading files ----------
export class FileProblem extends Error {}

export async function readFile(file) {
  const name = file.name || "file";
  const buf = new Uint8Array(await file.arrayBuffer());
  if (!buf.length) throw new FileProblem("That file is empty.");
  if (buf.length > 25 * 1024 * 1024) throw new FileProblem("That file is over 25 MB. Split it into smaller files, or save just the columns you need.");
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) {
    throw new FileProblem("That's an older Excel file (.xls). In Excel choose File → Save As → Excel Workbook (.xlsx), then bring that file in.");
  }
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const zip = readZip(buf);
    if (zip.has("xl/workbook.xml")) return { name, sheets: await readXlsx(zip) };
    if (zip.has("Index/Document.iwa") || [...zip.keys()].some((k) => k.startsWith("Index/"))) {
      throw new FileProblem("That's a Numbers file. In Numbers choose File → Export To → Excel or CSV, then bring that file in.");
    }
    if (zip.has("content.xml")) throw new FileProblem("That's an OpenDocument spreadsheet. Save it as .xlsx or .csv first, then bring that file in.");
    throw new FileProblem("That file is compressed (a .zip). Open it and bring in the spreadsheet inside.");
  }
  if (ext === "pdf" || (buf[0] === 0x25 && buf[1] === 0x50)) throw new FileProblem("PDFs can't be imported. Bring in the spreadsheet or CSV the list came from.");
  const text = decodeText(buf);
  if (/^\s*BEGIN:VCARD/i.test(text)) return { name, sheets: [{ name: "Contacts", rows: readVcf(text) }] };
  return { name, sheets: [{ name: name.replace(/\.[^.]+$/, ""), rows: readDelimited(text) }] };
}
export function readText(text, name = "Pasted list") {
  if (/^\s*BEGIN:VCARD/i.test(text)) return { name, sheets: [{ name, rows: readVcf(text) }] };
  return { name, sheets: [{ name, rows: readDelimited(text) }] };
}

export function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf.subarray(2));
  const start = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 3 : 0;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(start)); }
  catch { return new TextDecoder("windows-1252").decode(buf.subarray(start)); } // Excel on Windows saves CSV this way
}

export function detectDelimiter(text) {
  const lines = [];
  let inQ = false, cur = "";
  for (let i = 0; i < text.length && lines.length < 20; i++) {
    const ch = text[i];
    if (ch === '"') inQ = !inQ;
    if ((ch === "\n" || ch === "\r") && !inQ) { if (cur.trim()) lines.push(cur); cur = ""; continue; }
    if (!inQ) cur += ch === '"' ? "" : ch;
  }
  if (cur.trim()) lines.push(cur);
  let best = ",", bestScore = -1;
  for (const d of [",", "\t", ";", "|"]) {
    const counts = lines.map((l) => l.split(d).length - 1);
    if (!counts.length || !counts[0]) continue;
    const common = counts.filter((c) => c === counts[0]).length / counts.length;
    const score = common * 10 + Math.min(counts[0], 30) / 30;
    if (score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}
export function readDelimited(text, delim = detectDelimiter(text)) {
  const rows = [];
  let row = [], field = "", i = 0, inQ = false;
  text = text.replace(/^﻿/, "");
  while (i < text.length) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQ = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field.trim() === "") { inQ = true; field = ""; i++; continue; }
    if (ch === delim) { row.push(field); field = ""; i++; continue; }
    if (ch === "\r" || ch === "\n") {
      row.push(field); rows.push(row); row = []; field = "";
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += ch; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.map((r) => r.map((c) => c.trim()));
}

export function readVcf(text) {
  const lines = text.replace(/\r\n|\r/g, "\n").replace(/\n[ \t]/g, "").replace(/=\n/g, "").split("\n"); // unfold
  const header = ["Name", "First name", "Last name", "Email", "Phone", "Other phones", "Company", "Job title", "Address", "Birthday", "Tags", "Notes"];
  const rows = [header];
  let card = null;
  const decodeQP = (s) => { try { return decodeURIComponent(s.replace(/%/g, "%25").replace(/=([0-9A-F]{2})/gi, "%$1")); } catch { return s; } };
  const unesc = (s) => s.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
  for (const line of lines) {
    if (/^BEGIN:VCARD/i.test(line)) { card = { fn: "", first: "", last: "", emails: [], phones: [], org: "", title: "", adr: "", bday: "", cats: "", note: "" }; continue; }
    if (/^END:VCARD/i.test(line)) {
      if (card) {
        const cell = card.phones.find((p) => /cell|mobile|iphone/i.test(p.type)) || card.phones[0];
        rows.push([card.fn, card.first, card.last, card.emails[0] || "", cell?.value || "",
          card.phones.filter((p) => p !== cell).map((p) => p.value).join(", "), card.org, card.title, card.adr, card.bday, card.cats, card.note]);
      }
      card = null; continue;
    }
    if (!card) continue;
    const at = line.indexOf(":");
    if (at < 0) continue;
    const meta = line.slice(0, at), raw = line.slice(at + 1);
    const prop = meta.split(";")[0].replace(/^item\d+\./i, "").toUpperCase();
    const value = unesc(/QUOTED-PRINTABLE/i.test(meta) ? decodeQP(raw) : raw).trim();
    const type = (meta.match(/TYPE=([^;:]+)/gi) || []).join(",");
    if (prop === "FN") card.fn = value;
    else if (prop === "N") { const [ln, fn] = value.split(";"); card.last = ln || ""; card.first = fn || ""; }
    else if (prop === "EMAIL" && value) card.emails.push(value);
    else if (prop === "TEL" && value) card.phones.push({ value: value.replace(/^tel:/i, ""), type });
    else if (prop === "ORG") card.org = value.replace(/;+$/, "").replace(/;/g, ", ");
    else if (prop === "TITLE") card.title = value;
    else if (prop === "ADR") card.adr = value.split(";").filter(Boolean).join(", ");
    else if (prop === "BDAY") card.bday = value;
    else if (prop === "CATEGORIES") card.cats = value;
    else if (prop === "NOTE") card.note = value;
  }
  return rows;
}

// ---------- zip (for .xlsx) ----------
const u16 = (b, i) => b[i] | (b[i + 1] << 8);
const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (u32(buf, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new FileProblem("That file looks damaged. Open it in Excel and save it again.");
  const count = u16(buf, eocd + 10);
  let p = u32(buf, eocd + 16);
  const files = new Map();
  for (let n = 0; n < count && u32(buf, p) === 0x02014b50; n++) {
    const method = u16(buf, p + 10), size = u32(buf, p + 20), nameLen = u16(buf, p + 28), extraLen = u16(buf, p + 30), commentLen = u16(buf, p + 32);
    const local = u32(buf, p + 42);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    files.set(name, { method, size, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  files.read = async (name) => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.local + 30 + u16(buf, f.local + 26) + u16(buf, f.local + 28);
    const data = buf.subarray(start, start + f.size);
    if (f.method === 0) return new TextDecoder().decode(data);
    if (f.method !== 8) throw new FileProblem("That Excel file uses compression we can't read. Save it again from Excel or Google Sheets.");
    if (typeof DecompressionStream === "undefined") throw new FileProblem("This browser can't open Excel files. Save the sheet as CSV, or use Chrome, Edge or Safari.");
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new TextDecoder().decode(new Uint8Array(await new Response(stream).arrayBuffer()));
  };
  return files;
}

const xmlText = (s) => s.replace(/<[^>]+>/g, "").replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) =>
  e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    : { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()]);
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? xmlText(m[1]) : null; };
const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

async function readXlsx(zip) {
  const wb = await zip.read("xl/workbook.xml");
  const rels = (await zip.read("xl/_rels/workbook.xml.rels")) || "";
  const shared = [];
  const ss = await zip.read("xl/sharedStrings.xml");
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push([...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => xmlText(t[1])).join(""));
  // Which cell styles are dates
  const styles = (await zip.read("xl/styles.xml")) || "";
  const custom = new Map([...styles.matchAll(/<numFmt\s[^>]*>/g)].map((m) => [+attr(m[0], "numFmtId"), attr(m[0], "formatCode") || ""]));
  const xfs = (/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] || "").match(/<xf\s[^>]*>/g) || [];
  const dateStyle = xfs.map((x) => {
    const id = +(attr(x, "numFmtId") || 0);
    if (BUILTIN_DATES.has(id)) return true;
    const code = (custom.get(id) || "").replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
    return /[dy]/i.test(code) || (/m/i.test(code) && !/[hs]/i.test(code) && /[\/\-]/.test(code));
  });
  const relMap = new Map([...rels.matchAll(/<Relationship\s[^>]*>/g)].map((m) => [attr(m[0], "Id"), attr(m[0], "Target")]));
  const sheets = [];
  for (const m of (wb || "").matchAll(/<sheet\s[^>]*>/g)) {
    const name = attr(m[0], "name") || "Sheet";
    let target = relMap.get(attr(m[0], "r:id")) || "";
    target = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    const xml = await zip.read(target);
    if (!xml) continue;
    const rows = [];
    for (const r of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const rowIdx = (+(attr(`<row${r[1]}>`, "r")) || rows.length + 1) - 1;
      const row = [];
      for (const c of r[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const tag = `<c${c[1]}>`, inner = c[2] || "";
        const ref = attr(tag, "r");
        let col = row.length;
        if (ref) { col = 0; for (const ch of ref.replace(/\d+/g, "")) col = col * 26 + (ch.charCodeAt(0) - 64); col--; }
        const t = attr(tag, "t"), s = +(attr(tag, "s") || 0);
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        let value = "";
        if (t === "s") value = shared[+v] ?? "";
        else if (t === "inlineStr") value = [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => xmlText(x[1])).join("");
        else if (t === "b") value = v === "1" ? "TRUE" : "FALSE";
        else if (t === "str" || t === "e") value = v != null ? xmlText(v) : "";
        else if (v != null) {
          const num = +v;
          if (dateStyle[s] && num > 0 && num < 2958466) value = serialToDate(num);
          else value = Number.isInteger(num) ? String(num) : String(+num.toPrecision(15));
        }
        while (row.length < col) row.push("");
        row[col] = value.trim();
      }
      while (rows.length < rowIdx) rows.push([]);
      rows[rowIdx] = row;
    }
    sheets.push({ name, rows });
  }
  if (!sheets.length) throw new FileProblem("That Excel file has no sheets we can read.");
  // The sheet with the most rows first
  return sheets.filter((s) => s.rows.some((r) => r.length)).sort((a, b) => b.rows.length - a.rows.length);
}

// ---------- writing files ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function zipStore(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  const le = (n, bytes) => { const a = new Uint8Array(bytes); for (let i = 0; i < bytes; i++) a[i] = (n >>> (8 * i)) & 0xff; return a; };
  for (const [name, text] of files) {
    const data = enc.encode(text), nameB = enc.encode(name), crc = crc32(data);
    const head = [le(0x04034b50, 4), le(20, 2), le(0x0800, 2), le(0, 2), le(0, 2), le(0x21, 2), le(crc, 4), le(data.length, 4), le(data.length, 4), le(nameB.length, 2), le(0, 2), nameB];
    central.push([le(0x02014b50, 4), le(20, 2), le(20, 2), le(0x0800, 2), le(0, 2), le(0, 2), le(0x21, 2), le(crc, 4), le(data.length, 4), le(data.length, 4), le(nameB.length, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 4), le(offset, 4), nameB]);
    for (const p of [...head, data]) { parts.push(p); offset += p.length; }
  }
  let size = 0;
  for (const c of central) for (const p of c) { parts.push(p); size += p.length; }
  parts.push(le(0x06054b50, 4), le(0, 2), le(0, 2), le(files.length, 2), le(files.length, 2), le(size, 4), le(offset, 4), le(0, 2));
  return parts;
}
const xmlEsc = (s) => String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").slice(0, 32000);

// header: column names; rows: arrays of strings or numbers; widths: characters per column
export function toXlsx({ sheet = "Sheet1", header, rows, widths = [] }) {
  const ref = (c, r) => `${colName(c)}${r}`;
  const cellXml = (v, c, r, style) => typeof v === "number" && Number.isFinite(v)
    ? `<c r="${ref(c, r)}"${style}><v>${v}</v></c>`
    : `<c r="${ref(c, r)}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  const lines = [`<row r="1">${header.map((h, c) => cellXml(String(h), c, 1, ' s="1"')).join("")}</row>`];
  rows.forEach((row, i) => lines.push(`<row r="${i + 2}">${row.map((v, c) => (v === "" || v == null ? "" : cellXml(v, c, i + 2, ' s="2"'))).join("")}</row>`));
  const last = ref(Math.max(header.length - 1, 0), rows.length + 1);
  const cols = header.map((h, c) => `<col min="${c + 1}" max="${c + 1}" width="${Math.min(Math.max(widths[c] || String(h).length + 4, 8), 70)}" customWidth="1"/>`).join("");
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${lines.join("")}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`;
  const files = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc(sheet.replace(/[\\/?*[\]:]/g, " ").slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${xmlEsc(sheet.replace(/[\\/?*[\]:']/g, " ").slice(0, 31))}'!$A$1:$${colName(Math.max(header.length - 1, 0))}$${rows.length + 1}</definedName></definedNames></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFEFEF"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ["xl/worksheets/sheet1.xml", sheetXml],
  ];
  return new Blob(zipStore(files), { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

// CSV for other systems. Text a spreadsheet would run as a formula (it came from a public form) is defused.
export function csvCell(v) {
  let s = String(v ?? "");
  if (/^[=@\t\r]/.test(s) || (/^[+\-]/.test(s) && !/^[+\-]?[\d\s().\-]+$/.test(s))) s = `'${s}`;
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(header, rows) {
  const text = [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return new Blob(["﻿", text], { type: "text/csv;charset=utf-8" });
}
