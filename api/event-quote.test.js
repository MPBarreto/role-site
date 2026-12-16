import test from 'node:test';
import assert from 'node:assert/strict';
import eventQuoteHandler from './event-quote.js';

const eventId = 'c2e7828b-5535-4cc5-8748-253a59392c6b';
const ticketTypeId = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

test('returns a validated advisory quote without seller or payment data', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnvironment = {
    supabaseUrl: process.env.SUPABASE_URL,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
  };
  process.env.SUPABASE_URL = 'https://database.example';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      json: async () => ({
        event_id: eventId,
        currency: 'BRL',
        seller_legal_name: 'Private Seller Information Ltda.',
        items: [{ ticket_type_id: ticketTypeId, name: 'Pista', unit_price_minor: 10000, quantity: 2, line_total_minor: 20000 }],
        subtotal_minor: 20000,
        role_fee_minor: 2000,
        discount_minor: 0,
        total_minor: 22000,
      }),
    };
  };

  try {
    const response = makeResponse();
    await eventQuoteHandler(makeRequest({ eventId, items: [{ ticketTypeId, quantity: 2 }] }), response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.is_advisory, true);
    assert.equal(response.body.total_minor, 22000);
    assert.equal('seller_legal_name' in response.body, false);
    assert.equal('payment_intent_client_secret' in response.body, false);
    assert.equal(request.url, 'https://database.example/rest/v1/rpc/quote_event_order');
    assert.equal(request.options.headers.apikey, 'sb_publishable_test');
    assert.equal('Authorization' in request.options.headers, false);
    assert.equal(JSON.parse(request.options.body).p_coupon_code, null);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment('SUPABASE_URL', originalEnvironment.supabaseUrl);
    restoreEnvironment('SUPABASE_PUBLISHABLE_KEY', originalEnvironment.publishableKey);
  }
});

test('rejects invalid carts before calling Supabase', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error('unexpected fetch'); };
  try {
    const response = makeResponse();
    await eventQuoteHandler(makeRequest({ eventId, items: [{ ticketTypeId, quantity: 11 }] }), response);
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.body, { error: 'ticket_selection_invalid' });
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('requires a same-origin request and POST', async () => {
  const wrongOrigin = makeResponse();
  await eventQuoteHandler(makeRequest({ eventId, items: [{ ticketTypeId, quantity: 1 }] }, 'https://attacker.example'), wrongOrigin);
  assert.equal(wrongOrigin.statusCode, 403);

  const wrongMethod = makeResponse();
  await eventQuoteHandler({ method: 'GET', headers: { host: 'matchie.events' } }, wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.Allow, 'POST');
});

function makeRequest(body, origin = 'https://matchie.events') {
  return {
    method: 'POST',
    body,
    headers: { host: 'matchie.events', origin },
  };
}

function makeResponse() {
  return {
    headers: {},
    statusCode: 0,
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function restoreEnvironment(key, value) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
