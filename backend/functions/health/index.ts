// Better Tym health check. Runs every hour (scheduled in the database with pg_cron).
// Checks the shared form service, the portal and every client site, records the result,
// and emails Better Tym when something goes down or comes back. Each run also keeps the
// project active, so the free plan never pauses it.
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const db = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const ALERT_TO = Deno.env.get("HEALTH_ALERT_TO") ?? "dude@bettertym.com";
const FROM = "Better Tym Monitor <monitor@notify.bettertym.com>";
const PORTAL_URL = Deno.env.get("PORTAL_URL") ?? "https://bettertym.com/portal/";
const FORM_URL = `${SUPABASE_URL}/functions/v1/form`;

type Result = { key: string; label: string; url: string; ok: boolean; detail: string };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string, init: RequestInit = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(url, { redirect: "follow", ...init, signal: ctl.signal, headers: { "User-Agent": "BetterTymMonitor/1.0", ...(init.headers ?? {}) } });
    const text = init.method === "OPTIONS" ? "" : await r.text();
    return { status: r.status, text };
  } catch (e) {
    return { status: 0, text: e instanceof DOMException && e.name === "AbortError" ? "no answer within 15 seconds" : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

// A check fails only if it fails twice, 20 seconds apart, so a blip doesn't send an alert.
async function twice(check: () => Promise<string | null>): Promise<string | null> {
  const first = await check();
  if (!first) return null;
  await sleep(20000);
  return await check();
}

const siteProblem = (url: string) => async () => {
  const r = await get(url);
  if (r.status !== 200) return r.status ? `The site answered with error ${r.status}.` : `The site didn't answer (${r.text}).`;
  if (/<form[\s>]/i.test(r.text) && !r.text.includes("/functions/v1/form")) return "The site loads, but its contact form no longer sends to the portal.";
  return null;
};
const formProblem = async () => {
  const r = await get(FORM_URL, { method: "OPTIONS", headers: { Origin: "https://bettertym.com" } });
  return r.status === 204 || r.status === 200 ? null : `The form service answered ${r.status || r.text}.`;
};
const portalProblem = async () => {
  const r = await get(PORTAL_URL);
  if (r.status !== 200) return r.status ? `The portal answered with error ${r.status}.` : `The portal didn't answer (${r.text}).`;
  return r.text.includes("app.js") ? null : "The portal page loaded but looks broken.";
};

async function alert(r: Result) {
  if (!RESEND_API_KEY) return;
  const subject = r.ok ? `Back up: ${r.label}` : `Down: ${r.label}`;
  const when = new Date().toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" });
  const line = r.ok ? `${r.label} is working again.` : `${r.label} has a problem: ${r.detail}`;
  const text = `${line}\n\nChecked ${when} (Eastern).\n${r.url}\n\nThe health check runs every hour. You'll get one more email when this changes.`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#11151F;max-width:520px">
<p style="font-size:18px;font-weight:700;margin:0 0 8px;color:${r.ok ? "#147A43" : "#C2261D"}">${esc(subject)}</p>
<p>${esc(line)}</p><p style="color:#555">Checked ${esc(when)} (Eastern).<br><a href="${esc(r.url)}">${esc(r.url)}</a></p>
<p style="font-size:13px;color:#777">The health check runs every hour. You'll get one more email when this changes.</p></div>`;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [ALERT_TO], subject, text, html }),
  });
  if (!res.ok) console.error("alert email failed", res.status, await res.text());
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Use POST.", { status: 405 });
  const { data: go, error } = await db.rpc("health_begin");
  if (error) return Response.json({ error: error.message }, { status: 500 });
  if (!go) return Response.json({ skipped: "A check ran in the last 5 minutes." });

  const { data: sites } = await db.from("sites").select("slug, name, live_url").not("live_url", "is", null).order("name");
  const jobs: [string, string, string, () => Promise<string | null>][] = [
    ["form-service", "Form service", FORM_URL, formProblem],
    ["portal", "Better Tym Portal", PORTAL_URL, portalProblem],
    ...(sites ?? []).map((s) => [`site:${s.slug}`, `${s.name} (${new URL(s.live_url).host})`, s.live_url, siteProblem(s.live_url)] as [string, string, string, () => Promise<string | null>]),
  ];

  const results: Result[] = [];
  for (let i = 0; i < jobs.length; i += 8) {
    results.push(...await Promise.all(jobs.slice(i, i + 8).map(async ([key, label, url, check]) => {
      const problem = await twice(check);
      return { key, label, url, ok: !problem, detail: problem ?? "Working" };
    })));
  }

  for (const r of results) {
    const { data: before } = await db.rpc("health_record", { p_key: r.key, p_label: r.label, p_ok: r.ok, p_detail: r.detail });
    // Email when something changes, or the first time a check fails.
    if ((before === null && !r.ok) || (before !== null && before !== r.ok)) await alert(r);
  }
  return Response.json({ checked: results.length, down: results.filter((r) => !r.ok).map((r) => r.key) });
});
