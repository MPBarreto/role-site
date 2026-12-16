export function getPublicSupabaseConfig(env = process.env) {
  const url = env.SUPABASE_URL
    || env.EXPO_PUBLIC_SUPABASE_URL
    || env.VITE_PUBLIC_SUPABASE_URL
    || env.VITE_SUPABASE_URL
    || '';
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY
    || env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    || env.VITE_SUPABASE_PUBLISHABLE_KEY
    || '';

  const candidateKey = String(publishableKey).trim();

  return {
    supabaseUrl: String(url).trim().replace(/\/$/, ''),
    publishableKey: isPublicKey(candidateKey) ? candidateKey : '',
  };
}

function isPublicKey(value) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload?.role === 'anon';
  } catch {
    return false;
  }
}
