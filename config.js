const preview = import.meta.env.VITE_MATCHIE_PREVIEW === true;
const config = {
  APP_STORE_URL: import.meta.env.VITE_APP_STORE_URL || '',
  GOOGLE_PLAY_URL: import.meta.env.VITE_GOOGLE_PLAY_URL || 'https://play.google.com/store/apps/details?id=com.matchie.mobile',
  SHOW_APP_STORE_BADGE: import.meta.env.VITE_SHOW_APP_STORE_BADGE === 'true' && Boolean(import.meta.env.VITE_APP_STORE_URL?.trim()),
  SHOW_GOOGLE_PLAY_BADGE: import.meta.env.VITE_SHOW_GOOGLE_PLAY_BADGE !== 'false',
  EVENTS_API_URL: import.meta.env.VITE_EVENTS_API_URL || '/api/events',
  CONTACT_TOKEN_URL: import.meta.env.VITE_CONTACT_TOKEN_URL || '/api/contact-token',
  CONTACT_URL: import.meta.env.VITE_CONTACT_URL || '/api/contact',
  PRODUCER_LEAD_URL: import.meta.env.VITE_PRODUCER_LEAD_URL || '/api/producer-lead',
  GA4_MEASUREMENT_ID: preview ? '' : import.meta.env.VITE_GA4_MEASUREMENT_ID || '',
  GTM_ID: preview ? '' : import.meta.env.VITE_GTM_ID || '',
  META_PIXEL_ID: preview ? '' : import.meta.env.VITE_META_PIXEL_ID || '',
  // Portal ID público do HubSpot, usado só pelo tracking em /produtores.
  // O envio do lead usa HUBSPOT_PORTAL_ID/HUBSPOT_PRODUCER_FORM_ID no servidor.
  HUBSPOT_PORTAL_ID: preview ? '' : import.meta.env.VITE_HUBSPOT_PORTAL_ID || '',
  HUBSPOT_TRACKING_HOST: import.meta.env.VITE_HUBSPOT_TRACKING_HOST || 'js.hs-scripts.com',
  // Project ID público do Microsoft Clarity (mapa de calor do site).
  CLARITY_PROJECT_ID: preview ? '' : import.meta.env.VITE_CLARITY_PROJECT_ID || 'ztnipwmjjb'
};

export default config;
