import { sameRequestOrigin } from '../request-origin.js';
import { getPublicSupabaseConfig } from './supabase-public-config.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_TICKETS_PER_ORDER = 10;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  }
  if (!sameRequestOrigin(req)) return res.status(403).json({ error: 'origin_not_allowed' });

  const authorization = bearerHeader(req.headers?.authorization);
  if (!authorization) return res.status(401).json({ error: 'authentication_required' });

  const body = parseBody(req.body);
  if (!isValidRequest(body)) return res.status(400).json({ error: 'checkout_request_invalid' });

  const { supabaseUrl, publishableKey } = getPublicSupabaseConfig();
  if (!supabaseUrl || !publishableKey) return res.status(503).json({ error: 'checkout_service_unavailable' });

  try {
    const upstream = await fetch(`${supabaseUrl}/functions/v1/event-checkout`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: authorization,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    const payload = await upstream.json().catch(() => null);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(502).json({ error: 'checkout_service_unavailable' });
    }
    const retryAfter = upstream.headers?.get?.('Retry-After');
    if (retryAfter && /^\d{1,3}$/.test(retryAfter)) res.setHeader('Retry-After', retryAfter);
    return res.status(upstream.status).json(payload);
  } catch {
    return res.status(502).json({ error: 'checkout_service_unavailable' });
  }
}

function bearerHeader(value) {
  if (typeof value !== 'string' || value.length > 8192 || !/^Bearer\s+\S+$/i.test(value)) return '';
  return value;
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
      || !UUID_PATTERN.test(value.event_id || '')
      || !UUID_PATTERN.test(value.checkout_attempt_id || '')
      || (value.edit_source_order_id != null && !UUID_PATTERN.test(value.edit_source_order_id))
      || !Array.isArray(value.items) || value.items.length === 0 || value.items.length > MAX_TICKETS_PER_ORDER) return false;
  let total = 0;
  const seen = new Set();
  for (const item of value.items) {
    if (!item || typeof item !== 'object'
        || !UUID_PATTERN.test(item.ticket_type_id || '')
        || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_TICKETS_PER_ORDER
        || seen.has(item.ticket_type_id)) return false;
    seen.add(item.ticket_type_id);
    total += item.quantity;
    if (total > MAX_TICKETS_PER_ORDER) return false;
  }
  if (value.coupon_code != null && (typeof value.coupon_code !== 'string' || value.coupon_code.length > 64)) return false;
  if (value.edit_source_order_id != null && typeof value.edit_source_order_id !== 'string') return false;
  return true;
}
