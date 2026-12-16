import test from 'node:test';
import assert from 'node:assert/strict';
import completeSavedProfileHandler from './complete-saved-profile.js';

test('completes an eligible profile from saved backend data without returning it to the browser', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnvironment = {
    supabaseUrl: process.env.SUPABASE_URL,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
  };
  process.env.SUPABASE_URL = 'https://database.example';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/auth/v1/user')) return jsonResponse({ id: 'b48654a6-101f-4f12-8b6f-b0401a22092c', email_confirmed_at: '2026-12-14T12:00:00Z' });
    if (url.includes('/rest/v1/profiles?')) return jsonResponse([{
      first_name: 'Test', last_name: 'Member', birth_date: '1990-01-02', phone: null,
      terms_accepted_at: '2026-12-01T12:00:00Z',
    }]);
    if (url.includes('/rest/v1/member_profile_preferences?')) return jsonResponse([{ gender: 'prefer_not_to_say' }]);
    if (url.endsWith('/rest/v1/rpc/get_my_identity_document')) return jsonResponse([{ document_type: 'cpf', number_last_digits: '42' }]);
    if (url.endsWith('/rest/v1/rpc/complete_member_profile')) return jsonResponse(null);
    throw new Error(`Unexpected request ${url}`);
  };

  try {
    const response = makeResponse();
    await completeSavedProfileHandler(makeRequest(), response);

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { status: 'completed' });
    assert.equal(JSON.stringify(response.body).includes('Member'), false);
    assert.equal(calls.length, 5);
    assert.ok(calls.every(({ options }) => options.headers.Authorization === 'Bearer user-access-token'));
    const completionRequest = calls.find(({ url }) => url.endsWith('/rest/v1/rpc/complete_member_profile'));
    assert.deepEqual(JSON.parse(completionRequest.options.body), {
      p_first_name: 'Test',
      p_last_name: 'Member',
      p_birth_date: '1990-01-02',
      p_gender: 'prefer_not_to_say',
      p_phone: null,
      p_terms_accepted: true,
      p_identity_documents_type: null,
      p_identity_documents_number: null,
    });
    assert.equal(completionRequest.options.headers.apikey, 'sb_publishable_test');
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment('SUPABASE_URL', originalEnvironment.supabaseUrl);
    restoreEnvironment('SUPABASE_PUBLISHABLE_KEY', originalEnvironment.publishableKey);
  }
});

test('does not mark a profile complete unless its terms acceptance and saved document exist', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnvironment = {
    supabaseUrl: process.env.SUPABASE_URL,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
  };
  process.env.SUPABASE_URL = 'https://database.example';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';
  let completionCalled = false;
  globalThis.fetch = async (url) => {
    if (url.endsWith('/auth/v1/user')) return jsonResponse({ id: 'b48654a6-101f-4f12-8b6f-b0401a22092c', email_confirmed_at: '2026-12-14T12:00:00Z' });
    if (url.includes('/rest/v1/profiles?')) return jsonResponse([{
      first_name: 'Test', last_name: 'Member', birth_date: '1990-01-02', phone: null, terms_accepted_at: null,
    }]);
    if (url.includes('/rest/v1/member_profile_preferences?')) return jsonResponse([{ gender: 'female' }]);
    if (url.endsWith('/rest/v1/rpc/get_my_identity_document')) return jsonResponse([]);
    if (url.endsWith('/rest/v1/rpc/complete_member_profile')) completionCalled = true;
    throw new Error(`Unexpected request ${url}`);
  };

  try {
    const response = makeResponse();
    await completeSavedProfileHandler(makeRequest(), response);
    assert.equal(response.statusCode, 409);
    assert.deepEqual(response.body, { error: 'profile_completion_required' });
    assert.equal(completionCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment('SUPABASE_URL', originalEnvironment.supabaseUrl);
    restoreEnvironment('SUPABASE_PUBLISHABLE_KEY', originalEnvironment.publishableKey);
  }
});

test('requires same-origin authenticated POSTs', async () => {
  const wrongMethod = makeResponse();
  await completeSavedProfileHandler({ method: 'GET', headers: { host: 'matchie.events' } }, wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.Allow, 'POST');

  const wrongOrigin = makeResponse();
  await completeSavedProfileHandler(makeRequest('https://attacker.example'), wrongOrigin);
  assert.equal(wrongOrigin.statusCode, 403);

  const missingAuth = makeResponse();
  await completeSavedProfileHandler({ method: 'POST', headers: { host: 'matchie.events', origin: 'https://matchie.events' } }, missingAuth);
  assert.equal(missingAuth.statusCode, 401);
});

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function makeRequest(origin = 'https://matchie.events') {
  return { method: 'POST', headers: { host: 'matchie.events', origin, authorization: 'Bearer user-access-token' } };
}

function makeResponse() {
  return {
    headers: {}, statusCode: 0, body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function restoreEnvironment(key, value) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
