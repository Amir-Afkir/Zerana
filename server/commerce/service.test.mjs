import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import Stripe from 'stripe';
import { createCommerce } from './service.mjs';

const database = process.env.ZERANA_TEST_DATABASE_URL;

test('un paiement, une licence personnelle et révocable', { skip: !database }, async () => {
  const admin = new pg.Pool({ connectionString: database });
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  try {
    await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    const origin = 'https://zerana.example';
    const stripeSigner = new Stripe('sk_test_example');
    const webhookSecret = 'whsec_example';
    const emails = [];
    let created = 0;
    let privateRequests = 0;
    let checkout;
    let failLicenseMail = false;
    const service = createCommerce({
      pool, siteUrl: origin + '/v2/', salesEnabled: true, webhookSecret,
      licenseSecret: 'test-secret', gameOrigin: 'https://private.example/build/', gameToken: 'private-test-token',
      log: { error() {} },
      stripe: {
        webhooks: stripeSigner.webhooks,
        checkout: { sessions: {
          async create(details, options) {
            assert.equal(details.line_items[0].price_data.unit_amount, 1999);
            assert.equal(details.line_items[0].price_data.currency, 'eur');
            assert.match(options.idempotencyKey, /^checkout\//);
            checkout = { id: 'cs_test_' + ++created, status: 'open', url: 'https://checkout.stripe.example/checkout',
              orderId: details.client_reference_id, paymentIntent: 'pi_test_' + created };
            return checkout;
          },
          async retrieve(id) { assert.equal(id, checkout.id); return checkout; },
          async expire(id) { assert.equal(id, checkout.id); checkout.status = 'expired'; },
        } },
        paymentIntents: { async retrieve() { return { metadata: { zerana_order_id: checkout.orderId } }; } },
      },
      async mail(email) {
        if (failLicenseMail && email.id.startsWith('licence/')) throw new Error('Temporary mail failure');
        emails.push(email);
      },
      async fetchAsset(url, options) {
        privateRequests++;
        assert.equal(url.href, 'https://private.example/build/assets/level.js');
        assert.equal(options.headers.Authorization, 'Bearer private-test-token');
        return new Response('private level', { headers: { 'Content-Type': 'text/javascript' } });
      },
    });

    const call = (action, data, session, from = origin) => {
      const headers = session ? { Cookie: session } : {};
      if (data) Object.assign(headers, { Origin: from, 'Content-Type': 'application/json' });
      return service(new Request(origin + '/api/zerana?' + action, {
        method: data ? 'POST' : 'GET', headers, ...(data && { body: JSON.stringify(data) }),
      }));
    };
    const mailParam = (email, key) => new URLSearchParams(new URL(email.text.split('\n').at(-1)).hash.slice(1)).get(key);
    const getSession = async (email, flow) => {
      assert.equal((await call('action=login', { email, flow })).status, 200);
      assert.equal(mailParam(emails.at(-1), 'parcours'), flow ?? null);
      const token = mailParam(emails.at(-1), 'connexion');
      const confirmation = await call('action=confirm', { token });
      assert.equal(confirmation.status, 200);
      assert.equal((await call('action=confirm', { token })).status, 400);
      assert.match(confirmation.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
      return confirmation.headers.get('set-cookie').split(';')[0];
    };
    const notify = (type, object, signed = true) => {
      const body = JSON.stringify({ type, data: { object } });
      const signature = signed ? stripeSigner.webhooks.generateTestHeaderString({ payload: body, secret: webhookSecret }) : 'invalid';
      return service(new Request(origin + '/api/zerana?action=webhook', {
        method: 'POST', headers: { 'Stripe-Signature': signature }, body,
      }));
    };
    const asset = 'asset=assets/level.js';
    assert.equal((await call(asset)).status, 403);
    assert.equal((await call('asset=index.html')).status, 303);
    assert.equal((await call('action=checkout', {})).status, 401);
    assert.equal((await call('action=login', { email: 'a@example.com' }, undefined, 'https://elsewhere.example')).status, 403);

    const player = await getSession('joueur@example.com', 'activation');
    const playerSecondSession = await getSession('JOUEUR@EXAMPLE.COM');
    const other = await getSession('autre@example.com');
    const responses = await Promise.all([player, playerSecondSession].map(session => call('action=checkout', {}, session)));
    assert.deepEqual(await Promise.all(responses.map(response => response.json())), [{ url: checkout.url }, { url: checkout.url }]);
    assert.equal(created, 1);
    assert.equal((await call(asset, undefined, player)).status, 403);

    checkout.status = 'complete';
    const payment = { id: checkout.id, client_reference_id: checkout.orderId, payment_intent: checkout.paymentIntent,
      currency: 'eur', amount_total: 1999, mode: 'payment', payment_status: 'paid' };
    const completed = 'checkout.session.completed';
    const before = emails.length;
    assert.equal((await notify(completed, payment, false)).status, 400);
    assert.equal((await notify(completed, { ...payment, amount_total: 1 })).status, 200);
    assert.equal(emails.length, before);
    failLicenseMail = true;
    assert.equal((await notify(completed, payment)).status, 503);
    assert.equal((await (await call('action=status', undefined, player)).json()).state, 'paid');
    failLicenseMail = false;
    const notices = await Promise.all([notify(completed, payment), notify(completed, payment)]);
    assert.ok(notices.every(response => response.status === 200));
    assert.equal(emails.length, before + 1);
    const key = mailParam(emails.at(-1), 'licence');
    assert.equal((await call('action=activate', { key }, other)).status, 400);
    assert.equal((await call('action=checkout', {}, player)).status, 409);
    assert.equal((await call(asset, undefined, player)).status, 403);
    assert.equal((await call('action=activate', { key }, player)).status, 200);
    assert.equal((await call('action=activate', { key }, player)).status, 200);
    assert.equal((await call('asset=../level.js', undefined, player)).status, 404);
    const level = await call(asset, undefined, playerSecondSession);
    assert.equal(level.headers.get('cache-control'), 'private, no-store');
    assert.equal(await level.text(), 'private level');
    assert.equal(privateRequests, 1);
    assert.equal((await call('action=delete', { confirm: true }, player)).status, 200);
    assert.equal((await call(asset, undefined, playerSecondSession)).status, 403);
    assert.equal((await notify(completed, payment)).status, 200);
    assert.equal(emails.length, before + 1);
    const recreated = await getSession('joueur@example.com');
    assert.equal((await call('action=activate', { key }, recreated)).status, 400);
    assert.equal((await call(asset, undefined, recreated)).status, 403);

    assert.equal((await call('action=checkout', {}, other)).status, 200);
    const secondPayment = { ...payment, id: checkout.id, client_reference_id: checkout.orderId, payment_intent: checkout.paymentIntent };
    const mailCount = emails.length;
    assert.equal((await notify('charge.refunded', { refunded: true, payment_intent: checkout.paymentIntent })).status, 200);
    assert.equal((await notify(completed, secondPayment)).status, 200);
    assert.equal((await (await call('action=status', undefined, other)).json()).state, 'revoked');
    assert.equal(emails.length, mailCount);
    assert.equal((await call(asset, undefined, other)).status, 403);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
