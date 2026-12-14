-- X (Twitter) accounts. Also applied by the server itself at start (api/_lib/schema.js), since it is idempotent.
alter table postroom.accounts drop constraint if exists accounts_platform_check;
alter table postroom.accounts add constraint accounts_platform_check
  check (platform in ('instagram', 'youtube', 'tiktok', 'facebook', 'x'));
