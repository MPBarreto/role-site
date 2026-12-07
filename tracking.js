import config from './config.js';

const CONSENT_KEY = 'role-site-tracking-consent-v1';
const CONSENT_MAX_AGE = 60 * 60 * 24 * 45;
const CONSENT_VERSION = 3;
const configuredAnalyticsId = config.GA4_MEASUREMENT_ID.trim();
const configuredTagManagerId = config.GTM_ID.trim();
const configuredMetaPixelId = config.META_PIXEL_ID.trim();
const analyticsId = /^G-[A-Z0-9]+$/i.test(configuredAnalyticsId) ? configuredAnalyticsId : '';
const tagManagerId = /^GTM-[A-Z0-9]+$/i.test(configuredTagManagerId) ? configuredTagManagerId : '';
const metaPixelId = /^\d{5,20}$/.test(configuredMetaPixelId) ? configuredMetaPixelId : '';
const hasTrackingIds = Boolean(analyticsId || tagManagerId || metaPixelId);

const panel = document.querySelector('[data-consent-panel]');
const settingsButtons = [...document.querySelectorAll('[data-consent-settings]')];

function readConsent() {
  const parseConsent = (raw) => {
    try {
      const value = JSON.parse(raw || 'null');
      if (value?.version !== CONSENT_VERSION || !['all', 'basic'].includes(value.mode)) return null;
      return { mode: value.mode };
    } catch {
      return null;
    }
  };

  try {
    const stored = parseConsent(localStorage.getItem(CONSENT_KEY));
    if (stored) return stored;
  } catch {}

  const cookie = document.cookie
    .split('; ')
    .find((entry) => entry.startsWith(`${CONSENT_KEY}=`))
    ?.slice(CONSENT_KEY.length + 1);
  if (!cookie) return null;

  try {
    return parseConsent(decodeURIComponent(cookie));
  } catch {
    return null;
  }
}

function saveConsent(mode) {
  const value = JSON.stringify({ mode, version: CONSENT_VERSION, updatedAt: new Date().toISOString() });
  try {
    localStorage.setItem(CONSENT_KEY, value);
  } catch {}

  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  try {
    document.cookie = `${CONSENT_KEY}=${encodeURIComponent(value)}; Max-Age=${CONSENT_MAX_AGE}; Path=/; SameSite=Lax${secure}`;
  } catch {}
}

function consentState(mode) {
  return {
    matchie_consent_mode: mode,
    matchie_conversion_consent: mode === 'basic' || mode === 'all',
    matchie_full_tracking_consent: mode === 'all'
  };
}

function openPanel({ focus = false } = {}) {
  if (!panel) return;
  panel.hidden = false;
  if (focus) panel.focus();
}

function closePanel() {
  if (panel) panel.hidden = true;
}

function injectScript(src, id) {
  const script = document.createElement('script');
  script.async = true;
  script.src = src;
  if (id) script.dataset.roleTracking = id;
  document.head.append(script);
}

function prepareGoogleConsent(mode) {
  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
  const granted = mode === 'all' ? 'granted' : 'denied';
  window.gtag('consent', 'default', {
    analytics_storage: granted,
    ad_storage: granted,
    ad_user_data: granted,
    ad_personalization: granted,
    wait_for_update: 500
  });
  window.dataLayer.push(consentState(mode));
}

function updateGoogleConsent(mode) {
  if (typeof window.gtag !== 'function') return;
  const granted = mode === 'all' ? 'granted' : 'denied';
  window.gtag('consent', 'update', {
    analytics_storage: granted,
    ad_storage: granted,
    ad_user_data: granted,
    ad_personalization: granted
  });
  window.dataLayer.push({ ...consentState(mode), event: 'matchie_consent_update' });
}

function loadGoogleAnalytics() {
  if (!analyticsId || window.__roleGa4Loaded) return;

  window.gtag('js', new Date());
  window.gtag('config', analyticsId);
  window.__roleGa4Loaded = true;
  injectScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(analyticsId)}`, 'ga4');
}

function loadGoogleTagManager(mode) {
  if (!tagManagerId || window.__roleGtmLoaded) return;

  prepareGoogleConsent(mode);
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
  window.__roleGtmLoaded = true;
  injectScript(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(tagManagerId)}`, 'gtm');
}

function loadMetaPixel() {
  if (!metaPixelId || window.__roleMetaPixelLoaded) return;

  const fbq = function (...args) {
    if (fbq.callMethod) fbq.callMethod.apply(fbq, args);
    else fbq.queue.push(args);
  };
  fbq.push = fbq;
  fbq.loaded = true;
  fbq.version = '2.0';
  fbq.queue = [];
  window.fbq = fbq;
  window._fbq = fbq;
  window.__roleMetaPixelLoaded = true;
  injectScript('https://connect.facebook.net/en_US/fbevents.js', 'meta-pixel');
  window.fbq('init', metaPixelId);
  window.fbq('track', 'PageView');
}

function activateTracking(consent) {
  if (tagManagerId) {
    loadGoogleTagManager(consent.mode);
    return;
  }

  if (consent.mode !== 'all') return;
  loadGoogleAnalytics();
  loadMetaPixel();
}

function updateConsent(mode) {
  if (!['all', 'basic'].includes(mode)) return;
  const previous = readConsent();
  const changed = previous?.mode !== mode;
  saveConsent(mode);
  closePanel();

  if (changed && (window.__roleGa4Loaded || window.__roleGtmLoaded || window.__roleMetaPixelLoaded)) {
    updateGoogleConsent(mode);
    window.location.reload();
    return;
  }

  activateTracking({ mode });
}

function initializeTracking() {
  settingsButtons.forEach((button) => {
    button.hidden = !hasTrackingIds;
    button.addEventListener('click', () => openPanel({ focus: true }));
  });
  if (!hasTrackingIds) {
    closePanel();
    return;
  }

  const consent = readConsent();
  if (consent) {
    activateTracking(consent);
    closePanel();
  } else {
    openPanel();
  }

  panel?.querySelector('[data-consent-accept]')?.addEventListener('click', () => {
    updateConsent('all');
  });
  panel?.querySelector('[data-consent-basic]')?.addEventListener('click', () => {
    updateConsent('basic');
  });
}

export { initializeTracking };
