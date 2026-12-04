-- Timed follow-ups need a closer look than once an hour: run the reminders check every 5 minutes.
-- Reminder emails still go once a day at each person's hour; each timed follow-up alerts once.
select cron.schedule('reminders', '*/5 * * * *', $cron$
  select net.http_post(
    url := 'https://zrwveutuuikapjspmpoq.supabase.co/functions/v1/mail',
    body := '{"action": "reminders"}'::jsonb,
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 120000
  );
$cron$);
