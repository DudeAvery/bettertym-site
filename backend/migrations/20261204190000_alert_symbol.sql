-- Per client: a symbol at the start of every lead alert, so it stands out from other notifications.
alter table public.sites
  add column alert_symbol text not null default '🔔' check (char_length(alert_symbol) <= 8);
