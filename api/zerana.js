import pg from 'pg';
import Stripe from 'stripe';
import { createCommerce } from '../server/commerce/service.mjs';

let commerce;
function configure(env) {
  const values = ['DATABASE_URL', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'RESEND_API_KEY',
    'ZERANA_MAIL_FROM', 'ZERANA_SITE_URL', 'ZERANA_LICENSE_SECRET'];
  if (values.some(name => !env[name]?.trim())) return null;
  const site = new URL(env.ZERANA_SITE_URL);
  const origin = env.ZERANA_FULL_GAME_ORIGIN ? new URL(env.ZERANA_FULL_GAME_ORIGIN) : null;
  if (site.protocol !== 'https:' || site.search || site.hash || site.username || site.password
    || env.ZERANA_LICENSE_SECRET.length < 43
    || (origin && (origin.protocol !== 'https:' || origin.origin === site.origin || origin.search || origin.hash
      || origin.username || origin.password || !origin.pathname.endsWith('/')))) return null;

  return createCommerce({
    pool: new pg.Pool({ connectionString: env.DATABASE_URL, max: 5, connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 5000, statement_timeout: 10000, idle_in_transaction_session_timeout: 18000 }),
    stripe: new Stripe(env.STRIPE_SECRET_KEY, { timeout: 5000, maxNetworkRetries: 1 }),
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    licenseSecret: env.ZERANA_LICENSE_SECRET,
    salesEnabled: env.ZERANA_SALES_ENABLED === '1',
    gameOrigin: origin,
    gameToken: env.ZERANA_FULL_GAME_TOKEN,
    siteUrl: site,
    async mail({ id, to, subject, text }) {
      const result = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': id,
        },
        body: JSON.stringify({ from: env.ZERANA_MAIL_FROM, to: [to], subject, text }),
      });
      await result.body?.cancel();
      if (!result.ok) throw new Error('Zerana email delivery failed');
    },
  });
}

export default {
  async fetch(request) {
    commerce ??= configure(process.env);
    if (commerce) return commerce(request);
    const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
    const query = new URL(request.url).searchParams;
    if (query.has('asset')) return new Response(null, { status: 404, headers });
    if (request.method === 'GET' && (!query.has('action') || query.get('action') === 'status')) {
      return Response.json({ sales: false, available: false, state: 'none' }, { headers });
    }
    return Response.json({ error: 'unavailable' }, { status: 503, headers });
  },
};
