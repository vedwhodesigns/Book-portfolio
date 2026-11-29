-- Test databases have no Supabase "storage" schema: only the columns.
alter table postroom.media add column if not exists backup_url text;
alter table postroom.media add column if not exists backup_path text;
alter table postroom.media add column if not exists backup_at timestamptz;
alter table postroom.media add column if not exists backup_bytes bigint;
alter table postroom.media add column if not exists backup_error text;
