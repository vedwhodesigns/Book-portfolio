-- Facebook Pages (stats only) join the connected accounts. Skipped where X is already allowed (021 came later and allows
-- Facebook too): there this older, shorter list would reject the X accounts and stop a second run of all the files.
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'postroom.accounts'::regclass
      and conname = 'accounts_platform_check' and pg_get_constraintdef(oid) like '%''x''%') then
    alter table postroom.accounts drop constraint if exists accounts_platform_check;
    alter table postroom.accounts add constraint accounts_platform_check
      check (platform in ('instagram', 'youtube', 'tiktok', 'facebook'));
  end if;
end $$;
