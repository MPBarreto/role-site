import { isPreview, previewSiteOrigin, publicBackendUrl, STAGING_APP_ORIGIN } from '../deployment-environment.js';
// Public, read-only event search for AI agents and integrations.
//
// Security / cost model:
// - Only public projections are called, with the publishable (anon) key.
//   Never service_role, never base tables, never attendee/social data.
// - At most 2 RPCs per cache miss, each with a hard timeout. No N+1.
// - Strict parameter allowlist + length/range caps, so junk query strings
//   are rejected before any database call and cannot amplify cost.
// - CDN cache (s-maxage + stale-while-revalidate + stale-if-error) absorbs
//   repeat traffic; the per-IP limiter below only guards cache misses.
//   It is per-instance (best effort) — the hard limit belongs in the
//   Vercel Firewall (WAF rate-limit rule on /api/public-events).
// - Output is an allowlist of fields; URLs are built server-side from
//   validated ids/codes only.

const CATEGORIES = new Set([
  'party', 'concert', 'club', 'bar', 'rooftop',
  'samba_pagode', 'sertanejo', 'electronic', 'comedy',
]);
const ALLOWED_PARAMS = new Set(['q', 'city', 'category', 'date', 'from', 'to', 'limit', 'offset']);
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50; // matches the clamp inside search_public_event_directory
const MAX_OFFSET = 10000;
const MAX_TEXT_LENGTH = 120;
const MAX_DATE_RANGE_DAYS = 366;
const RPC_TIMEOUT_MS = 2500;
const CACHE_CONTROL = 'public, max-age=0, s-maxage=120, stale-while-revalidate=600, stale-if-error=86400';
const SITE_ORIGIN = 'https://matchie.club';
const APP_ORIGIN = 'https://app.matchie.club';
const EVENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARE_CODE_PATTERN = /^[0-9a-f]{16}$/i;

// Best-effort per-instance limiter for cache misses. Bounded map so the
// limiter itself cannot be turned into a memory-exhaustion vector.
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_WINDOW = 60;
const RATE_MAX_TRACKED_IPS = 10_000;
const rateBuckets = globalThis.__matchiePublicEventsRate || new Map();
globalThis.__matchiePublicEventsRate = rateBuckets;

function rateLimit(ip) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.startedAt >= RATE_WINDOW_MS) {
    if (rateBuckets.size >= RATE_MAX_TRACKED_IPS) {
      for (const [key, value] of rateBuckets) {
        if (now - value.startedAt >= RATE_WINDOW_MS) rateBuckets.delete(key);
      }
      if (rateBuckets.size >= RATE_MAX_TRACKED_IPS) return true; // fail open; CDN+WAF are the hard limits
    }
    rateBuckets.set(ip, { startedAt: now, count: 1 });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= RATE_MAX_PER_WINDOW;
}

function getIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim().slice(0, 64);
  return req.socket?.remoteAddress || 'unknown';
}

function queryParams(req) {
  try {
    return new URL(req.url || '/', SITE_ORIGIN).searchParams;
  } catch {
    return new URLSearchParams();
  }
}

function isDateKey(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function addDays(dateKey, days) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

// Event dates follow Brazil's primary event timezone, same as /events.
function dayStartIso(dateKey) {
  return new Date(`${dateKey}T00:00:00-03:00`).toISOString();
}

export function parsePublicEventsQuery(params) {
  for (const key of params.keys()) {
    if (!ALLOWED_PARAMS.has(key)) return { error: `Parâmetro não suportado: ${key}` };
  }
  const text = (key) => {
    const value = (params.get(key) || '').trim();
    return value.length > MAX_TEXT_LENGTH ? null : value;
  };
  const q = text('q');
  const city = text('city');
  if (q === null || city === null) return { error: 'Texto de busca muito longo.' };

  const category = (params.get('category') || '').trim();
  if (category && !CATEGORIES.has(category)) return { error: 'Categoria inválida.' };

  const date = (params.get('date') || '').trim();
  const from = (params.get('from') || '').trim();
  const to = (params.get('to') || '').trim();
  for (const value of [date, from, to]) {
    if (value && !isDateKey(value)) return { error: 'Data inválida. Use AAAA-MM-DD.' };
  }
  if (date && (from || to)) return { error: 'Use date ou from/to, não os dois.' };

  let startsAtFrom = null;
  let startsAtBefore = null;
  if (date) {
    startsAtFrom = dayStartIso(date);
    startsAtBefore = dayStartIso(addDays(date, 1));
  } else if (from || to) {
    const rangeFrom = from || to;
    const rangeTo = to || from;
    if (rangeTo < rangeFrom) return { error: 'Intervalo de datas inválido.' };
    const days = (Date.parse(rangeTo) - Date.parse(rangeFrom)) / 86_400_000;
    if (days > MAX_DATE_RANGE_DAYS) return { error: 'Intervalo máximo de 366 dias.' };
    startsAtFrom = dayStartIso(rangeFrom);
    startsAtBefore = dayStartIso(addDays(rangeTo, 1));
  }

  const limitRaw = params.get('limit');
  const offsetRaw = params.get('offset');
  if (limitRaw !== null && !/^\d{1,3}$/.test(limitRaw)) return { error: 'limit inválido.' };
  if (offsetRaw !== null && !/^\d{1,6}$/.test(offsetRaw)) return { error: 'offset inválido.' };
  const limit = Math.max(1, Math.min(Number(limitRaw ?? DEFAULT_LIMIT), MAX_LIMIT));
  const offset = Math.max(0, Math.min(Number(offsetRaw ?? 0), MAX_OFFSET));

  return { q, city, category, startsAtFrom, startsAtBefore, limit, offset };
}

async function callRpc(baseUrl, key, functionName, body) {
  const response = await fetch(`${baseUrl}/rest/v1/rpc/${functionName}`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`rpc_${functionName}_${response.status}`);
  const rows = await response.json();
  return Array.isArray(rows) ? rows.slice(0, MAX_LIMIT) : [];
}

function slugify(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 96).replace(/-+$/g, '');
}

function publicCoverUrl(baseUrl, path) {
  if (typeof path !== 'string' || !path.trim() || path.split('/').some((segment) => segment === '..')) return null;
  const encodedPath = path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  return `${baseUrl}/storage/v1/object/public/role-event-covers/${encodedPath}`;
}

function truncate(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed || null;
}

export function normalizeEvent(event, share, baseUrl) {
  const appOrigin = isPreview() ? STAGING_APP_ORIGIN : APP_ORIGIN;
  const siteOrigin = isPreview() ? previewSiteOrigin() : SITE_ORIGIN;
  const id = EVENT_ID_PATTERN.test(String(event.id || '')) ? event.id : null;
  if (!id) return null;
  const shareCode = SHARE_CODE_PATTERN.test(String(share?.public_share_code || ''))
    ? share.public_share_code.toLowerCase()
    : null;
  const lowestPriceMinor = event.lowest_price_minor === null || event.lowest_price_minor === undefined
    ? null
    : Number(event.lowest_price_minor);
  return {
    id,
    title: truncate(event.title, 200),
    category: CATEGORIES.has(event.category) ? event.category : null,
    description: truncate(event.description, 500),
    city: truncate(event.city, 120),
    venue_name: truncate(event.venue_name, 200),
    venue_address: truncate(event.venue_address, 300),
    starts_at: event.starts_at || null,
    ends_at: event.ends_at || null,
    timezone: truncate(event.event_timezone, 64) || 'America/Sao_Paulo',
    currency: /^[A-Z]{3}$/.test(String(event.currency || '')) ? event.currency : 'BRL',
    // Lowest listed ticket price ("a partir de"). The final total, with
    // fees, is confirmed at checkout — never present this as the total.
    lowest_price_minor: Number.isFinite(lowestPriceMinor) && lowestPriceMinor >= 0 ? lowestPriceMinor : null,
    cover_url: publicCoverUrl(baseUrl, share?.cover_image_path),
    event_url: shareCode
      ? `${siteOrigin}/events/${shareCode}/${slugify(event.title) || 'evento'}`
      : `${appOrigin}/events/${id}`,
    checkout_url: `${appOrigin}/events/${id}?ingressos&ref=public_api`,
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const parsed = parsePublicEventsQuery(queryParams(req));
  if (parsed.error) {
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60');
    return res.status(400).json({ error: parsed.error });
  }

  if (!rateLimit(getIp(req))) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'Muitas consultas. Tente novamente em instantes.' });
  }

  const baseUrl = publicBackendUrl();
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || '';
  if (!baseUrl || !publishableKey) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Retry-After', '30');
    return res.status(503).json({ error: 'Busca temporariamente indisponível.' });
  }

  try {
    // Two bounded RPCs in parallel: filtered directory (price, filters) and
    // share directory (public page code + cover). No per-event detail calls.
    const [rows, shareRows] = await Promise.all([
      callRpc(baseUrl, publishableKey, 'search_public_event_directory', {
        p_search: parsed.q || null,
        p_city: parsed.city || null,
        p_category: parsed.category || null,
        p_starts_at_from: parsed.startsAtFrom,
        p_starts_at_before: parsed.startsAtBefore,
        p_limit: parsed.limit,
        p_offset: parsed.offset,
      }),
      callRpc(baseUrl, publishableKey, 'search_public_event_share_directory', {
        p_search: parsed.q || null,
        p_limit: 48,
        p_offset: 0,
      }).catch(() => []),
    ]);

    const shareById = new Map(shareRows.map((event) => [event.event_id, event]));
    const events = rows
      .map((event) => normalizeEvent(event, shareById.get(event.id), baseUrl))
      .filter(Boolean);
    const total = Number(rows[0]?.total_count || events.length);
    const nextOffset = parsed.offset + rows.length;

    res.setHeader('Cache-Control', CACHE_CONTROL);
    return res.status(200).json({
      events,
      total: Number.isFinite(total) ? total : events.length,
      limit: parsed.limit,
      offset: parsed.offset,
      next_offset: nextOffset < total ? nextOffset : null,
      retrieved_at: new Date().toISOString(),
      note: 'lowest_price_minor é o menor preço de ingresso listado; o total final, com taxas, é confirmado no checkout. Disponibilidade não é reserva.',
    });
  } catch (error) {
    console.error('[api/public-events] Supabase request failed:', error instanceof Error ? error.message : 'unknown error');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Retry-After', '30');
    return res.status(502).json({ error: 'Busca temporariamente indisponível.' });
  }
}
