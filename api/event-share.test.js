import test from 'node:test';
import assert from 'node:assert/strict';
import eventShareHandler, { buildEventAppUrl } from './event-share.js';

const eventId = 'c2e7828b-5535-4cc5-8748-253a59392c6b';

test('builds the canonical app event URL with ticket intent', () => {
  assert.equal(
    buildEventAppUrl(eventId),
    `https://app.matchie.club/events/${eventId}?ingressos`,
  );
});

test('supports an explicit app origin without changing the event id', () => {
  assert.equal(
    buildEventAppUrl(eventId, 'https://app-preview.example'),
    `https://app-preview.example/events/${eventId}?ingressos`,
  );
});

test('uses the canonical app origin for invalid configuration and rejects invalid event ids', () => {
  assert.equal(
    buildEventAppUrl(eventId, 'javascript:alert(1)'),
    `https://app.matchie.club/events/${eventId}?ingressos`,
  );
  assert.equal(buildEventAppUrl('25846ead121040c5'), null);
});

test('renders the event page CTA and venue map after the event description', async () => {
  const response = await renderEventSharePage('org-1/venues/venue-1/venue-map/map-1.jpg');

  assert.equal(response.statusCode, 200);
  assert.ok(response.body.includes('href="https://app.matchie.club/events/' + eventId + '?ingressos"'));
  assert.match(response.body, /Continuar para o checkout seguro/);
  assert.match(response.body, /Ingressos[\s\S]*Inteira[\s\S]*R\$\s*100,00/);
  assert.match(response.body, /max="6" step="2"/);
  assert.match(response.body, /class="ticket-availability is-available">Poucas unidades/);
  assert.match(response.body, /class="ticket-description">Acesso à pista &amp; área externa<\/p>/);
  assert.match(response.body, /data-ticket-step="-1"[\s\S]*?data-ticket-count>0<\/output>[\s\S]*?data-ticket-step="1"/);
  assert.match(response.body, /Exclusivo[\s\S]*Esgotado/);
  assert.match(response.body, /Sobre o evento<\/h2>[\s\S]*Local do evento<\/h2>[\s\S]*<section class="venue-map"/);
  assert.match(response.body, /Mapa do local/);
  assert.match(response.body, /<strong>Casa da Praça<\/strong>[\s\S]*<p>Rua Central, 12<\/p>[\s\S]*<p>Curitiba<\/p>/);
  assert.match(response.body, /event-map-button.*https:\/\/www\.google\.com\/maps/);
  assert.doesNotMatch(response.body, /Organizado por/);
  assert.match(response.body, /src="https:\/\/database\.example\/storage\/v1\/object\/public\/role-event-covers\/org-1\/venues\/venue-1\/venue-map\/map-1\.jpg"/);
});

test('omits the venue map section when the venue has no map', async () => {
  const response = await renderEventSharePage(null);

  assert.equal(response.statusCode, 200);
  assert.doesNotMatch(response.body, /class="venue-map"/);
});

async function renderEventSharePage(venueMapImagePath) {
  const originalFetch = globalThis.fetch;
  const originalEnvironment = {
    supabaseUrl: process.env.SUPABASE_URL,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
  };
  process.env.SUPABASE_URL = 'https://database.example';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'test-publishable-key';

  globalThis.fetch = async (url) => {
    const rpc = new URL(url).pathname.split('/').at(-1);
    const responseBody = rpc === 'get_public_event_share_page'
      ? [{
        event_id: eventId,
        title: 'Noite de teste',
        venue_name: 'Casa da Praça',
        venue_address: 'Rua Central, 12,',
        city: 'Curitiba',
        status: 'published',
        starts_at: '2026-12-01T22:00:00Z',
        event_timezone: 'America/Sao_Paulo',
        currency: 'BRL',
        public_share_code: '0123456789abcdef',
      }]
      : rpc === 'get_public_event_detail'
        ? [{ venue_map_image_path: venueMapImagePath }]
        : rpc === 'get_public_event_ticket_catalog'
          ? [
            { id: '12e7828b-5535-4cc5-8748-253a59392c6b', name: 'Inteira', description: 'Acesso à pista & área externa', price_minor: 10000, availability: 'low', max_per_checkout: 8, purchase_multiple: 2, sellable_quantity: 7 },
            { id: 'c2e7828b-5535-4cc5-8748-253a59392c6c', name: 'Exclusivo', price_minor: 12000, availability: 'sold_out' },
          ]
          : [{ id: eventId, lowest_price_minor: 10000 }];
    return { ok: true, json: async () => responseBody };
  };

  try {
    const response = {
      headers: {},
      statusCode: 0,
      body: '',
      setHeader(name, value) { this.headers[name] = value; },
      status(code) { this.statusCode = code; return this; },
      send(body) { this.body = body; return this; },
    };
    await eventShareHandler({
      method: 'GET',
      url: '/api/event-share?shareCode=0123456789abcdef',
      headers: { host: 'matchie.events' },
      query: { shareCode: '0123456789abcdef' },
    }, response);
    return response;
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnvironment.supabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalEnvironment.supabaseUrl;
    if (originalEnvironment.publishableKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = originalEnvironment.publishableKey;
  }
}

test('new marketing canonical also supports old inbound event links, and staging app link remains explicit', async () => {
  const response = await renderEventSharePage(null);
  assert.match(response.body, /canonical" href="https:\/\/matchie\.club\/events\/0123456789abcdef\//);
  assert.equal(buildEventAppUrl(eventId, 'https://staging-app.matchie.events'), `https://staging-app.matchie.events/events/${eventId}?ingressos`);
  assert.equal(buildEventAppUrl(eventId, 'https://app.matchie.events'), `https://app.matchie.events/events/${eventId}?ingressos`);
});

test('sitemap advertises new canonical with explicit legacy rollback and rejects fake domains', async () => {
  const {default: sitemapHandler} = await import('./sitemap.js');
  const before = process.env.EVENT_SHARE_ORIGIN;
  try {
    for(const [configured,expected] of [[undefined,'matchie.club'],['https://www.matchie.club','matchie.club'],['https://matchie.events','matchie.events'],['https://matchie.club.evil.test','matchie.club']]) {
      if(configured === undefined) delete process.env.EVENT_SHARE_ORIGIN; else process.env.EVENT_SHARE_ORIGIN=configured;
      const res={body:'',headers:{},statusCode:0,setHeader(k,v){this.headers[k]=v},status(v){this.statusCode=v;return this},send(v){this.body=v;return this}};
      await sitemapHandler({method:'GET',url:'/sitemap.xml?set=pages'},res);
      assert.equal(res.statusCode,200);
      assert.ok(res.body.includes(`<loc>https://${expected}/produtores</loc>`));
      assert.ok(!res.body.includes('evil.test'));
    }
  } finally {
    if(before === undefined)delete process.env.EVENT_SHARE_ORIGIN;else process.env.EVENT_SHARE_ORIGIN=before;
  }
});

test('preview uses staging DB and checkout, with noindex and official canonical', async () => {
  const old = Object.fromEntries(['VERCEL_ENV', 'VERCEL_URL', 'EVENT_APP_ORIGIN'].map(k => [k, process.env[k]]));
  try {
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_URL = 'role-site-test-eyby.vercel.app';
    process.env.EVENT_APP_ORIGIN = 'https://app.matchie.club';
    const response = await renderEventSharePage('qa/map.webp');
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['X-Robots-Tag'], 'noindex, nofollow');
    assert.match(response.body, /content="noindex,nofollow"/);
    assert.match(response.body, /canonical" href="https:\/\/matchie\.club\/events\//);
    assert.match(response.body, /href="https:\/\/staging-app\.matchie\.events\/events\//);
    assert.match(response.body, /href="https:\/\/staging-app\.matchie\.events\/tickets"/);
    assert.match(response.body, /data-share-url="https:\/\/role-site-test-eyby\.vercel\.app\/events\//);
    assert.match(response.body, /https:\/\/zilnfxbgzrwzqvspfkev\.supabase\.co\/storage/);
    assert.doesNotMatch(response.body, /href="https:\/\/app\.matchie\.club/);
  } finally {
    for (const [key,value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
