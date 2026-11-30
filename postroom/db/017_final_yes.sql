-- Nothing posts without the user's final yes: a scheduled post only goes out once approved_at is set (by the user's
-- Approve button, "Post now" or "Retry"). Any later edit clears it.
alter table postroom.posts add column if not exists approved_at timestamptz;
alter table postroom.posts add column if not exists approve_nudged_at timestamptz;
