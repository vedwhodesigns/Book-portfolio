// Small, idempotent schema updates the server applies by itself when it starts, so a new platform works without a
// manual migration step. Each one checks first and does nothing when it is already in place.
import { db } from './core.js';

export async function ensureSchema() {
  const applied = [];
  // Options saved as a list by the Instagram-safe copy (until 29 Dec 2026): put them back into one object.
  const lists = await db()`select id, options from postroom.posts where jsonb_typeof(options) = 'array'`;
  for (const p of lists) {
    const merged = {};
    for (const part of p.options) {
      try { const o = typeof part === 'string' ? JSON.parse(part) : part; if (o && typeof o === 'object' && !Array.isArray(o)) Object.assign(merged, o); } catch { /* not options */ }
    }
    await db()`update postroom.posts set options = ${db().json(merged)} where id = ${p.id} and jsonb_typeof(options) = 'array'`;
  }
  if (lists.length) applied.push(`post options: ${lists.length} repaired`);
  const [{ ok }] = await db()`select exists (select 1 from pg_constraint where conname = 'accounts_platform_check'
    and pg_get_constraintdef(oid) like '%''x''%') as ok`;
  if (!ok) {
    await db().unsafe(`alter table postroom.accounts drop constraint if exists accounts_platform_check;
      alter table postroom.accounts add constraint accounts_platform_check check (platform in ('instagram', 'youtube', 'tiktok', 'facebook', 'x'));`);
    applied.push('accounts_platform_check: x');
  }
  return { applied };
}
