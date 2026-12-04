# Better Tym Portal backend

Everything here runs on Supabase (project `better-tym-portal`, id `zrwveutuuikapjspmpoq`).
This folder is the saved copy, so the backend can be rebuilt or reviewed from GitHub.
It is not part of the website: `build.py` never copies it into `dist/`.

## Functions (Supabase Edge Functions, all with "Verify JWT" off; each checks access itself)

| Function | What it does | Secrets it reads |
|---|---|---|
| `form` | Every client site's contact form posts here. Spam checks (hidden field, optional Turnstile, 30-per-10-minutes flood limit), saves the lead and contact, emails the client, then asks `push` to alert the client's devices. | `RESEND_API_KEY`, optional `TURNSTILE_SECRET_KEY`, `ALERT_FROM_ADDRESS` |
| `login` | Emails an invited person a sign-in code and one-tap link. Uninvited addresses get the same answer and no email. 5 codes per address per hour. | `RESEND_API_KEY`, optional `LOGIN_FROM_ADDRESS`, `PORTAL_URL` |
| `push` | Lead alerts on phones and computers (web push). Gives a signed-in device the public key, sends test alerts, and (called by `form` with the service key) alerts everyone on a site about a new lead. Its key pair is created once and kept in Supabase Vault. Clears devices that have unsubscribed. | none (keys live in Vault) |
| `health` | Hourly check of the form service, the portal and every client site. Records results for the Admin screen and emails Better Tym when something goes down or comes back. Runs at 7 minutes past every hour, scheduled in the database (pg_cron job `health-check`). | `RESEND_API_KEY`, optional `HEALTH_ALERT_TO` (defaults to dude@bettertym.com) |
| `content` | Loads a site's editable content for the portal, checks edits against `content/fields.yml`, publishes them to GitHub as one commit, lists and restores past versions. | `GITHUB_TOKEN` (fine-grained, Contents read and write on the site's repo) |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase automatically.

Deploy with the Supabase CLI:

```
supabase functions deploy form --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy login --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
supabase functions deploy content --no-verify-jwt --project-ref zrwveutuuikapjspmpoq
```

## Database (`migrations/`, applied in file-name order)

- `portal_core`: sites, staff, site members, contacts, leads, contact notes, publishes, requests. Row-level rules so a client only ever sees their own site. Only the `form` function can save leads.
- `portal_access`: invites, sign-in rate limit, the functions the `login` service uses, and `my_sites` / `my_access` for the portal.
- `admin_overview`: the Better Tym admin screen's per-site counts.
- `db_tuneup`: an index for every foreign key, a primary key on the sign-in log, and staff rules split by action so they don't overlap the read rules.
- `health_checks`: results table, the once-per-5-minutes guard, `admin_health` for the Admin screen, and the hourly `health-check` schedule.
- `push_alerts`: per-client switches (`alert_push`, `alert_preview`), `push_subscriptions` (each person's devices; only they can see or remove them), `push_register`, and the service-only helpers the `push` function uses, including the Vault-held keys.
- `alert_symbol`: per-client symbol at the start of every lead alert (🔔 by default).
- `crm_profiles`: customer profiles. Notes record who wrote them, only a note's words can be edited, and `crm_contacts` lists a site's customers with search, status and follow-up filters and message counts.

## Adding a client site

1. Insert a row in `sites` (slug, name, domain, allowed_origins, notify_email, repo, branch, live_url, plan, edits_per_month).
2. Give the site's repo a `content/*.yml`, `content/fields.yml` and template, like this repo's `source` branch.
3. Point its form at `https://zrwveutuuikapjspmpoq.supabase.co/functions/v1/form` with `site=<slug>`.
4. Make sure `GITHUB_TOKEN` can write to that repo.
5. Invite the client from the portal's Admin screen.
