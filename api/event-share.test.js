import test from 'node:test';
import assert from 'node:assert/strict';
import eventShareHandler from './event-share.js';

const eventId = 'c2e7828b-5535-4cc5-8748-253a59392c6b';

test('renders an on-site checkout route and the venue map after the event description', async () => {
  const response = await renderEventSharePage('org-1/venues/venue-1/venue-map/map-1.jpg');

  assert.equal(response.statusCode, 200);
  assert.match(response.body, /data-ticket-checkout-link href="\/checkout"/);
  assert.doesNotMatch(response.body, /data-app-url|staging-app\.matchie\.events|app\.matchie\.events/);
  assert.match(response.body, /data-ticket-checkout/);
  assert.match(response.body, /data-account-modal-context="event"/);
  assert.match(response.body, /data-open-account-modal/);
  assert.match(response.body, /href="\/account-modal\.css"/);
  assert.match(response.body, /Compra pelo navegador/);
  assert.match(response.body, /Acesso à pista/);
  assert.match(response.body, /data-purchase-multiple="2"/);
  assert.match(response.body, /Disponível em grupos de 2/);
  assert.match(response.body, /Adicionar 2 ingressos/);
  assert.match(response.body, /Últimas unidades/);
  assert.match(response.body, /Esgotado/);
  assert.match(response.body, /Reservado/);
  assert.match(response.body, /data-ticket-state="reserved"/);
  assert.match(response.body, /Outra compra está finalizando/);
  assert.match(response.body, /\.ticket-option-heading\{[^}]*width:100%/);
  assert.match(response.body, /\.ticket-availability\{[^}]*margin-left:auto/);
  assert.match(response.body, /\.ticket-checkout\{width:430px;max-width:100%;justify-self:end/);
  assert.match(response.body, /@media\(max-width:1040px\)\{\.ticket-checkout\{width:100%;justify-self:stretch\}\}/);
  assert.match(response.body, /Continuar no checkout seguro/);
  assert.match(response.body, /event-ticket-checkout\.js/);
  assert.match(response.body, /account-modal\.js/);
  assert.ok(response.body.indexOf('class="event-purchase-column"') < response.body.indexOf('data-ticket-checkout'));
  assert.ok(response.body.indexOf('data-ticket-checkout') < response.body.indexOf('class="details-copy"'));
  assert.match(response.body, /<h2>Sobre o evento<\/h2>[\s\S]*<section class="venue-map"/);
  assert.match(response.body, /Mapa do local/);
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
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';

  globalThis.fetch = async (url) => {
    const rpc = new URL(url).pathname.split('/').at(-1);
    const responseBody = rpc === 'get_public_event_share_page'
      ? [{
        event_id: eventId,
        title: 'Noite de teste',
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
            { id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', name: 'Pista', description: 'Acesso à pista', price_minor: 12000, availability: 'low', max_per_checkout: 4, purchase_multiple: 2, display_order: 1, sales_end_at: '2026-11-30T23:59:00Z' },
            { id: 'f47ac10b-58cc-4372-a567-0e02b2c3d480', name: 'Mezanino', description: '', price_minor: 18000, availability: 'sold_out', max_per_checkout: 2, display_order: 2, sales_end_at: null },
            { id: 'f47ac10b-58cc-4372-a567-0e02b2c3d481', name: 'Camarote', description: '', price_minor: 24000, availability: 'sold_out', ticket_state: 'reserved', max_per_checkout: 2, display_order: 3, sales_end_at: null },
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
