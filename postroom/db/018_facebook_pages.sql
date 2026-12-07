-- Facebook Pages (stats only) join the connected accounts.
alter table postroom.accounts drop constraint if exists accounts_platform_check;
alter table postroom.accounts add constraint accounts_platform_check
  check (platform in ('instagram', 'youtube', 'tiktok', 'facebook'));
