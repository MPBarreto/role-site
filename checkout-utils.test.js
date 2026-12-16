import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECKOUT_ATTEMPT_KEY,
  getCheckoutAttemptId,
  getOrderReturnState,
  getStorePlatform,
  isPaymentIntentFormStatus,
  normalizeCheckoutCart,
  restoreCheckoutCartForOrder,
  resolvePaymentAmounts,
} from './checkout-utils.js';

const eventId = '11111111-1111-4111-8111-111111111111';
const ticketId = '22222222-2222-4222-8222-222222222222';
const attemptId = '33333333-3333-4333-8333-333333333333';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    values,
  };
}

test('validates a stored cart and strips unsafe return routes', () => {
  assert.deepEqual(normalizeCheckoutCart({
    eventId,
    items: [{ ticketTypeId: ticketId, quantity: 2 }],
    returnPath: '//evil.test',
  }), { eventId, items: [{ ticketTypeId: ticketId, quantity: 2 }], returnPath: '/events' });
  assert.equal(normalizeCheckoutCart({ eventId, items: [{ ticketTypeId: ticketId, quantity: 11 }] }), null);
  assert.equal(normalizeCheckoutCart({ eventId, items: [{ ticketTypeId: ticketId, quantity: 1 }, { ticketTypeId: ticketId, quantity: 1 }] }), null);
});

test('restores the order cart for a retry after returning to checkout status', () => {
  const order = {
    event_id: eventId,
    items: [{ ticket_type_id: ticketId, quantity: 2 }],
  };
  assert.deepEqual(restoreCheckoutCartForOrder(order, null), {
    eventId,
    items: [{ ticketTypeId: ticketId, quantity: 2 }],
    returnPath: '/events',
  });
  assert.deepEqual(restoreCheckoutCartForOrder(order, {
    eventId,
    items: [{ ticketTypeId: ticketId, quantity: 1 }],
    returnPath: `/events/${'a'.repeat(16)}/show-teste`,
  }), {
    eventId,
    items: [{ ticketTypeId: ticketId, quantity: 2 }],
    returnPath: `/events/${'a'.repeat(16)}/show-teste`,
  });
  assert.equal(restoreCheckoutCartForOrder({ ...order, event_id: 'invalid' }, null), null);
});

test('persists an idempotency key for the same cart and rotates it for a changed cart', () => {
  const storage = memoryStorage();
  assert.equal(getCheckoutAttemptId({ eventId, items: [{ ticketTypeId: ticketId, quantity: 1 }] }, storage, () => attemptId), attemptId);
  assert.equal(JSON.parse(storage.getItem(CHECKOUT_ATTEMPT_KEY)).id, attemptId);
  assert.equal(getCheckoutAttemptId({ eventId, items: [{ ticketTypeId: ticketId, quantity: 1 }] }, storage, () => eventId), attemptId);
  assert.equal(getCheckoutAttemptId({ eventId, items: [{ ticketTypeId: ticketId, quantity: 2 }] }, storage, () => eventId), eventId);
});

test('only identifies success after the backend reports paid and at least one valid ticket', () => {
  assert.equal(getOrderReturnState({ status: 'paid', tickets: [{ status: 'valid' }] }), 'paid');
  assert.equal(getOrderReturnState({ status: 'paid', tickets: [] }), 'paid_pending_tickets');
  assert.equal(getOrderReturnState({ status: 'pending_payment', reservation_state: 'released' }), 'expired');
  assert.equal(getOrderReturnState({ status: 'failed', reservation_state: 'payment_session_expired' }), 'expired');
  assert.equal(getOrderReturnState({ status: 'pending_payment', reservation_state: 'active', reservation_expires_at: '2020-01-01T00:00:00Z' }), 'pending');
  assert.equal(getOrderReturnState({ status: 'refund_required', reservation_state: 'released' }), 'refund_required');
  assert.equal(getOrderReturnState({ status: 'refunded', reservation_state: 'released' }), 'refunded');
  assert.equal(getOrderReturnState({ status: 'partially_refunded', reservation_state: 'committed' }), 'partially_refunded');
  assert.equal(getOrderReturnState({ status: 'disputed', reservation_state: 'committed' }), 'disputed');
  assert.equal(getOrderReturnState({ status: 'cancelled', reservation_state: 'released' }), 'cancelled');
  assert.equal(getOrderReturnState({ status: 'pending_payment', last_payment_failure_at: '2026-12-14T10:00:00Z' }), 'declined');
  assert.equal(getOrderReturnState({ status: 'pending_payment', reservation_state: 'released', last_payment_failure_at: '2026-12-14T10:00:00Z' }), 'declined');
  assert.equal(getOrderReturnState({ status: 'pending_payment' }), 'pending');
});

test('recognizes only Stripe payment intent states that can display the payment form', () => {
  assert.equal(isPaymentIntentFormStatus('requires_payment_method'), true);
  assert.equal(isPaymentIntentFormStatus('succeeded'), false);
});

test('chooses the app store for iOS, including iPads using desktop browsing mode', () => {
  assert.equal(getStorePlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }), 'ios');
  assert.equal(getStorePlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)', platform: 'MacIntel', maxTouchPoints: 5 }), 'ios');
  assert.equal(getStorePlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)' }), 'android');
  assert.equal(getStorePlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)', platform: 'MacIntel', maxTouchPoints: 0 }), 'other');
});

test('uses the active reservation quote when an older checkout response omits amount and currency', () => {
  const quote = { total_minor: 6600, currency: 'USD' };
  assert.deepEqual(resolvePaymentAmounts({}, quote), { amountMinor: 6600, currency: 'USD' });
  assert.deepEqual(resolvePaymentAmounts({ amount_minor: 6600, currency: 'USD' }, quote), { amountMinor: 6600, currency: 'USD' });
  assert.equal(resolvePaymentAmounts({ amount_minor: 6500 }, quote), null);
  assert.equal(resolvePaymentAmounts({ currency: 'BRL' }, quote), null);
  assert.equal(resolvePaymentAmounts({ amount_minor: null }, quote), null);
});
