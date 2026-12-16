import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCheckoutContinuationUrl, buildResumeItems, buildResumedCheckoutUrl, getNextTicketQuantity, isUsableQuote, persistPendingCheckout } from './event-ticket-checkout.js';
import { buildAccountModalUrl } from './account-modal.js';

const firstId = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
const secondId = 'f47ac10b-58cc-4372-a567-0e02b2c3d480';

test('continues to the same-site checkout route', () => {
  const rows = [
    { ticketTypeId: firstId, quantity: 2 },
    { ticketTypeId: secondId, quantity: 1 },
  ];
  assert.equal(buildResumedCheckoutUrl(rows), '/checkout');
});

test('continues to checkout after authentication only when a purchase was waiting', () => {
  const rows = [{ ticketTypeId: firstId, quantity: 2 }];
  assert.equal(buildCheckoutContinuationUrl(rows, true), '/checkout');
  assert.equal(buildCheckoutContinuationUrl(rows, false), null);
  assert.equal(buildCheckoutContinuationUrl([], true), null);
});

test('keeps login and signup inside the current home or event page context', () => {
  assert.equal(buildAccountModalUrl('/signin', 'event'), '/signin?modal=event');
  assert.equal(buildAccountModalUrl('/signup?account_exists=1', 'event'), '/signup?account_exists=1&modal=event');
  assert.equal(buildAccountModalUrl('/verify-email?step=signup', 'home'), '/verify-email?step=signup&modal=home');
  assert.equal(buildAccountModalUrl('https://outside.example/signin', 'event'), '/signin?modal=event');
  assert.equal(buildAccountModalUrl('/signin', 'unsupported'), null);
});

test('rejects invalid or over-limit selections before building a checkout route', () => {
  assert.deepEqual(buildResumeItems([{ ticketTypeId: 'ticket', quantity: 1 }]), []);
  assert.equal(buildResumedCheckoutUrl([{ ticketTypeId: firstId, quantity: 11 }]), null);
  assert.deepEqual(buildResumeItems([
    { ticketTypeId: firstId, quantity: 6 },
    { ticketTypeId: secondId, quantity: 5 },
  ]), []);
});

test('persists only bounded event and ticket selection data outside the URL', () => {
  let storedKey = '';
  let storedValue = '';
  const storage = { setItem(key, value) { storedKey = key; storedValue = value; } };
  const eventId = 'c2e7828b-5535-4cc5-8748-253a59392c6b';
  const rows = [{ ticketTypeId: firstId, quantity: 2 }];
  assert.equal(persistPendingCheckout(eventId, rows, '/events/0123456789abcdef/night-show', storage), true);
  assert.equal(storedKey, 'matchie.checkout-cart.v1');
  assert.deepEqual(JSON.parse(storedValue), {
    eventId,
    items: rows,
    returnPath: '/events/0123456789abcdef/night-show',
  });
  assert.equal(persistPendingCheckout('invalid', rows, '/events', storage), false);
  assert.equal(persistPendingCheckout(eventId, rows, 'https://evil.example', storage), true);
  assert.equal(JSON.parse(storedValue).returnPath, '/events');
});

test('accepts only internally consistent advisory quotes', () => {
  const selection = [{ ticketTypeId: firstId, quantity: 2 }];
  const quote = {
    event_id: 'c2e7828b-5535-4cc5-8748-253a59392c6b',
    currency: 'BRL',
    items: [{ ticket_type_id: firstId, name: 'Pista', unit_price_minor: 10000, quantity: 2, line_total_minor: 20000 }],
    subtotal_minor: 20000,
    role_fee_minor: 2000,
    discount_minor: 0,
    total_minor: 22000,
    is_advisory: true,
  };
  assert.equal(isUsableQuote(quote, quote.event_id, selection), true);
  assert.equal(isUsableQuote(quote, quote.event_id, selection, 'BRL'), true);
  assert.equal(isUsableQuote(quote, quote.event_id, selection, 'USD'), false);
  assert.equal(isUsableQuote({ ...quote, total_minor: 1 }, quote.event_id, selection), false);
  assert.equal(isUsableQuote(quote, 'bad-event', selection), false);
});

test('increments and decrements ticket quantities by the purchase multiple within per-ticket and order limits', () => {
  assert.equal(getNextTicketQuantity(0, 1, 2, 6, 0), 2);
  assert.equal(getNextTicketQuantity(2, 1, 2, 6, 2), 4);
  assert.equal(getNextTicketQuantity(4, 1, 2, 5, 4), 4);
  assert.equal(getNextTicketQuantity(4, 1, 2, 10, 9), 4);
  assert.equal(getNextTicketQuantity(4, -1, 2, 10, 4), 2);
  assert.equal(getNextTicketQuantity(1, -1, 2, 10, 1), 0);
});
