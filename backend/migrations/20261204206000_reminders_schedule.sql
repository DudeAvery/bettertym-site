-- Reminder emails: check at 23 minutes past every hour. The mail function sends only to people
-- who turned reminders on, only at 8 AM in their client's time zone, and at most once a day.
select cron.schedule('reminders', '23 * * * *', $cron$
  select net.http_post(
    url := 'https://zrwveutuuikapjspmpoq.supabase.co/functions/v1/mail',
    body := '{"action": "reminders"}'::jsonb,
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 120000
  );
$cron$);
