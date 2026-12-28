import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { parsePublicEventsQuery, normalizeEvent } from './public-events.js';

const eventId = 'c2e7828b-5535-4cc5-8748-253a59392c6b';

test('parses filters and clamps limit/offset', () => {
  const parsed = parsePublicEventsQuery(new URLSearchParams('city=Curitiba&category=concert&date=2026-12-19&limit=500&offset=999999'));
  assert.equal(parsed.city, 'Curitiba');
  assert.equal(parsed.category, 'concert');
  assert.equal(parsed.limit, 50);
  assert.equal(parsed.offset, 10000);
  assert.equal(parsed.startsAtFrom, '2026-12-19T03:00:00.000Z');
  assert.equal(parsed.startsAtBefore, '2026-12-20T03:00:00.000Z');
});

test('rejects unknown params, bad category, oversized text and wide ranges before any DB call', () => {
  assert.ok(parsePublicEventsQuery(new URLSearchParams('debug=1')).error);
  assert.ok(parsePublicEventsQuery(new URLSearchParams('category=rock')).error);
  assert.ok(parsePublicEventsQuery(new URLSearchParams(`q=${'a'.repeat(121)}`)).error);
  assert.ok(parsePublicEventsQuery(new URLSearchParams('from=2026-01-01&to=2027-06-01')).error);
  assert.ok(parsePublicEventsQuery(new URLSearchParams('date=2026-02-30')).error);
  assert.ok(parsePublicEventsQuery(new URLSearchParams('limit=abc')).error);
});

test('normalizes to an allowlist and builds URLs server-side', () => {
  const event = normalizeEvent({
    id: eventId,
    title: 'Back to Anos 80',
    category: 'concert',
    description: 'x'.repeat(900),
    city: 'Curitiba',
    venue_name: 'Jokers Pub',
    venue_address: 'Rua São Francisco, 164',
    starts_at: '2026-12-20T02:00:00Z',
    currency: 'BRL',
    lowest_price_minor: 4000,
    buyer_email: 'must-not-leak@example.com',
    attendees: [{ name: 'must not leak' }],
  }, { public_share_code: '0123456789ABCDEF', cover_image_path: 'org-1/cover.jpg' }, 'https://db.example');

  assert.equal(event.event_url, 'https://matchie.club/events/0123456789abcdef/back-to-anos-80');
  assert.equal(event.checkout_url, `https://app.matchie.club/events/${eventId}?ingressos&ref=public_api`);
  assert.equal(event.description.length, 500);
  assert.ok(!('buyer_email' in event));
  assert.ok(!('attendees' in event));
});

test('rejects invalid ids and path traversal in cover paths', () => {
  assert.equal(normalizeEvent({ id: 'not-a-uuid' }, null, 'https://db.example'), null);
  const event = normalizeEvent(
    { id: eventId, title: 'Show' },
    { public_share_code: '0123456789abcdef', cover_image_path: '../secret.jpg' },
    'https://db.example',
  );
  assert.equal(event.cover_url, null);
});

test('handler returns cached JSON with at most two RPCs', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_PUBLISHABLE_KEY };
  process.env.SUPABASE_URL = 'https://db.example';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'test-publishable-key';
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls += 1;
    const rpc = new URL(url).pathname.split('/').at(-1);
    const body = rpc === 'search_public_event_share_directory'
      ? [{ event_id: eventId, public_share_code: '0123456789abcdef', cover_image_path: 'a/b.jpg' }]
      : [{
        id: eventId, title: 'Back to Anos 80', category: 'concert', city: 'Curitiba',
        venue_name: 'Jokers Pub', starts_at: '2026-12-20T02:00:00Z', currency: 'BRL',
        lowest_price_minor: 4000, total_count: 1,
      }];
    return { ok: true, json: async () => body };
  };
  try {
    const res = mockResponse();
    await handler({
      method: 'GET',
      url: '/api/public-events?city=Curitiba&category=concert',
      headers: { 'x-forwarded-for': '203.0.113.10' },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(calls, 2);
    assert.match(res.headers['Cache-Control'], /s-maxage=120/);
    assert.equal(res.body.events[0].event_url, 'https://matchie.club/events/0123456789abcdef/back-to-anos-80');
    assert.equal(res.body.next_offset, null);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('SUPABASE_URL', originalEnv.url);
    restoreEnv('SUPABASE_PUBLISHABLE_KEY', originalEnv.key);
  }
});

test('handler rejects junk params without calling the database', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error('must not be called'); };
  try {
    const res = mockResponse();
    await handler({
      method: 'GET',
      url: '/api/public-events?cachebust=123456',
      headers: { 'x-forwarded-for': '203.0.113.11' },
    }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function mockResponse() {
  return {
    headers: {},
    statusCode: 0,
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; },
  };
}

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test('preview links cannot navigate to live app or public event pages', () => {
  const old = Object.fromEntries(['VERCEL_ENV', 'VERCEL_URL'].map(k => [k, process.env[k]]));
  try {
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_URL = 'role-site-test-eyby.vercel.app';
    const e = normalizeEvent({id:eventId, title:'QA'}, {public_share_code:'0123456789abcdef'}, 'https://db.example');
    assert.equal(e.event_url, 'https://role-site-test-eyby.vercel.app/events/0123456789abcdef/qa');
    assert.equal(e.checkout_url, `https://staging-app.matchie.events/events/${eventId}?ingressos&ref=public_api`);
  } finally {
    for (const [key,value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
