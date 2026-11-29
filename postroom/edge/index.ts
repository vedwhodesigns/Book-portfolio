// Supabase Edge Function "postroom-failsafe" (deployed as-is; __BUNDLE__ is the jsDelivr URL of edge/failsafe.bundle.js
// at the commit being deployed). pg_cron calls /tick every minute; the PC calls /sign and /delete for cloud copies.
import { serveFailsafe } from '__BUNDLE__';

Deno.serve((req: Request) => {
  const ctx = {
    dbUrl: Deno.env.get('SUPABASE_DB_URL'),
    supabaseUrl: Deno.env.get('SUPABASE_URL'),
    serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    budgetMs: 100000,
  };
  if (new URL(req.url).pathname.endsWith('/tick')) {
    // answer pg_cron at once; the posting carries on in the background
    const work = serveFailsafe(req, ctx).then(async (r: Response) => console.log('tick', r.status, await r.text())).catch((e: Error) => console.error('tick failed', e));
    // @ts-ignore EdgeRuntime is provided by Supabase
    EdgeRuntime.waitUntil(work);
    return new Response(JSON.stringify({ started: true }), { status: 202, headers: { 'content-type': 'application/json' } });
  }
  return serveFailsafe(req, ctx);
});
