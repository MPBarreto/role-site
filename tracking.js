import config from './config.js';
import { appOriginForSite, syncMeasurementPreference, restoreMeasurementPreference, campaignLink } from './measurement-preference.js';

const BASE_CONSENT_KEY = 'role-site-tracking-consent-v1';
const CONSENT_MAX_AGE = 60 * 60 * 24 * 45;
const BASE_CONSENT_VERSION = 4;
const configuredAnalyticsId = config.GA4_MEASUREMENT_ID.trim();
const configuredTagManagerId = config.GTM_ID.trim();
const configuredMetaPixelId = config.META_PIXEL_ID.trim();
const analyticsId = /^G-[A-Z0-9]+$/i.test(configuredAnalyticsId) ? configuredAnalyticsId : '';
const tagManagerId = /^GTM-[A-Z0-9]+$/i.test(configuredTagManagerId) ? configuredTagManagerId : '';
const metaPixelId = /^\d{5,20}$/.test(configuredMetaPixelId) ? configuredMetaPixelId : '';
const configuredHubspotPortalId = (config.HUBSPOT_PORTAL_ID || '').trim();
const hubspotPortalId = /^\d+$/.test(configuredHubspotPortalId) ? configuredHubspotPortalId : '';
const configuredClarityProjectId = (config.CLARITY_PROJECT_ID || '').trim();
const clarityProjectId = /^[a-z0-9]+$/i.test(configuredClarityProjectId) ? configuredClarityProjectId : '';
const hubspotTrackingHost = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.hs-scripts\.com$/i.test((config.HUBSPOT_TRACKING_HOST || '').trim())
  ? config.HUBSPOT_TRACKING_HOST.trim() : 'js.hs-scripts.com';
// Decisão de Marcos (2026-12-13): em /produtores, o Meta Pixel roda mesmo sem
// consentimento do banner, para a campanha conseguir otimizar. É uma exceção
// escopada à ADR 0061 (que cancelou Pixel/CAPI de compra): só esta página, sem
// dado de participante ou de compra. Fora de /produtores, o Pixel só carrega
// com o consentimento completo do banner (Navegação e anúncios).
const isProducerPage = /^\/produtores(\.html)?\/?$/.test(window.location.pathname);
const isProducerQuiz = /^\/produtores(?:\/qualificacao|-qualificacao\.html)\/?$/.test(window.location.pathname);
const isProducerFunnel = isProducerPage || isProducerQuiz;
// Consumer scope version bump; never reinterpret a previous WhatsApp-only choice.
const consumerBridge = !isProducerFunnel && !!appOriginForSite(window.location.origin);
const CONSENT_VERSION = consumerBridge ? 5 : BASE_CONSENT_VERSION;
const CONSENT_KEY = consumerBridge ? 'matchie-consumer-measurement-v5' : BASE_CONSENT_KEY;
const CONSENT_CONTEXT = () => ({origin:window.location.origin,search:window.location.search});
let savingMeasurement=false;
const hasTrackingIds = Boolean(
  consumerBridge || analyticsId || tagManagerId || metaPixelId || clarityProjectId || (isProducerFunnel && hubspotPortalId)
);

const panel = document.querySelector('[data-consent-panel]');
const backdrop = document.querySelector('[data-consent-backdrop]');
const modal = backdrop?.querySelector('[role="dialog"]');
const settingsButtons = [...document.querySelectorAll('[data-consent-settings], [data-consent-modal-open]')];
const conversionInput = modal?.querySelector('[data-consent-conversions]');
const fullTrackingInput = modal?.querySelector('[data-consent-full]');
const conversionStatus = modal?.querySelector('[data-consent-conversion-status]');
const fullTrackingStatus = modal?.querySelector('[data-consent-full-status]');
let modalTrigger = null;

function readConsent() {
  const parseConsent = (raw) => {
    try {
      const value = JSON.parse(raw || 'null');
      if (value?.version !== CONSENT_VERSION || !['necessary', 'basic', 'all'].includes(value.mode)) return null;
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
    .find((entry) => entry.startsWith(CONSENT_KEY + '='))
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
    document.cookie = CONSENT_KEY + '=' + encodeURIComponent(value) + '; Max-Age=' + CONSENT_MAX_AGE + '; Path=/; SameSite=Lax' + secure;
  } catch {}
}

function consentState(mode) {
  return {
    matchie_consent_mode: mode,
    matchie_conversion_consent: mode === 'basic' || mode === 'all',
    matchie_full_tracking_consent: mode === 'all',
    // Sinal para o contêiner GTM não duplicar o Pixel, que é gerenciado direto
    // pelo código (tracking.js/produtores-form.js) em todo o site: imediato em
    // /produtores e só com consentimento completo nas demais páginas.
    matchie_meta_pixel_code_managed: Boolean(metaPixelId)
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

function updatePreferenceControls(mode) {
  if (!conversionInput || !fullTrackingInput) return;
  const isFull = mode === 'all';
  conversionInput.checked = mode === 'basic' || isFull;
  fullTrackingInput.checked = isFull;
  conversionInput.disabled = isFull;
  if (conversionStatus) conversionStatus.textContent = isFull ? 'Incluídas' : conversionInput.checked ? 'Ativo' : 'Desativado';
  if (fullTrackingStatus) fullTrackingStatus.textContent = isFull ? 'Ativo' : 'Desativado';
}

function openPreferences(trigger = document.activeElement) {
  if (!backdrop || !modal) return;
  modalTrigger = trigger instanceof HTMLElement ? trigger : null;
  // Sem escolha salva, o modal abre com as opções ativadas (decisão de
  // Marcos, 2026-12-15); nada é gravado até Salvar escolhas/Aceitar tudo.
  // Com escolha salva, o modal reflete exatamente o que foi escolhido.
  updatePreferenceControls(readConsent()?.mode || 'all');
  backdrop.hidden = false;
  document.body.classList.add('consent-modal-open');
  modal.focus();
}

function closePreferences({ returnFocus = true } = {}) {
  if (!backdrop || backdrop.hidden) return;
  backdrop.hidden = true;
  document.body.classList.remove('consent-modal-open');
  if (returnFocus && modalTrigger?.isConnected) modalTrigger.focus();
  modalTrigger = null;
}

function injectScript(src, id) {
  const script = document.createElement('script');
  script.async = true;
  script.src = src;
  if (id) script.dataset.roleTracking = id;
  document.head.append(script);
}

function prepareGoogleConsent(mode) {
  if (!window.dataLayer || typeof window.dataLayer.push !== 'function') window.dataLayer = [];
  if (typeof window.gtag !== 'function') {
    window.gtag = function gtag() { window.dataLayer.push(arguments); };
  }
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
  injectScript('https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(analyticsId), 'ga4');
}

function loadGoogleTagManager(mode) {
  if (!tagManagerId || window.__roleGtmLoaded) return;

  prepareGoogleConsent(mode);
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
  window.__roleGtmLoaded = true;
  injectScript('https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(tagManagerId), 'gtm');
}

function loadMetaPixel() {
  // Quem chama decide a regra: initializeTracking chama direto só em
  // /produtores; activateTracking chama nas demais páginas só no modo all.
  // A trava __roleMetaPixelLoaded garante PageView uma única vez por página.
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

function loadMicrosoftClarity() {
  // Decisão de Marcos (2026-12-15): Clarity como cookie essencial, no site
  // inteiro e independente do banner, para medir toda a navegação neste
  // momento (rolagem, toques/cliques e tempo de tela). O mascaramento do
  // projeto está em modo equilibrado: campos de formulário não são gravados.
  if (!clarityProjectId || window.__roleClarityLoaded) return;

  window.clarity = window.clarity || function clarity() {
    (window.clarity.q = window.clarity.q || []).push(arguments);
  };
  window.__roleClarityLoaded = true;
  injectScript('https://www.clarity.ms/tag/' + encodeURIComponent(clarityProjectId), 'microsoft-clarity');
}

function loadHubSpotTracking() {
  if (!isProducerFunnel || !hubspotPortalId || window.__roleHubSpotLoaded) return;
  window.__roleHubSpotLoaded = true;
  injectScript('https://' + hubspotTrackingHost + '/' + encodeURIComponent(hubspotPortalId) + '.js', 'hubspot');
}

function activateTracking(consent) {
  // Pixel de /produtores já foi carregado em initializeTracking, sem depender
  // do banner. Nas demais páginas ele só entra aqui, no consentimento
  // completo (Navegação e anúncios). HubSpot idem, e só em /produtores.
  if (consent.mode === 'all') {
    loadHubSpotTracking();
    if (!isProducerPage) loadMetaPixel();
  }
  if (consent.mode === 'necessary') return;

  // GTM carrega no site todo com consentimento basic/all, como antes. Tags de
  // Meta Pixel dentro do contêiner devem ficar desativadas ou condicionadas ao
  // sinal matchie_meta_pixel_code_managed, para não duplicar o Pixel do código
  // nem disparar fora da regra acima: o código não desliga tag do contêiner.
  if (tagManagerId) loadGoogleTagManager(consent.mode);

  // GA4 direto só no consentimento completo e sem GTM, para não duplicar a
  // medição que o contêiner já faz.
  if (consent.mode !== 'all' || tagManagerId) return;
  loadGoogleAnalytics();
}

async function updateConsent(mode) {
  if (!['necessary', 'basic', 'all'].includes(mode) || savingMeasurement) return;
  const previous = readConsent();
  const changed = previous?.mode !== mode;
  if (consumerBridge) {
    savingMeasurement=true;
    if(mode==='necessary'){updateGoogleConsent(mode);window.fbq?.('consent','revoke');}
    const ok=await syncMeasurementPreference(mode,CONSENT_CONTEXT());
    savingMeasurement=false;
    if (!ok) {
      if (mode==='necessary') { saveConsent(mode); updateGoogleConsent(mode); window.fbq?.('consent','revoke'); }
      openPreferences();
      if (conversionStatus) conversionStatus.textContent='Não foi possível salvar. Tente novamente.';
      return;
    }
  }
  saveConsent(mode);
  closePanel();
  closePreferences({ returnFocus: false });

  // Revogar depois de carregar recarrega a página, como já era com GA4/GTM/
  // HubSpot, e o Pixel fora de /produtores não volta sem novo aceite. Em
  // /produtores o Pixel sozinho não força reload: ele roda independente do
  // banner e recarregar só duplicaria o PageView.
  const pixelRevocable = !isProducerPage && window.__roleMetaPixelLoaded;
  if (changed && (window.__roleGa4Loaded || window.__roleGtmLoaded || window.__roleHubSpotLoaded || pixelRevocable)) {
    updateGoogleConsent(mode);
    window.location.reload();
    return;
  }

  activateTracking({ mode });
}

function selectedPreferenceMode() {
  if (fullTrackingInput?.checked) return 'all';
  if (conversionInput?.checked) return 'basic';
  return 'necessary';
}

function initializeTracking() {
  if(consumerBridge) {
    for(const link of document.querySelectorAll('a[href]')) {
      try { const next=campaignLink(link.href,window.location.origin,window.location.search); if(next)link.href=next; }catch{}
    }
  }
  settingsButtons.forEach((button) => {
    button.hidden = !hasTrackingIds;
    button.addEventListener('click', () => openPreferences(button));
  });

  const closeButton = modal?.querySelector('[data-consent-modal-close]');
  closeButton?.addEventListener('click', () => closePreferences());

  backdrop?.addEventListener('click', (event) => {
    if (event.target === backdrop) closePreferences();
  });

  fullTrackingInput?.addEventListener('change', () => {
    if (fullTrackingInput.checked && conversionInput) conversionInput.checked = true;
    if (conversionInput) conversionInput.disabled = fullTrackingInput.checked;
    if (conversionStatus) conversionStatus.textContent = fullTrackingInput.checked ? 'Incluídas' : conversionInput?.checked ? 'Ativo' : 'Desativado';
    if (fullTrackingStatus) fullTrackingStatus.textContent = fullTrackingInput.checked ? 'Ativo' : 'Desativado';
  });
  conversionInput?.addEventListener('change', () => {
    if (conversionStatus) conversionStatus.textContent = conversionInput.checked ? 'Ativo' : 'Desativado';
  });

  modal?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePreferences();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...modal.querySelectorAll('a[href],button:not([disabled]),input:not([disabled])')]
      .filter((element) => !element.closest('[hidden]'));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  document.querySelectorAll('[data-consent-accept]').forEach((button) => {
    button.addEventListener('click', () => updateConsent('all'));
  });
  document.querySelectorAll('[data-consent-reject]').forEach((button) => {
    button.addEventListener('click', () => updateConsent('necessary'));
  });
  modal?.querySelector('[data-consent-save]')?.addEventListener('click', () => {
    updateConsent(selectedPreferenceMode());
  });

  // Clarity essencial: carrega sempre, no site inteiro, sem esperar o banner.
  loadMicrosoftClarity();

  // Pixel primeiro, sem esperar o banner, só em /produtores (decisão no topo).
  // Nas demais páginas ele espera o consentimento completo em activateTracking.
  if (isProducerPage) loadMetaPixel();

  if (!hasTrackingIds) {
    closePanel();
    closePreferences({ returnFocus: false });
    return;
  }

  const consent = readConsent();
  if (consent) {
    closePanel();
    if(consumerBridge && consent.mode!=='necessary'){
      void restoreMeasurementPreference(consent.mode,CONSENT_CONTEXT()).then(ok=>{if(ok)activateTracking(consent);else openPanel();});
    }else activateTracking(consent);
  } else {
    openPanel();
  }
  if (consumerBridge && new URLSearchParams(window.location.search).get('preferencias')==='1') openPreferences();
}

export { initializeTracking };
