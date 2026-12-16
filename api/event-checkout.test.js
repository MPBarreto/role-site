import test from 'node:test';
import assert from 'node:assert/strict';
import eventCheckoutHandler from './event-checkout.js';

const eventId = 'c2e7828b-5535-4cc5-8748-253a59392c6b';
const ticketTypeId = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
const attemptId = 'c48654a6-101f-4f12-8b6f-b0401a22092c';

test('forwards a validated authenticated checkout to the canonical Edge Function', async () => {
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
      status: 200,
      headers: { get: () => '3' },
      json: async () => ({ order_id: attemptId, status: 'pending_payment', payment_intent_client_secret: 'pi_test_secret' }),
    };
  };

  try {
    const response = makeResponse();
    const authorization = 'Bearer user-access-token';
    await eventCheckoutHandler(makeRequest({
      event_id: eventId,
      items: [{ ticket_type_id: ticketTypeId, quantity: 2 }],
      checkout_attempt_id: attemptId,
    }, authorization), response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.status, 'pending_payment');
    assert.equal(response.headers['Cache-Control'], 'private, no-store, max-age=0');
    assert.equal(response.headers['Retry-After'], '3');
    assert.equal(request.url, 'https://database.example/functions/v1/event-checkout');
    assert.equal(request.options.headers.apikey, 'sb_publishable_test');
    assert.equal(request.options.headers.Authorization, authorization);
    assert.deepEqual(JSON.parse(request.options.body), {
      event_id: eventId,
      items: [{ ticket_type_id: ticketTypeId, quantity: 2 }],
      checkout_attempt_id: attemptId,
    });
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment('SUPABASE_URL', originalEnvironment.supabaseUrl);
    restoreEnvironment('SUPABASE_PUBLISHABLE_KEY', originalEnvironment.publishableKey);
  }
});

test('rejects invalid and cross-origin requests before forwarding', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error('unexpected fetch'); };
  try {
    const invalid = makeResponse();
    await eventCheckoutHandler(makeRequest({ event_id: eventId, items: [], checkout_attempt_id: attemptId }), invalid);
    assert.equal(invalid.statusCode, 400);

    const crossOrigin = makeResponse();
    await eventCheckoutHandler(makeRequest({ event_id: eventId, items: [{ ticket_type_id: ticketTypeId, quantity: 1 }], checkout_attempt_id: attemptId }, 'Bearer token', 'https://attacker.example'), crossOrigin);
    assert.equal(crossOrigin.statusCode, 403);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function makeRequest(body, authorization = 'Bearer user-access-token', origin = 'https://matchie.events') {
  return { method: 'POST', body, headers: { host: 'matchie.events', origin, authorization } };
}

function makeResponse() {
  return {
    headers: {}, statusCode: 0, body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function restoreEnvironment(key, value) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
