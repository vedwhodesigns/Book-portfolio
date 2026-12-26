-- Fail-safe: when the PC that runs Postroom is offline, a Supabase Edge Function posts what's due.
-- Each scheduled post's media gets a cloud copy (Supabase Storage) so the backup can reach it.
alter table postroom.media add column if not exists backup_url text;
alter table postroom.media add column if not exists backup_path text;
alter table postroom.media add column if not exists backup_at timestamptz;
alter table postroom.media add column if not exists backup_bytes bigint;
alter table postroom.media add column if not exists backup_error text;
-- (a plain Postgres has no Supabase "storage" schema: no bucket there)
do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit)
      values ('postroom-backup', 'postroom-backup', true, 52428800)
      on conflict (id) do nothing;
  end if;
end $$;
