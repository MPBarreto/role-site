import test from 'node:test';
import assert from 'node:assert/strict';
import { getPublicSupabaseConfig } from './supabase-public-config.js';

test('accepts the local Vite variable names for staging API requests', () => {
  assert.deepEqual(getPublicSupabaseConfig({
    VITE_PUBLIC_SUPABASE_URL: 'https://staging-project.supabase.co/',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_staging',
  }), {
    supabaseUrl: 'https://staging-project.supabase.co',
    publishableKey: 'sb_publishable_staging',
  });
});

test('prefers server-side Supabase values when both naming styles exist', () => {
  assert.deepEqual(getPublicSupabaseConfig({
    SUPABASE_URL: 'https://server-project.supabase.co/',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_server',
    VITE_PUBLIC_SUPABASE_URL: 'https://vite-project.supabase.co',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_vite',
  }), {
    supabaseUrl: 'https://server-project.supabase.co',
    publishableKey: 'sb_publishable_server',
  });
});

test('rejects private and unrecognized Supabase keys from public runtime configuration', () => {
  assert.equal(getPublicSupabaseConfig({
    SUPABASE_URL: 'https://stage.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_secret_do_not_expose',
  }).publishableKey, '');
  assert.equal(getPublicSupabaseConfig({
    SUPABASE_URL: 'https://stage.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'not-a-key',
  }).publishableKey, '');
});
