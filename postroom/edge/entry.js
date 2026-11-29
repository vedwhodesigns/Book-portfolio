// The cloud backup (a Supabase Edge Function). Bundled by scripts/build-edge.mjs into edge/failsafe.bundle.js.
// Everything it needs comes from the Edge Function's own environment; the rest of the settings are read from the database.
import { handle } from '../api/_lib/failsafe.js';

export async function serveFailsafe(req, ctx) {
  process.env.DATABASE_URL ||= ctx.dbUrl;
  process.env.POSTROOM_HOST = 'failsafe';
  return handle(req, ctx);
}
