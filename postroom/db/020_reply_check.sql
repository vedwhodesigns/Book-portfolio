-- When Postroom last looked for your own reply under a waiting comment (so every comment gets checked, in turn).
alter table postroom.ig_comments add column if not exists reply_checked_at timestamptz;
