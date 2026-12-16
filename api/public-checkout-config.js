import { getPublicSupabaseConfig } from './supabase-public-config.js';

export function getPublicCheckoutConfig(env = process.env) {
  const { supabaseUrl, publishableKey } = getPublicSupabaseConfig(env);
  const stripePublishableKey = String(
    env.STRIPE_PUBLISHABLE_KEY
      || env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY
      || env.VITE_STRIPE_PUBLISHABLE_KEY
      || '',
  ).trim();
  const productionDeployment = env.VERCEL_ENV === 'production';
  const validStripeKey = /^pk_(test|live)_[A-Za-z0-9]+$/.test(stripePublishableKey);
  const safeStripeKey = validStripeKey && (productionDeployment || !stripePublishableKey.startsWith('pk_live_'))
    ? stripePublishableKey : '';

  const iosAppStoreUrl = safeStoreUrl(
    env.IOS_APP_STORE_URL || env.EXPO_PUBLIC_IOS_APP_STORE_URL || env.VITE_IOS_APP_STORE_URL || env.VITE_APP_STORE_URL,
    'apps.apple.com',
  );
  const androidPlayStoreUrl = safeStoreUrl(
    env.ANDROID_PLAY_STORE_URL || env.EXPO_PUBLIC_ANDROID_PLAY_STORE_URL || env.VITE_ANDROID_PLAY_STORE_URL || env.VITE_GOOGLE_PLAY_URL,
    'play.google.com',
  ) || 'https://play.google.com/store/apps/details?id=com.matchie.mobile';

  return {
    supabaseUrl,
    publishableKey,
    stripePublishableKey: safeStripeKey,
    iosAppStoreUrl,
    androidPlayStoreUrl,
  };
}

function safeStoreUrl(value, hostname) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && url.hostname === hostname ? url.toString() : '';
  } catch {
    return '';
  }
}

export default function publicCheckoutConfigHandler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'method_not_allowed' });
  }

  const config = getPublicCheckoutConfig();
  if (!config.supabaseUrl || !config.publishableKey) {
    return res.status(503).json({ error: 'auth_service_unavailable' });
  }

  return res.status(200).json(config);
}
