# Better Tym Portal backend

Everything here runs on Supabase (project `better-tym-portal`, id `zrwveutuuikapjspmpoq`).
This folder is the saved copy, so the backend can be rebuilt or reviewed from GitHub.
It is not part of the website: `build.py` never copies it into `dist/`.

## Functions (Supabase Edge Functions, all with "Verify JWT" off; each checks access itself)

| Function | What it does | Secrets it reads |
|---|---|---|
| `form` | Every client site's contact form posts here. Spam checks (hidden field, optional Turnstile, 30-per-10-minutes flood limit), saves the lead and contact, emails the client (the site's main address plus anyone who turned on "New leads" emails, one email each), then asks `push` to alert the client's devices and `mail` to thank the visitor. | `RESEND_API_KEY`, optional `TURNSTILE_SECRET_KEY`, `ALERT_FROM_ADDRESS` |
| `login` | Emails an invited person a sign-in code and one-tap link (an invite email says who added them, to which site, and what they can do). Uninvited addresses get the same answer and no email. 5 codes per address per hour. | `RESEND_API_KEY`, optional `LOGIN_FROM_ADDRESS`, `PORTAL_URL` |
| `push` | Lead alerts on phones and computers (web push). Gives a signed-in device the public key, sends test alerts, and (called by `form` with the service key) alerts everyone on a site about a new lead, or (called by `mail`) one person whose timed follow-up is due. Its key pair is created once and kept in Supabase Vault. Clears devices that have unsubscribed. | none (keys live in Vault) |
| `health` | Hourly check of the form service, the portal and every client site. Records results for the Admin screen and emails Better Tym when something goes down or comes back. Runs at 7 minutes past every hour, scheduled in the database (pg_cron job `health-check`). | `RESEND_API_KEY`, optional `HEALTH_ALERT_TO` (defaults to dude@bettertym.com) |
| `mail` | Thank-you emails to people who fill in a client's form (from the client's own address; its domain must be verified in Resend; one per person per day, 100 per site per day, only a plain first name used). Opt-in reminder emails (follow-ups due, and a weekly summary) at the hour and day each person picks, in the client's time zone; and an alert when a follow-up given a time is due, to whoever set it (on their phone through `push`, or by email if they have no alerts on). Run every 5 minutes by the pg_cron job `reminders`. A signed "turn these off" link and one-click unsubscribe header. Staff test sends and personal samples. Emails Better Tym staff about every new "Ask Better Tym" request, once each (the database asks right after a request is saved; the `reminders` run sends any that were missed), with a reply-to of whoever asked and, for a Facebook request, the site's feed address. | `RESEND_API_KEY`, optional `LOGIN_FROM_ADDRESS`, `PORTAL_URL` |
| `content` | Loads a site's editable content for the portal, checks edits against `content/fields.yml`, publishes them to GitHub as one commit, lists and restores past versions. | `GITHUB_TOKEN` (fine-grained, Contents read and write on the site's repo) |
| `facebook` | Public, read-only Facebook feed for a website, as JSON: the newest posts of the Page a client connected in the portal (`?site=<slug>&limit=3`), or, with no `site`, the Better Tym test Page from `FB_PAGE_TOKEN` (used by the unlisted bettertym.com/facebooktest/). Text, date, link, image, album size, video flag, and like/comment/share counts when the token allows. Posts are cached 5 minutes per site, the Page name and picture 30. Skips automatic profile-picture and cover-photo posts. Links to posts and the Page use the Page's public ID (looked up once a day from facebook.com's own redirect), since the links Facebook's API returns don't open in the Facebook app or ask visitors to log in. Only counts, never commenters' names or words. Tokens stay on the server (connected Pages' in Vault) and go to Meta in a header. Graph API v25.0. An unknown or unconnected site gets 404 `not_connected`. | optional `FB_PAGE_TOKEN` (long-lived Page token for the test Page, with `pages_show_list`, `pages_read_engagement` and `pages_read_user_content`) |
| `facebook-connect` | Lets a site's owner (or Better Tym staff) connect the site's Facebook Page from Account → Facebook. `POST {action:"start", site}` checks the person and returns Facebook's sign-in link (Facebook Login for Business, signed 15-minute state). Facebook sends them back here (`GET ?code&state`): it swaps the code for a long-lived token, lists the Pages they run, keeps each Page token in Vault for 30 minutes, and sends them to the portal, where they pick the Page while signed in (`facebook_choose`). Page tokens from a long-lived sign-in don't expire. Until the app ID and secret are saved it answers 503 `not_configured` and the portal says it isn't switched on yet. Redirect URI to register at Meta: `https://zrwveutuuikapjspmpoq.supabase.co/functions/v1/facebook-connect`. | `FB_APP_ID`, `FB_APP_SECRET`; optional `FB_LOGIN_CONFIG_ID` (built in: 1743766724044637, the "Portal connect" Facebook Login for Business configuration), optional `PORTAL_URL` |
| `inbound` | Resend calls it when an email reaches the portal's receiving address. A Microsoft 365 mail flow rule Bccs every email Better Tym sends outside the company there; if one came from a @bettertym.com address and went to someone on a client's account (a team member, the site's lead email address, or whoever asked), that client's Waiting requests become Responded (`request_mark_responded`). Uses only the sender and recipient addresses; never fetches or reads the email. Checks Resend's (Svix) signature, 5-minute window. | `RESEND_WEBHOOK_SECRET` (the webhook's signing secret from Resend) |
| `stats` | Website stats collector for `bettertym.com/stats.js` (on each client site). Takes page views, where a visit came from (Facebook, Google, Direct, other sites, campaign links), clicks (call, email, text, directions, Facebook, social, other websites, links, buttons, Facebook posts), form started and sent, time on page, scroll depth and which parts of the page were reached. Only from the site's own addresses (`allowed_origins`), no bots, 300 reports per visitor per 10 minutes. A page view's answer carries the site's Google Analytics ID (if connected); `{ s, cfg: true }` asks for just that. No cookies; the IP and browser only make a daily one-way visitor code in the database (`stats_ingest`) and are never stored. | none |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase automatically.

Deploy with the Supabase CLI:

```
supabase functions deploy form --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy login --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy content --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy push --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy health --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy mail --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy facebook --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy facebook-connect --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy inbound --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy stats --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
```

## Database (`migrations/`, applied in file-name order)

- `portal_core`: sites, staff, site members, contacts, leads, contact notes, publishes, requests. Row-level rules so a client only ever sees their own site. Only the `form` function can save leads.
- `portal_access`: invites, sign-in rate limit, the functions the `login` service uses, and `my_sites` / `my_access` for the portal.
- `admin_overview`: the Better Tym admin screen's per-site counts.
- `db_tuneup`: an index for every foreign key, a primary key on the sign-in log, and staff rules split by action so they don't overlap the read rules.
- `health_checks`: results table, the once-per-5-minutes guard, `admin_health` for the Admin screen, and the hourly `health-check` schedule.
- `push_alerts`: per-client switches (`alert_push`, `alert_preview`), `push_subscriptions` (each person's devices; only they can see or remove them), `push_register`, and the service-only helpers the `push` function uses, including the Vault-held keys.
- `alert_symbol`: per-client symbol at the start of every lead alert (🔔 by default).
- `team_logins`: the `leads` role (leads and customers, not the website), `can_work` / `is_owner`, owners managing their own team (`team_*`, per-client `team_on`, always one owner), and `activity_log` (team changes, imports, exports, deletions; never a customer's details).
- `mail`: per-client time zone, `reminders_on` and thank-you email settings; `reminder_prefs` (each person's own, off by default); the once-a-day and per-recipient limits the `mail` function uses.
- `delete_on_request`: `forget_person` deletes someone's profile, notes and every message from the same email or phone (owners only; preview first).
- `import`: `crm_import` saves imported people in batches, matching anyone already here; `crm_import_undo` reverses a whole import.
- `phone_matching`: phone numbers match however they're written (`private.phone_key`).
- `import_no_repeat_notes`: importing the same list twice doesn't repeat notes.
- `reminders_schedule`: the `reminders` pg_cron job (hourly at first).
- `custom_reminders`: each person's reminder hour and summary day; a time on a follow-up (`follow_up_at`), alerting whoever set it, once (`mail_due_followups`).
- `reminders_every_5_minutes`: the `reminders` job every 5 minutes, for timed follow-ups.
- `thanks_release_on_failure`: a thank-you that fails to send doesn't count toward that person's one a day.
- `lead_emails_per_person`: each person can turn on an email for every new lead (`reminder_prefs.new_leads`, `lead_email_recipients`).
- `crm_profiles`: customer profiles. Notes record who wrote them, only a note's words can be edited, and `crm_contacts` lists a site's customers with search, status and follow-up filters and message counts.
- `facebook_connect`: `site_facebook` (which Page a site shows; anyone on the site can read it, only the functions below change it), Page tokens kept only in Vault (`private.facebook_tokens`, removed with the row), sign-ins waiting for a Page choice (`private.facebook_pending`, 30 minutes, only the person who signed in can see or use one), `facebook_choose` / `facebook_disconnect` (owners and staff, logged in `activity_log`), and the service-only `facebook_pending_create` / `facebook_token`.
- `request_emails`: `requests.notified_at`, a trigger that asks `mail` to email Better Tym about each new request (pg_net, after the insert commits), and the service-only `request_email_claim` / `request_email_release` / `request_email_waiting` (once per request, nothing over a day old). Test: `tests/request_emails_rollback_test.sql`.
- `request_responded`: a Responded status for requests (`responded_at`, `responded_by`), and the service-only `request_mark_responded` the `inbound` function uses (only From @bettertym.com, only Waiting requests made before the email, never In progress or Done). Test: `tests/request_responded_rollback_test.sql`.
- `site_stats`: `stat_events`, the daily salts (`private.stat_salts`, each forgotten the next day), `stats_ingest` (service only), `stats_summary` (the portal's Stats page; site people when `sites.stats_on`, the top plan, and Better Tym staff always), and the nightly `stats-cleanup` job (stats kept 400 days). Test: `tests/site_stats_rollback_test.sql`.
- `site_stats_time_per_page`: time on page is total time over page views.
- `google_analytics`: `sites.google_analytics` (GA4 Measurement IDs only) and `site_google_analytics` (owners and staff). Test: `tests/google_analytics_rollback_test.sql`.

## Adding a client site

1. Insert a row in `sites` (slug, name, domain, allowed_origins, notify_email, repo, branch, live_url, plan, edits_per_month).
2. Give the site's repo a `content/*.yml`, `content/fields.yml` and template, like this repo's `source` branch.
3. Point its form at `https://zrwveutuuikapjspmpoq.supabase.co/functions/v1/form` with `site=<slug>`.
4. Make sure `GITHUB_TOKEN` can write to that repo.
5. Invite the client from the portal's Admin screen.
6. Website stats: add `<script defer src="https://bettertym.com/stats.js" data-site="<slug>"></script>` to the site's `<head>`, name the parts of each page with `data-stat-name="Prices"` (or give each `<section>` an id), and tick "Website stats in their portal" in Admin if their plan is the top one. Better Tym sees every site's stats either way. The client can leave out their own visits by opening their site once with `?bt-ignore=1` on each device.
7. Google Analytics: the client's owner connects their own under Account → Google Analytics (or Better Tym does, as staff), by pasting their GA4 Measurement ID (`sites.google_analytics`, `site_google_analytics`). It's on the site within a few minutes, no rebuild: `stats` sends the ID back with each page view, and `stats.js` asks the visitor first and loads Google Analytics only after OK. Put `<span data-bt-cookie-choices hidden> · <a href="#">Cookie choices</a></span>` in the site's footer.
8. To show their Facebook posts: the owner connects their Page under Account → Facebook and taps "Ask Better Tym to add it" (it shows in Admin → Requests), then the site reads `https://zrwveutuuikapjspmpoq.supabase.co/functions/v1/facebook?site=<slug>&limit=3` (Admin shows it with a Copy button). The Better Tym Facebook app needs Meta's App Review and Business Verification before people outside the app's roles can connect.
