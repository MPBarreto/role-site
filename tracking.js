import config from './config.js';

const CONSENT_KEY = 'role-site-tracking-consent-v1';
const CONSENT_MAX_AGE = 60 * 60 * 24 * 45;
const CONSENT_VERSION = 2;
const DEFAULT_CONSENT = { analytics: true, marketing: false };
const configuredAnalyticsId = config.GA4_MEASUREMENT_ID.trim();
const configuredTagManagerId = config.GTM_ID.trim();
const configuredMetaPixelId = config.META_PIXEL_ID.trim();
const analyticsId = /^G-[A-Z0-9]+$/i.test(configuredAnalyticsId) ? configuredAnalyticsId : '';
const tagManagerId = /^GTM-[A-Z0-9]+$/i.test(configuredTagManagerId) ? configuredTagManagerId : '';
const metaPixelId = /^\d{5,20}$/.test(configuredMetaPixelId) ? configuredMetaPixelId : '';
const hasGoogleId = Boolean(analyticsId || tagManagerId);
const hasTrackingIds = hasGoogleId || Boolean(metaPixelId);

const panel = document.querySelector('[data-consent-panel]');
const marketingInput = document.querySelector('[data-consent-marketing]');
const settingsButtons = [...document.querySelectorAll('[data-consent-settings]')];

function readConsent() {
  const parseConsent = (raw) => {
    try {
      const value = JSON.parse(raw || 'null');
      if (![1, CONSENT_VERSION].includes(value?.version) || typeof value.marketing !== 'boolean') return null;
      return { analytics: true, marketing: value.marketing };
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

function saveConsent(consent) {
  const value = JSON.stringify({ analytics: true, marketing: consent.marketing, version: CONSENT_VERSION, updatedAt: new Date().toISOString() });
  try {
    localStorage.setItem(CONSENT_KEY, value);
  } catch {}

  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  try {
    document.cookie = `${CONSENT_KEY}=${encodeURIComponent(value)}; Max-Age=${CONSENT_MAX_AGE}; Path=/; SameSite=Lax${secure}`;
  } catch {}
}

function openPanel({ focus = false } = {}) {
  if (!panel || !marketingInput) return;
  const current = readConsent() || DEFAULT_CONSENT;
  marketingInput.checked = current.marketing;
  panel.hidden = false;
  if (focus) marketingInput.focus();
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

function prepareGoogleConsent(consent) {
  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
  const advertisingConsent = consent.marketing ? 'granted' : 'denied';
  window.gtag('consent', 'default', {
    analytics_storage: 'granted',
    ad_storage: advertisingConsent,
    ad_user_data: advertisingConsent,
    ad_personalization: advertisingConsent
  });
}

function updateGoogleConsent(consent) {
  if (typeof window.gtag !== 'function') return;
  const advertisingConsent = consent.marketing ? 'granted' : 'denied';
  window.gtag('consent', 'update', {
    analytics_storage: 'granted',
    ad_storage: advertisingConsent,
    ad_user_data: advertisingConsent,
    ad_personalization: advertisingConsent
  });
}

function loadGoogleAnalytics(consent) {
  if (!analyticsId || window.__roleGa4Loaded) return;
  if (!/^G-[A-Z0-9]+$/i.test(analyticsId)) return;

  prepareGoogleConsent(consent);
  window.gtag('js', new Date());
  window.gtag('config', analyticsId);
  window.__roleGa4Loaded = true;
  injectScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(analyticsId)}`, 'ga4');
}

function loadGoogleTagManager(consent) {
  if (!tagManagerId || window.__roleGtmLoaded) return;
  if (!/^GTM-[A-Z0-9]+$/i.test(tagManagerId)) return;

  prepareGoogleConsent(consent);
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
  window.__roleGtmLoaded = true;
  injectScript(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(tagManagerId)}`, 'gtm');
}

function loadMetaPixel(consent) {
  if (!metaPixelId || !consent.marketing || window.__roleMetaPixelLoaded) return;
  if (!/^\d{5,20}$/.test(metaPixelId)) return;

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
  if (tagManagerId) loadGoogleTagManager(consent);
  else loadGoogleAnalytics(consent);
  loadMetaPixel(consent);
}

function updateConsent(nextConsent) {
  const previous = readConsent() || DEFAULT_CONSENT;
  const normalizedConsent = { analytics: true, marketing: Boolean(nextConsent.marketing) };
  const changed = previous.marketing !== normalizedConsent.marketing;
  saveConsent(normalizedConsent);
  closePanel();

  if (changed && (window.__roleGa4Loaded || window.__roleGtmLoaded || window.__roleMetaPixelLoaded)) {
    updateGoogleConsent(normalizedConsent);
    window.location.reload();
    return;
  }

  activateTracking(normalizedConsent);
}

function initializeTracking() {
  const hasMarketingOption = Boolean(metaPixelId || tagManagerId);
  settingsButtons.forEach((button) => {
    button.hidden = !hasMarketingOption;
    button.addEventListener('click', () => openPanel({ focus: true }));
  });
  if (!hasTrackingIds) {
    closePanel();
    return;
  }

  const consent = readConsent();
  activateTracking(consent || DEFAULT_CONSENT);
  if (!panel || !marketingInput) return;

  panel.querySelector('[data-consent-analytics-info]').hidden = !hasGoogleId;
  panel.querySelector('[data-consent-marketing-option]').hidden = !hasMarketingOption;
  if (consent || !hasMarketingOption) {
    closePanel();
  } else {
    openPanel();
  }

  panel.querySelector('[data-consent-reject]')?.addEventListener('click', () => {
    updateConsent({ marketing: false });
  });
  panel.querySelector('[data-consent-accept]')?.addEventListener('click', () => {
    updateConsent({ marketing: hasMarketingOption });
  });
  panel.querySelector('[data-consent-save]')?.addEventListener('click', () => {
    updateConsent({ marketing: marketingInput.checked });
  });
}

export { initializeTracking };
