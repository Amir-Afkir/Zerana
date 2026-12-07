import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const AMOUNT = 1999;
const CURRENCY = 'eur';
const SESSION_COOKIE = '__Host-zerana_session';
const NO_CACHE = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const opaque = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const digest = value => createHash('sha256').update(value).digest('hex');
const randomToken = () => randomBytes(32).toString('base64url');

class RequestError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { ...NO_CACHE, ...headers } });
}

function cookie(value, age = 2592000) {
  return { 'Set-Cookie': `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax` };
}

async function body(request, maxBytes) {
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError(400, 'invalid');
  let length = 0;
  const chunks = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks).toString('utf8');
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new RequestError(413, 'invalid');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

async function input(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    throw new RequestError(415, 'invalid');
  }
  const raw = await body(request, 4096);
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* Invalid JSON is a client error. */ }
  throw new RequestError(400, 'invalid');
}

async function transaction(pool, action) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await action(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

async function first(db, sql, values) {
  const { rows } = await db.query(sql, values);
  return rows[0];
}

function sessionHash(request) {
  const value = request.headers.get('cookie')?.match(/(?:^|;\s*)__Host-zerana_session=([^;]+)/)?.[1];
  return opaque.test(value) ? digest(value) : null;
}

function account(db, request, lock = false) {
  const hash = sessionHash(request);
  if (!hash) return null;
  return first(db, `SELECT a.id, a.email, s.created_at > now() - interval '15 minutes' AS recent
    FROM zerana_accounts a JOIN zerana_sessions s ON s.account_id = a.id
    WHERE s.token_hash = $1 AND s.expires_at > now() ${lock ? 'FOR UPDATE OF a' : ''}`, [hash]);
}

function orderFor(db, accountId, lock = false) {
  return first(db, `SELECT * FROM zerana_orders WHERE account_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [accountId]);
}

async function limit(db, key, max) {
  const { count } = await first(db, `INSERT INTO zerana_rate_limits (id, count, expires_at)
    VALUES ($1, 1, now() + interval '1 hour')
    ON CONFLICT (id) DO UPDATE SET
      count = CASE WHEN zerana_rate_limits.expires_at <= now() THEN 1 ELSE least(zerana_rate_limits.count + 1, $2 + 1) END,
      expires_at = CASE WHEN zerana_rate_limits.expires_at <= now() THEN excluded.expires_at ELSE zerana_rate_limits.expires_at END
    RETURNING count`, [digest(key), max]);
  return count <= max;
}

export function createCommerce({ pool, stripe, mail, gameOrigin, gameToken, siteUrl, licenseSecret,
  webhookSecret, salesEnabled = false, fetchAsset = fetch, log = console }) {
  const site = new URL(siteUrl);
  const gameUrl = gameOrigin ? new URL(gameOrigin) : null;
  const orderEnabled = Boolean(salesEnabled && gameUrl && gameToken);
  const link = (key, value, flow) => {
    const url = new URL(site);
    url.hash = new URLSearchParams({ [key]: value, ...(flow === 'activation' && { parcours: flow }) }).toString();
    return url.href;
  };

  function license(orderId) {
    return createHmac('sha256', licenseSecret).update(`zerana-license-v1:${orderId}`).digest('base64url');
  }

  function sendLicense(email, order, delivery) {
    const key = license(order.id);
    return mail({
      to: email, subject: 'Ta clé pour le jeu complet Zerana',
      text: `Merci de soutenir Zerana !\n\nTa clé personnelle\n${key}\n\nActive-la avec l’adresse utilisée à l’achat\n${link('licence', key)}`,
      id: delivery,
    });
  }

  async function sendLogin(request) {
    const { email: raw, flow } = await input(request);
    const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new RequestError(400, 'email');
    const ip = request.headers.get('x-vercel-forwarded-for')?.split(',')[0].trim() || 'unknown';
    if (!await limit(pool, `login-ip:${ip}`, 30) || !await limit(pool, `login-email:${email}`, 5)) return json({ ok: true });

    const token = randomToken();
    const hash = digest(token);
    await pool.query('INSERT INTO zerana_login_links (token_hash, email) VALUES ($1, $2)', [hash, email]);
    try {
      await mail({
        to: email, subject: 'Ton lien de connexion à Zerana',
        text: `Confirme ton adresse pour accéder à ton compte Zerana. Le lien expire après 20 minutes.\n\n${link('connexion', token, flow)}`,
        id: `connexion/${hash}`,
      });
    } catch (error) {
      await pool.query('DELETE FROM zerana_login_links WHERE token_hash = $1', [hash]);
      throw error;
    }
    return json({ ok: true });
  }

  async function confirmLogin(request) {
    const { token } = await input(request);
    if (typeof token !== 'string' || !opaque.test(token)) throw new RequestError(400, 'link');
    const session = randomToken();
    await transaction(pool, async db => {
      const hash = digest(token);
      const available = await first(db, `SELECT email FROM zerana_login_links
        WHERE token_hash = $1 AND expires_at > now()`, [hash]);
      if (!available) throw new RequestError(400, 'link');
      const user = await first(db, `INSERT INTO zerana_accounts (id, email) VALUES ($1, $2)
        ON CONFLICT (email) DO UPDATE SET email = excluded.email RETURNING id`, [randomUUID(), available.email]);
      const used = await db.query('DELETE FROM zerana_login_links WHERE token_hash = $1 AND expires_at > now()', [hash]);
      if (!used.rowCount) throw new RequestError(400, 'link');
      await db.query('DELETE FROM zerana_sessions WHERE token_hash = $1', [sessionHash(request)]);
      await db.query('INSERT INTO zerana_sessions (token_hash, account_id) VALUES ($1, $2)', [digest(session), user.id]);
    });
    return json({ ok: true }, 200, cookie(session));
  }

  async function status(request) {
    const user = await account(pool, request);
    const order = user ? await orderFor(pool, user.id) : null;
    return json({
      accounts: true, sales: orderEnabled, available: Boolean(gameUrl && gameToken),
      email: user?.email, recent: user?.recent,
      state: order?.activated_at && order.state === 'paid' ? 'active' : order?.state ?? 'none',
    });
  }

  async function checkout(request) {
    if (!orderEnabled) throw new RequestError(503, 'unavailable');
    let retry = false;
    for (;;) {
      const result = await transaction(pool, async db => {
        const user = await account(db, request, true);
        if (!user) throw new RequestError(401, 'login');
        const order = await orderFor(db, user.id, true);
        if (!order) {
          await db.query(`INSERT INTO zerana_orders (id, account_id, checkout_attempt)
            VALUES ($1, $2, $3)`, [randomUUID(), user.id, randomUUID()]);
          return null; // Persist attempt before calling Stripe.
        }
        if (order.state !== 'pending') throw new RequestError(409, 'order');
        const options = { idempotencyKey: `checkout/${order.checkout_attempt}` };
        if (order.checkout_id) {
          const existing = await stripe.checkout.sessions.retrieve(order.checkout_id);
          if (existing.status === 'open' && existing.url) return { url: existing.url };
          if (existing.status !== 'expired') return { pending: true };
          await db.query('UPDATE zerana_orders SET checkout_id = NULL, checkout_attempt = $2 WHERE id = $1', [order.id, randomUUID()]);
          return null;
        }
        const session = await stripe.checkout.sessions.create({
          mode: 'payment',
          payment_method_types: ['card'],
          customer_email: user.email,
          success_url: link('paiement', 'termine'),
          cancel_url: link('paiement', 'annule'),
          client_reference_id: order.id,
          payment_intent_data: { metadata: { zerana_order_id: order.id } },
          line_items: [{ quantity: 1, price_data: { currency: CURRENCY, unit_amount: AMOUNT,
            product_data: { name: 'Zerana · Jeu complet' } } }],
        }, options);
        await db.query('UPDATE zerana_orders SET checkout_id = $2 WHERE id = $1', [order.id, session.id]);
        return session.status === 'open' && session.url ? { url: session.url } : { pending: true };
      });
      if (result) return json(result);
      if (retry) throw new RequestError(503, 'unavailable');
      retry = true;
    }
  }

  async function activate(request) {
    const { key } = await input(request);
    const user = await account(pool, request);
    if (!user) throw new RequestError(401, 'login');
    if (!await limit(pool, `activate:${user.id}`, 10)) throw new RequestError(429, 'rate');
    return transaction(pool, async db => {
      const locked = await account(db, request, true);
      if (!locked) throw new RequestError(401, 'login');
      const order = await orderFor(db, locked.id, true);
      if (order?.state !== 'paid' || typeof key !== 'string' || !opaque.test(key)
        || !timingSafeEqual(Buffer.from(key), Buffer.from(license(order.id)))) {
        throw new RequestError(400, 'key');
      }
      const updated = await db.query(`UPDATE zerana_orders SET activated_at = coalesce(activated_at, now())
        WHERE id = $1 AND state = 'paid'`, [order.id]);
      if (!updated.rowCount) throw new RequestError(409, 'order');
      return json({ ok: true });
    });
  }

  async function resend(request) {
    const user = await account(pool, request);
    if (!user) throw new RequestError(401, 'login');
    if (!await limit(pool, `resend:${user.id}`, 3)) throw new RequestError(429, 'rate');
    return transaction(pool, async db => {
      const locked = await account(db, request, true);
      if (!locked) throw new RequestError(401, 'login');
      const order = await orderFor(db, locked.id, true);
      if (order?.state !== 'paid' || order.activated_at) throw new RequestError(409, 'order');
      await sendLicense(locked.email, order, `licence-renvoi/${randomUUID()}`);
      await db.query('UPDATE zerana_orders SET email_sent_at = coalesce(email_sent_at, now()) WHERE id = $1', [order.id]);
      return json({ ok: true });
    });
  }

  async function removeAccount(request) {
    const { confirm } = await input(request);
    if (confirm !== true) throw new RequestError(400, 'invalid');
    return transaction(pool, async db => {
      const user = await account(db, request, true);
      if (!user) throw new RequestError(401, 'login');
      if (!user.recent) throw new RequestError(403, 'recent');
      const order = await orderFor(db, user.id, true);
      if (order?.state === 'pending' && order.checkout_id) {
        const checkout = await stripe.checkout.sessions.retrieve(order.checkout_id);
        if (checkout.status === 'open') await stripe.checkout.sessions.expire(checkout.id);
        if (checkout.status === 'complete') throw new RequestError(409, 'checkout_pending');
      }
      if (order) await db.query(`UPDATE zerana_orders SET state = 'revoked', activated_at = NULL WHERE id = $1`, [order.id]);
      await db.query('DELETE FROM zerana_login_links WHERE email = $1', [user.email]);
      await db.query('DELETE FROM zerana_accounts WHERE id = $1', [user.id]);
      return json({ ok: true }, 200, cookie('', 0));
    });
  }

  async function fulfill(session) {
    const orderId = session.client_reference_id;
    if (session.payment_status !== 'paid' || session.mode !== 'payment'
      || session.amount_total !== AMOUNT || session.currency !== CURRENCY
      || !uuid.test(orderId) || typeof session.payment_intent !== 'string') return;

    await transaction(pool, async db => {
      const user = await first(db, `SELECT a.id, a.email FROM zerana_orders o
        JOIN zerana_accounts a ON a.id = o.account_id WHERE o.id = $1 FOR UPDATE OF a`, [orderId]);
      if (!user) return;
      const order = await first(db, 'SELECT * FROM zerana_orders WHERE id = $1 FOR UPDATE', [orderId]);
      if (order.state === 'revoked' || order.email_sent_at) return;
      if (!order.checkout_id) throw new Error('Pending checkout persistence');
      if (order.checkout_id !== session.id || (order.payment_intent && order.payment_intent !== session.payment_intent)) return;
      await db.query(`UPDATE zerana_orders SET state = 'paid', payment_intent = $2 WHERE id = $1`, [orderId, session.payment_intent]);
    });

    await transaction(pool, async db => {
      const user = await first(db, `SELECT a.id, a.email FROM zerana_orders o
        JOIN zerana_accounts a ON a.id = o.account_id WHERE o.id = $1 FOR UPDATE OF a`, [orderId]);
      if (!user) return;
      const order = await first(db, 'SELECT * FROM zerana_orders WHERE id = $1 FOR UPDATE', [orderId]);
      if (order.state !== 'paid' || order.email_sent_at || order.checkout_id !== session.id) return;
      await sendLicense(user.email, order, `licence/${orderId}`);
      await db.query('UPDATE zerana_orders SET email_sent_at = now() WHERE id = $1', [orderId]);
    });
  }

  async function revoke(paymentIntent) {
    if (typeof paymentIntent !== 'string') return;
    const updated = await pool.query(`UPDATE zerana_orders SET state = 'revoked', activated_at = NULL
      WHERE payment_intent = $1`, [paymentIntent]);
    if (updated.rowCount) return;
    const intent = await stripe.paymentIntents.retrieve(paymentIntent);
    const orderId = intent.metadata.zerana_order_id;
    if (uuid.test(orderId)) await pool.query(`UPDATE zerana_orders
      SET state = 'revoked', activated_at = NULL, payment_intent = $2
      WHERE id = $1 AND (payment_intent IS NULL OR payment_intent = $2)`, [orderId, paymentIntent]);
  }

  async function webhook(request) {
    const raw = await body(request, 1024 * 1024);
    let event;
    try {
      event = stripe.webhooks.constructEvent(raw, request.headers.get('stripe-signature') ?? '', webhookSecret);
    } catch { throw new RequestError(400, 'signature'); }
    const object = event.data.object;
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      await fulfill(object);
    } else if (event.type === 'charge.dispute.created' || (event.type === 'charge.refunded' && object.refunded)) {
      await revoke(object.payment_intent);
    }
    return json({ ok: true });
  }

  async function content(request, asset) {
    if (!gameUrl || !gameToken) return new Response(null, { status: 404, headers: NO_CACHE });
    const path = asset || 'index.html';
    if (!path.split('/').every(part => /^[\w-][\w.-]*$/.test(part))) {
      return new Response(null, { status: 404, headers: NO_CACHE });
    }
    const hash = sessionHash(request);
    const allowed = hash && await first(pool, `SELECT 1 FROM zerana_sessions s
      JOIN zerana_orders o ON o.account_id = s.account_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND o.state = 'paid' AND o.activated_at IS NOT NULL`, [hash]);
    if (!allowed) {
      if (path === 'index.html') return new Response(null, { status: 303, headers: { ...NO_CACHE, Location: link('paiement', 'acces') } });
      return new Response(null, { status: 403, headers: NO_CACHE });
    }
    const headers = { Authorization: `Bearer ${gameToken}`, 'Accept-Encoding': 'identity' };
    const range = request.headers.get('range');
    if (range) headers.Range = range;
    const file = await fetchAsset(new URL(path, gameUrl), {
      method: request.method, headers, redirect: 'manual', signal: request.signal,
    });
    if (![200, 206, 404, 416].includes(file.status)) {
      await file.body?.cancel();
      return new Response(null, { status: 502, headers: NO_CACHE });
    }
    const outgoing = new Headers(NO_CACHE);
    for (const name of ['Content-Type', 'Content-Range', 'Accept-Ranges']) {
      if (file.headers.has(name)) outgoing.set(name, file.headers.get(name));
    }
    return new Response(request.method === 'HEAD' ? null : file.body, { status: file.status, headers: outgoing });
  }

  const mutations = {
    'login': sendLogin, 'confirm': confirmLogin, 'checkout': checkout, 'activate': activate,
    'resend': resend, 'delete': removeAccount,
    'logout': async request => {
      await pool.query('DELETE FROM zerana_sessions WHERE token_hash = $1', [sessionHash(request)]);
      return json({ ok: true }, 200, cookie('', 0));
    },
  };
  return async request => {
    const query = new URL(request.url).searchParams;
    const action = query.get('action') || 'status';
    try {
      if (query.has('asset') && ['GET', 'HEAD'].includes(request.method)) return await content(request, query.get('asset'));
      if (action === 'status' && request.method === 'GET') return await status(request);
      if (request.method !== 'POST') return json({ error: 'method' }, 405);
      if (action === 'webhook') return await webhook(request);
      if (request.headers.get('origin') !== site.origin) return json({ error: 'origin' }, 403);
      if (Object.hasOwn(mutations, action)) return await mutations[action](request);
      return json({ error: 'missing' }, 404);
    } catch (error) {
      if (error instanceof RequestError) return json({ error: error.message }, error.status);
      log.error('Zerana commerce request failed', { action, type: error.name, code: error.code });
      return json({ error: 'unavailable' }, 503);
    }
  };
}
