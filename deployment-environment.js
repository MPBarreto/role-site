// Keep QA traffic, events and checkout isolated from live production.
export const SITE_ORIGIN = 'https://matchie.club';
export const APP_ORIGIN = 'https://app.matchie.club';
export const STAGING_APP_ORIGIN = 'https://staging-app.matchie.events';
export const STAGING_SUPABASE_URL = 'https://zilnfxbgzrwzqvspfkev.supabase.co';

export function isPreview(env = process.env) {
  return env.VERCEL_ENV === 'preview';
}

export function previewSiteOrigin(env = process.env) {
  if (!isPreview(env)) return SITE_ORIGIN;
  // Trust only the assigned Vercel deployment hostname, not user input.
  const host = String(env.VERCEL_URL || '').trim().toLowerCase();
  return /^[a-z0-9-]+\.vercel\.app$/.test(host) ? `https://${host}` : '';
}

export function publicBackendUrl(env = process.env) {
  return isPreview(env) ? STAGING_SUPABASE_URL
    : (env.SUPABASE_URL || env.EXPO_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
}

export function checkoutOrigin(env = process.env) {
  return isPreview(env) ? STAGING_APP_ORIGIN : (env.EVENT_APP_ORIGIN || APP_ORIGIN);
}
