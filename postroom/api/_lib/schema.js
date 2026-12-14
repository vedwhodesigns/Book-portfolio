// Small, idempotent schema updates the server applies by itself when it starts, so a new platform works without a
// manual migration step. Each one checks first and does nothing when it is already in place.
import { db } from './core.js';

export async function ensureSchema() {
  const [{ ok }] = await db()`select exists (select 1 from pg_constraint where conname = 'accounts_platform_check'
    and pg_get_constraintdef(oid) like '%''x''%') as ok`;
  if (!ok) {
    await db().unsafe(`alter table postroom.accounts drop constraint if exists accounts_platform_check;
      alter table postroom.accounts add constraint accounts_platform_check check (platform in ('instagram', 'youtube', 'tiktok', 'facebook', 'x'));`);
    return { applied: ['accounts_platform_check: x'] };
  }
  return { applied: [] };
}
