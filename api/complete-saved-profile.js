import { sameRequestOrigin } from '../request-origin.js';
import { getPublicSupabaseConfig } from './supabase-public-config.js';

const REQUIRED_GENDERS = new Set(['female', 'male', 'non_binary', 'prefer_not_to_say']);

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

  const { supabaseUrl, publishableKey } = getPublicSupabaseConfig();
  if (!supabaseUrl || !publishableKey) return res.status(503).json({ error: 'profile_service_unavailable' });

  try {
    const headers = {
      apikey: publishableKey,
      Authorization: authorization,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    const userResult = await callSupabase(supabaseUrl, '/auth/v1/user', { headers });
    if (!userResult.ok) return res.status(userResult.status === 401 ? 401 : 502).json({ error: 'authentication_required' });
    const user = userResult.body;
    if (!user || typeof user.id !== 'string' || !user.email_confirmed_at) {
      return res.status(401).json({ error: 'authentication_required' });
    }

    const userId = encodeURIComponent(user.id);
    const [profileResult, preferenceResult, documentResult] = await Promise.all([
      callSupabase(supabaseUrl, `/rest/v1/profiles?select=first_name,last_name,birth_date,phone,terms_accepted_at&user_id=eq.${userId}&limit=1`, { headers }),
      callSupabase(supabaseUrl, `/rest/v1/member_profile_preferences?select=gender&user_id=eq.${userId}&limit=1`, { headers }),
      callSupabase(supabaseUrl, '/rest/v1/rpc/get_my_identity_document', { method: 'POST', headers, body: '{}' }),
    ]);
    if (![profileResult, preferenceResult, documentResult].every((result) => result.ok)) {
      return res.status(502).json({ error: 'profile_service_unavailable' });
    }

    const profile = Array.isArray(profileResult.body) ? profileResult.body[0] : null;
    const preferences = Array.isArray(preferenceResult.body) ? preferenceResult.body[0] : null;
    const document = Array.isArray(documentResult.body) ? documentResult.body[0] : null;
    const ready = profile
      && typeof profile.first_name === 'string' && profile.first_name.trim()
      && typeof profile.last_name === 'string' && profile.last_name.trim()
      && typeof profile.birth_date === 'string'
      && profile.terms_accepted_at
      && preferences && REQUIRED_GENDERS.has(preferences.gender)
      && document && typeof document.document_type === 'string' && typeof document.number_last_digits === 'string';
    if (!ready) return res.status(409).json({ error: 'profile_completion_required' });

    const completionResult = await callSupabase(supabaseUrl, '/rest/v1/rpc/complete_member_profile', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        p_first_name: profile.first_name,
        p_last_name: profile.last_name,
        p_birth_date: profile.birth_date,
        p_gender: preferences.gender,
        p_phone: profile.phone || null,
        p_terms_accepted: true,
        // An empty number tells the canonical RPC to retain the encrypted saved document.
        p_identity_documents_type: null,
        p_identity_documents_number: null,
      }),
    });
    if (!completionResult.ok) {
      if ([400, 403, 409, 422].includes(completionResult.status)) {
        return res.status(409).json({ error: 'profile_completion_required' });
      }
      return res.status(502).json({ error: 'profile_service_unavailable' });
    }
    // The canonical app RPC returns void. PostgREST serializes that as null;
    // older deployed variants may return the literal completion marker.
    if (completionResult.body !== null && completionResult.body !== 'completed') {
      return res.status(502).json({ error: 'profile_completion_unconfirmed' });
    }
    return res.status(200).json({ status: 'completed' });
  } catch {
    return res.status(502).json({ error: 'profile_service_unavailable' });
  }
}

async function callSupabase(baseUrl, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers: options.headers,
    ...(options.body === undefined ? {} : { body: options.body }),
    cache: 'no-store',
  });
  const body = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, body };
}

function bearerHeader(value) {
  if (typeof value !== 'string' || value.length > 8192 || !/^Bearer\s+\S+$/i.test(value)) return '';
  return value;
}
