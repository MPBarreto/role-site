import { sameRequestOrigin } from '../request-origin.js';
import { getPublicSupabaseConfig } from './supabase-public-config.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_TICKETS_PER_ORDER = 10;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  }
  if (!sameRequestOrigin(req)) return res.status(403).json({ error: 'origin_not_allowed' });

  const body = parseBody(req.body);
  if (!isValidRequest(body)) return res.status(400).json({ error: 'ticket_selection_invalid' });

  const { supabaseUrl, publishableKey } = getPublicSupabaseConfig();
  if (!supabaseUrl || !publishableKey) return res.status(503).json({ error: 'quote_service_unavailable' });

  try {
    const response = await fetch(`${supabaseUrl}/rest/v1/rpc/quote_event_order`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        p_event_id: body.eventId,
        p_items: body.items.map(({ ticketTypeId, quantity }) => ({
          ticket_type_id: ticketTypeId,
          quantity,
        })),
        p_coupon_code: null,
      }),
    });
    if (!response.ok) {
      return res.status(response.status === 400 || response.status === 404 ? 409 : 502)
        .json({ error: response.status === 400 || response.status === 404 ? 'quote_unavailable' : 'quote_service_unavailable' });
    }
    const quote = normalizeQuote(await response.json(), body);
    if (!quote) return res.status(502).json({ error: 'quote_response_invalid' });
    return res.status(200).json(quote);
  } catch {
    return res.status(502).json({ error: 'quote_service_unavailable' });
  }
}

function parseBody(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || value.length > 16_384) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isValidRequest(value) {
  if (!value || typeof value !== 'object'
      || typeof value.eventId !== 'string' || !UUID_PATTERN.test(value.eventId)
      || !Array.isArray(value.items) || value.items.length === 0 || value.items.length > MAX_TICKETS_PER_ORDER) return false;
  const seen = new Set();
  let quantityTotal = 0;
  for (const item of value.items) {
    if (!item || typeof item !== 'object'
        || typeof item.ticketTypeId !== 'string' || !UUID_PATTERN.test(item.ticketTypeId)
        || seen.has(item.ticketTypeId)
        || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_TICKETS_PER_ORDER) return false;
    seen.add(item.ticketTypeId);
    quantityTotal += item.quantity;
    if (quantityTotal > MAX_TICKETS_PER_ORDER) return false;
  }
  return true;
}

function safeMinor(value) {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function normalizeQuote(value, request) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || value.event_id !== request.eventId
      || !['BRL', 'USD', 'EUR'].includes(value.currency)
      || !Array.isArray(value.items) || value.items.length !== request.items.length) return null;
  const requested = new Map(request.items.map((item) => [item.ticketTypeId, item.quantity]));
  const items = [];
  for (const item of value.items) {
    const ticketTypeId = item?.ticket_type_id;
    const quantity = requested.get(ticketTypeId);
    const unitPrice = safeMinor(item?.unit_price_minor);
    const lineTotal = safeMinor(item?.line_total_minor);
    if (typeof ticketTypeId !== 'string' || quantity === undefined
        || item.quantity !== quantity || !Number.isSafeInteger(unitPrice)
        || !Number.isSafeInteger(lineTotal) || lineTotal !== unitPrice * quantity
        || typeof item.name !== 'string' || !item.name.trim()) return null;
    items.push({
      ticket_type_id: ticketTypeId,
      name: item.name,
      unit_price_minor: unitPrice,
      quantity,
      line_total_minor: lineTotal,
    });
    requested.delete(ticketTypeId);
  }
  const subtotal = safeMinor(value.subtotal_minor);
  const fee = safeMinor(value.role_fee_minor);
  const discount = safeMinor(value.discount_minor);
  const total = safeMinor(value.total_minor);
  if (requested.size || !Number.isSafeInteger(subtotal) || !Number.isSafeInteger(fee)
      || !Number.isSafeInteger(discount) || !Number.isSafeInteger(total)
      || subtotal !== items.reduce((sum, item) => sum + item.line_total_minor, 0)
      || total !== subtotal + fee - discount) return null;
  return {
    event_id: request.eventId,
    currency: value.currency,
    items,
    subtotal_minor: subtotal,
    role_fee_minor: fee,
    discount_minor: discount,
    total_minor: total,
    is_advisory: true,
  };
}
