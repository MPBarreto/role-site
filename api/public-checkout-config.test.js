import test from 'node:test';
import assert from 'node:assert/strict';
import publicCheckoutConfigHandler, { getPublicCheckoutConfig } from './public-checkout-config.js';

test('returns only public Supabase and Stripe keys', () => {
  assert.deepEqual(getPublicCheckoutConfig({
    SUPABASE_URL: 'https://stage.supabase.co/',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_stage',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_stage',
    STRIPE_SECRET_KEY: 'sk_live_private',
  }), {
    supabaseUrl: 'https://stage.supabase.co',
    publishableKey: 'sb_publishable_stage',
    stripePublishableKey: 'pk_test_stage',
    iosAppStoreUrl: '',
    androidPlayStoreUrl: 'https://play.google.com/store/apps/details?id=com.matchie.mobile',
  });
});

test('suppresses live publishable keys outside the production deployment', () => {
  assert.equal(getPublicCheckoutConfig({
    VITE_PUBLIC_SUPABASE_URL: 'https://stage.supabase.co',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_stage',
    VITE_STRIPE_PUBLISHABLE_KEY: 'pk_live_wrong_environment',
    VERCEL_ENV: 'preview',
  }).stripePublishableKey, '');

  assert.equal(getPublicCheckoutConfig({
    VITE_PUBLIC_SUPABASE_URL: 'https://prod.supabase.co',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_prod',
    STRIPE_PUBLISHABLE_KEY: 'pk_live_production',
    VERCEL_ENV: 'production',
  }).stripePublishableKey, 'pk_live_production');

  assert.equal(getPublicCheckoutConfig({
    VITE_PUBLIC_SUPABASE_URL: 'https://stage.supabase.co',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_stage',
    VITE_STRIPE_PUBLISHABLE_KEY: 'sk_test_private',
  }).stripePublishableKey, '');
});

test('exposes no auth secrets and accepts only GET', async () => {
  const original = {
    supabaseUrl: process.env.SUPABASE_URL,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
    stripeKey: process.env.STRIPE_PUBLISHABLE_KEY,
    stripeSecret: process.env.STRIPE_SECRET_KEY,
    vercelEnv: process.env.VERCEL_ENV,
  };
  process.env.SUPABASE_URL = 'https://stage.supabase.co';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_stage';
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_stage';
  process.env.STRIPE_SECRET_KEY = 'sk_test_private';
  delete process.env.VERCEL_ENV;

  try {
    const response = {
      statusCode: 0,
      headers: {},
      body: null,
      setHeader(name, value) { this.headers[name] = value; },
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    publicCheckoutConfigHandler({ method: 'GET' }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, {
      supabaseUrl: 'https://stage.supabase.co',
      publishableKey: 'sb_publishable_stage',
      stripePublishableKey: 'pk_test_stage',
      iosAppStoreUrl: '',
      androidPlayStoreUrl: 'https://play.google.com/store/apps/details?id=com.matchie.mobile',
    });
    assert.doesNotMatch(JSON.stringify(response.body), /sk_test_private/);

    const methodResponse = {
      statusCode: 0,
      headers: {},
      setHeader(name, value) { this.headers[name] = value; },
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    publicCheckoutConfigHandler({ method: 'POST' }, methodResponse);
    assert.equal(methodResponse.statusCode, 405);
  } finally {
    restoreEnv('SUPABASE_URL', original.supabaseUrl);
    restoreEnv('SUPABASE_PUBLISHABLE_KEY', original.publishableKey);
    restoreEnv('STRIPE_PUBLISHABLE_KEY', original.stripeKey);
    restoreEnv('STRIPE_SECRET_KEY', original.stripeSecret);
    restoreEnv('VERCEL_ENV', original.vercelEnv);
  }
});

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
