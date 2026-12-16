export const CHECKOUT_CART_KEY = 'matchie.checkout-cart.v1';
export const CHECKOUT_ATTEMPT_KEY = 'matchie.checkout-attempt.v1';
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeCheckoutCart(value) {
  let cart = value;
  if (typeof value === 'string') {
    try { cart = JSON.parse(value); } catch { return null; }
  }
  if (!cart || typeof cart !== 'object' || Array.isArray(cart)
      || typeof cart.eventId !== 'string' || !UUID_PATTERN.test(cart.eventId)
      || !Array.isArray(cart.items) || cart.items.length < 1 || cart.items.length > 10) return null;

  const seen = new Set();
  let total = 0;
  const items = [];
  for (const row of cart.items) {
    if (!row || typeof row !== 'object' || Array.isArray(row)
        || typeof row.ticketTypeId !== 'string' || !UUID_PATTERN.test(row.ticketTypeId)
        || seen.has(row.ticketTypeId)
        || !Number.isSafeInteger(row.quantity) || row.quantity < 1 || row.quantity > 10) return null;
    seen.add(row.ticketTypeId);
    total += row.quantity;
    if (total > 10) return null;
    items.push({ ticketTypeId: row.ticketTypeId, quantity: row.quantity });
  }

  const returnPath = typeof cart.returnPath === 'string'
    && /^\/events\/[0-9a-f]{16}\/[a-z0-9-]+$/i.test(cart.returnPath)
    ? cart.returnPath
    : '/events';
  return { eventId: cart.eventId, items, returnPath };
}

export function restoreCheckoutCartForOrder(order, savedCart) {
  if (!order || typeof order !== 'object' || !UUID_PATTERN.test(order.event_id || '')
      || !Array.isArray(order.items) || order.items.length === 0) return null;
  const saved = normalizeCheckoutCart(savedCart);
  const items = order.items.map((item) => ({
    ticketTypeId: item?.ticket_type_id,
    quantity: item?.quantity,
  }));
  return normalizeCheckoutCart({
    eventId: order.event_id,
    items,
    returnPath: saved?.eventId === order.event_id ? saved.returnPath : '/events',
  });
}

export function getCheckoutAttemptId(cart, storage = globalThis.localStorage, createId = () => crypto.randomUUID()) {
  const normalized = normalizeCheckoutCart(cart);
  if (!normalized) return null;
  const signature = JSON.stringify([
    normalized.eventId,
    [...normalized.items].sort((a, b) => a.ticketTypeId.localeCompare(b.ticketTypeId)),
  ]);
  try {
    const saved = JSON.parse(storage.getItem(CHECKOUT_ATTEMPT_KEY) || 'null');
    if (saved?.signature === signature && UUID_PATTERN.test(saved?.id || '')) return saved.id;
    const id = createId();
    if (!UUID_PATTERN.test(id)) return null;
    storage.setItem(CHECKOUT_ATTEMPT_KEY, JSON.stringify({ signature, id }));
    return id;
  } catch {
    return null;
  }
}

export function getOrderReturnState(order) {
  if (!order || typeof order !== 'object') return 'unavailable';
  const tickets = Array.isArray(order.tickets) ? order.tickets : [];
  const hasValidTicket = tickets.some((ticket) => ticket?.status === 'valid');
  if (order.status === 'paid') return hasValidTicket ? 'paid' : 'paid_pending_tickets';
  if (order.status === 'refund_required') return 'refund_required';
  if (order.status === 'refunded') return 'refunded';
  if (order.status === 'partially_refunded') return 'partially_refunded';
  if (order.status === 'disputed') return 'disputed';
  if (order.status === 'cancelled') return 'cancelled';
  if (order.last_payment_failure_at) return 'declined';
  if (['released', 'payment_session_expired'].includes(order.reservation_state)) return 'expired';
  if (order.status === 'failed') return 'declined';
  return 'pending';
}

export function isPaymentIntentFormStatus(status) {
  return ['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(status);
}

export function getStorePlatform({ userAgent = '', platform = '', maxTouchPoints = 0 } = {}) {
  const platformDescription = `${userAgent} ${platform}`;
  if (/iPhone|iPad|iPod|iOS/i.test(platformDescription)
      || (/Mac/i.test(platform) && Number(maxTouchPoints) > 1)) return 'ios';
  if (/Android/i.test(platformDescription)) return 'android';
  return 'other';
}

export function resolvePaymentAmounts(response, reservationQuote) {
  if (!response || typeof response !== 'object' || !reservationQuote || typeof reservationQuote !== 'object') return null;
  const amountMinor = response.amount_minor === undefined
    ? reservationQuote.total_minor
    : response.amount_minor;
  const currency = response.currency === undefined
    ? reservationQuote.currency
    : response.currency;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0
      || !['BRL', 'USD', 'EUR'].includes(currency)
      || amountMinor !== reservationQuote.total_minor
      || currency !== reservationQuote.currency) return null;
  return { amountMinor, currency };
}
