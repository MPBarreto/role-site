import { loadStripe } from '@stripe/stripe-js';
import QRCode from 'qrcode';
import { createClient } from '@supabase/supabase-js';
import { isMfaRequiredForSession } from './account-utils.js';
import {
  CHECKOUT_ATTEMPT_KEY,
  CHECKOUT_CART_KEY,
  UUID_PATTERN,
  getCheckoutAttemptId,
  getOrderReturnState,
  getStorePlatform,
  isPaymentIntentFormStatus,
  normalizeCheckoutCart,
  restoreCheckoutCartForOrder,
  resolvePaymentAmounts,
} from './checkout-utils.js';

const RETURN_ORDER_KEY = 'matchie.checkout-return-order.v1';
const ACCOUNT_RETURN_KEY = 'matchie.account-return.v1';
const root = document.querySelector('#checkout-root');
const PAYMENT_FAILURE_CODES = new Set(['card_declined', 'insufficient_funds', 'expired_card', 'incorrect_cvc', 'processing_error']);
const PAYMENT_APPEARANCE = {
  theme: 'night',
  variables: {
    colorPrimary: '#F20AA2',
    colorBackground: '#1B0D22',
    colorText: '#F8F4FA',
    colorDanger: '#FF7191',
    borderRadius: '14px',
    fontFamily: 'Inter, system-ui, sans-serif',
  },
  rules: {
    '.Input': { backgroundColor: '#24132B', border: '1px solid #57405F', boxShadow: 'none' },
    '.Label': { color: '#EEE7F0' },
  },
};

let supabase;
let publicConfig;
let cart;
let eventDetails;
let activeReservation;
let currentQuote;
let busy = false;
let returnOrderId = '';
let reservationTimer;
let returnPollTimer;
let returnPollCount = 0;
let accountRedirecting = false;
let accountModalRequested = false;

const accountDialog = document.querySelector('#account-modal');
const accountFrame = document.querySelector('#account-modal-frame');
let lastAccountModalTrigger = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function money(minor, currency) {
  if (!Number.isSafeInteger(minor) || !['BRL', 'USD', 'EUR'].includes(currency)) return '—';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(minor / 100);
}

function formatDate(value, timezone = 'America/Sao_Paulo') {
  if (!value || !Number.isFinite(Date.parse(value))) return '';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'full', timeStyle: 'short', timeZone: timezone,
    }).format(new Date(value));
  } catch {
    return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'full', timeStyle: 'short' }).format(new Date(value));
  }
}

function messageMarkup(message, kind = 'info') {
  if (!message) return '';
  const className = kind === 'error' ? 'checkout-error' : 'checkout-info';
  return `<p class="checkout-message ${className}" role="${kind === 'error' ? 'alert' : 'status'}">${esc(message)}</p>`;
}

function renderCard({ eyebrow = 'CHECKOUT SEGURO', title, copy = '', body, message = '', kind = 'info' }) {
  root.innerHTML = `<section class="checkout-card"><p class="checkout-eyebrow">${esc(eyebrow)}</p><h1 class="checkout-title">${esc(title)}</h1>${copy ? `<p class="checkout-copy">${esc(copy)}</p>` : ''}${messageMarkup(message, kind)}${body || ''}</section>`;
}

function ticketRows(quote) {
  return (quote?.items || []).map((item) => `<article class="checkout-item"><div><strong>${esc(item.quantity)} × ${esc(item.name)}</strong><p>${esc(money(item.unit_price_minor, quote.currency))} por ingresso</p></div><strong>${esc(money(item.line_total_minor, quote.currency))}</strong></article>`).join('');
}

function summaryMarkup(quote) {
  return `<div class="checkout-items">${ticketRows(quote)}</div><div class="checkout-summary">
    <div class="checkout-summary-row"><span>Ingressos</span><strong>${esc(money(quote.subtotal_minor, quote.currency))}</strong></div>
    <div class="checkout-summary-row"><span>Taxas aplicáveis</span><strong>${esc(money(quote.role_fee_minor, quote.currency))}</strong></div>
    ${quote.discount_minor ? `<div class="checkout-summary-row"><span>Desconto</span><strong>− ${esc(money(quote.discount_minor, quote.currency))}</strong></div>` : ''}
    <div class="checkout-summary-row checkout-total"><span>Total</span><strong>${esc(money(quote.total_minor, quote.currency))}</strong></div>
  </div>`;
}

function formatEventPlace(event) {
  return [event?.venue_name, event?.venue_address, event?.city].filter((value) => typeof value === 'string' && value.trim()).join(' · ');
}

function eventMetaMarkup(event = eventDetails) {
  if (!event) return '';
  const place = formatEventPlace(event);
  const date = formatDate(event.starts_at, event.event_timezone);
  return `<div class="checkout-event-detail">${date ? `<p>${esc(date)}</p>` : ''}${place ? `<p>${esc(place)}</p>` : ''}</div>`;
}

function storeLinksMarkup() {
  const storePlatform = typeof navigator === 'undefined' ? 'other' : getStorePlatform({
    userAgent: navigator.userAgent || '',
    platform: navigator.userAgentData?.platform || navigator.platform || '',
    maxTouchPoints: navigator.maxTouchPoints || 0,
  });
  const candidates = storePlatform === 'ios'
    ? [[publicConfig?.iosAppStoreUrl, 'Baixar na App Store']]
    : storePlatform === 'android'
      ? [[publicConfig?.androidPlayStoreUrl, 'Baixar no Google Play']]
      : [[publicConfig?.iosAppStoreUrl, 'Baixar na App Store'], [publicConfig?.androidPlayStoreUrl, 'Baixar no Google Play']];
  const links = candidates.filter(([url]) => url)
    .map(([url, label]) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`).join('');
  return links ? `<div class="checkout-store-links">${links}</div>` : '';
}

function returnUrl(orderId) {
  const url = new URL('/checkout/return', window.location.origin);
  url.searchParams.set('order_id', orderId);
  return url.toString();
}

function setReturnOrder(orderId) {
  if (!UUID_PATTERN.test(orderId)) return false;
  try {
    localStorage.setItem(RETURN_ORDER_KEY, orderId);
    return true;
  } catch {
    return false;
  }
}

function clearReturnOrder(orderId) {
  try {
    if (!orderId || localStorage.getItem(RETURN_ORDER_KEY) === orderId) localStorage.removeItem(RETURN_ORDER_KEY);
  } catch { /* storage may be disabled */ }
}

function clearCartAndAttempt() {
  try {
    localStorage.removeItem(CHECKOUT_CART_KEY);
    localStorage.removeItem(CHECKOUT_ATTEMPT_KEY);
  } catch { /* storage may be disabled */ }
}

function accountGate(message = '') {
  const copy = eventDetails?.title
    ? `Entre na sua conta Matchie para continuar com ${eventDetails.title}.`
    : 'Entre na sua conta Matchie para continuar com a compra.';
  const body = `<div class="checkout-secure">Sua seleção fica guardada neste navegador enquanto você entra ou cria sua conta.</div><div class="checkout-actions"><button class="checkout-button" type="button" data-open-account="/signin">Entrar na minha conta</button><button class="checkout-secondary" type="button" data-open-account="/signup">Criar uma conta Matchie</button><a class="checkout-secondary" href="${esc(cart?.returnPath || '/events')}">Voltar ao evento</a></div>`;
  try {
    const path = location.pathname.replace(/\/+$/, '') || '/checkout';
    localStorage.setItem(ACCOUNT_RETURN_KEY, path === '/tickets' ? '/tickets' : '/checkout');
  } catch { /* storage may be disabled */ }
  renderCard({ eyebrow: 'SUA CONTA MATCHIE', title: 'Continue sua compra', copy, body, message });
}

function accountModalUrl(path) {
  const url = new URL(path, window.location.origin);
  const allowed = new Set(['/signin', '/signup', '/verify-email', '/mfa', '/password-reset']);
  if (!allowed.has(url.pathname)) return '/signin?modal=checkout';
  url.searchParams.set('modal', 'checkout');
  return `${url.pathname}${url.search}${url.hash}`;
}

function openAccountModal(path, trigger = null) {
  if (!accountDialog || !accountFrame) {
    window.location.assign(path || '/signin');
    return;
  }
  accountModalRequested = true;
  lastAccountModalTrigger = trigger || document.activeElement;
  accountFrame.src = accountModalUrl(path || '/signin');
  if (!accountDialog.open) accountDialog.showModal();
}

function closeAccountModal() {
  if (accountDialog?.open) accountDialog.close();
  accountModalRequested = false;
  lastAccountModalTrigger?.focus?.();
}

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-open-account]');
  if (!trigger) return;
  event.preventDefault();
  openAccountModal(trigger.getAttribute('data-open-account') || '/signin', trigger);
});

accountDialog?.addEventListener('click', (event) => {
  if (event.target === accountDialog) closeAccountModal();
});
accountDialog?.querySelector('[data-close-account]')?.addEventListener('click', closeAccountModal);
accountDialog?.addEventListener('close', () => lastAccountModalTrigger?.focus?.());

window.addEventListener('message', (event) => {
  if (event.origin !== window.location.origin || event.source !== accountFrame?.contentWindow
      || event.data?.type !== 'matchie-account-authenticated') return;
  accountRedirecting = false;
  void resumeCheckoutAfterAccountAuth();
});

async function resumeCheckoutAfterAccountAuth() {
  const checkoutStarted = await initCheckout();
  closeAccountModal();
  const currentPath = location.pathname.replace(/\/+$/, '') || '/';
  if (!checkoutStarted && currentPath === '/checkout' && cart && root.querySelector('#checkout-continue')) {
    const attemptId = getCheckoutAttemptId(cart);
    if (attemptId) await beginCheckout(attemptId);
  }
}

function routeToAccount(path) {
  accountRedirecting = true;
  const currentPath = location.pathname.replace(/\/+$/, '') || '/checkout';
  const returnPath = currentPath === '/tickets' ? currentPath : '/checkout';
  try { localStorage.setItem(ACCOUNT_RETURN_KEY, returnPath); } catch { /* storage may be disabled */ }
  const shouldStayInCheckout = ['/checkout', '/checkout/return', '/tickets'].includes(currentPath) && accountDialog && accountFrame;
  if (accountModalRequested || shouldStayInCheckout) {
    accountRedirecting = false;
    accountModalRequested = true;
    openAccountModal(path);
    return;
  }
  window.location.assign(path);
}

async function loadConfig() {
  const response = await fetch('/api/public-checkout-config', { credentials: 'same-origin', cache: 'no-store' });
  const body = await response.json();
  if (!response.ok || !body.supabaseUrl || !body.publishableKey) throw new Error('auth_service_unavailable');
  return body;
}

function validateQuote(quote, selectedCart) {
  if (!quote || quote.event_id !== selectedCart.eventId || !['BRL', 'USD', 'EUR'].includes(quote.currency)
      || !Array.isArray(quote.items) || quote.items.length !== selectedCart.items.length) return false;
  const expected = new Map(selectedCart.items.map((item) => [item.ticketTypeId, item.quantity]));
  let subtotal = 0;
  for (const row of quote.items) {
    const quantity = expected.get(row?.ticket_type_id);
    if (quantity === undefined || row.quantity !== quantity || typeof row.name !== 'string' || !row.name.trim()
        || !Number.isSafeInteger(row.unit_price_minor) || row.unit_price_minor < 0
        || !Number.isSafeInteger(row.line_total_minor) || row.line_total_minor !== row.unit_price_minor * quantity) return false;
    expected.delete(row.ticket_type_id);
    subtotal += row.line_total_minor;
  }
  return expected.size === 0 && Number.isSafeInteger(quote.subtotal_minor) && quote.subtotal_minor === subtotal
    && Number.isSafeInteger(quote.role_fee_minor) && quote.role_fee_minor >= 0
    && Number.isSafeInteger(quote.discount_minor) && quote.discount_minor >= 0
    && Number.isSafeInteger(quote.total_minor)
    && quote.total_minor === quote.subtotal_minor + quote.role_fee_minor - quote.discount_minor;
}

async function fetchQuote(selectedCart) {
  const response = await fetch('/api/event-quote', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventId: selectedCart.eventId, items: selectedCart.items }),
  });
  const quote = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 409) throw new Error('ticket_inventory_unavailable');
    throw new Error('quote_service_unavailable');
  }
  if (!validateQuote(quote, selectedCart)) throw new Error('quote_response_invalid');
  return quote;
}

async function loadEventDetails(eventId) {
  const { data, error } = await supabase.rpc('get_public_event_detail', { p_event_id: eventId });
  if (error) throw error;
  const event = Array.isArray(data) ? data[0] : data;
  if (!event || typeof event !== 'object') throw new Error('event_unavailable');
  return event;
}

function sameSelection(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  const expected = new Map(left.map(({ ticketTypeId, quantity }) => [ticketTypeId, quantity]));
  return right.every((item) => expected.get(item.ticketTypeId) === item.quantity) && expected.size === right.length;
}

function normalizeActiveCheckout(value, eventId) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || value.event_id !== eventId || !UUID_PATTERN.test(value.order_id || '')
      || !UUID_PATTERN.test(value.checkout_attempt_id || '')
      || !['initiated', 'pending_payment'].includes(value.status)
      || value.reservation_state !== 'active' || !Number.isFinite(Date.parse(value.reservation_expires_at))) return null;
  const quoteValue = value;
  const quoteItems = Array.isArray(quoteValue.items) ? quoteValue.items : [];
  if (!quoteItems.length || quoteItems.length > 10) return null;
  const items = [];
  const seen = new Set();
  let count = 0;
  for (const item of quoteItems) {
    if (!item || typeof item.ticket_type_id !== 'string' || !UUID_PATTERN.test(item.ticket_type_id)
        || seen.has(item.ticket_type_id) || typeof item.name !== 'string' || !item.name.trim()
        || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10
        || !Number.isSafeInteger(item.unit_price_minor) || item.unit_price_minor < 0
        || !Number.isSafeInteger(item.line_total_minor) || item.line_total_minor !== item.unit_price_minor * item.quantity) return null;
    seen.add(item.ticket_type_id);
    count += item.quantity;
    if (count > 10) return null;
    items.push({ ticketTypeId: item.ticket_type_id, quantity: item.quantity });
  }
  const pendingEdit = value.pending_edit && typeof value.pending_edit === 'object' ? value.pending_edit : null;
  const pendingItems = pendingEdit && Array.isArray(pendingEdit.items)
    ? pendingEdit.items.map((item) => ({ ticketTypeId: item.ticket_type_id, quantity: item.quantity }))
    : null;
  if (pendingItems && (!pendingItems.length || pendingItems.length > 10
      || pendingItems.some((item) => !UUID_PATTERN.test(item.ticketTypeId || '') || !Number.isInteger(item.quantity) || item.quantity < 1)
      || pendingItems.reduce((sum, item) => sum + item.quantity, 0) > 10)) return null;
  return {
    orderId: value.order_id,
    checkoutAttemptId: pendingEdit?.checkout_attempt_id || value.checkout_attempt_id,
    reservationExpiresAt: value.reservation_expires_at,
    quote: {
      event_id: eventId,
      currency: value.currency,
      items: quoteItems,
      subtotal_minor: value.subtotal_minor,
      role_fee_minor: value.role_fee_minor,
      discount_minor: value.discount_minor,
      total_minor: value.total_minor,
      is_advisory: true,
    },
    items: pendingItems || items,
    editPending: Boolean(pendingEdit),
    couponCode: typeof pendingEdit?.coupon_code === 'string' ? pendingEdit.coupon_code : typeof value.coupon_code === 'string' ? value.coupon_code : null,
  };
}

async function loadActiveReservation(eventId) {
  const { data, error } = await supabase.rpc('get_my_active_event_checkout', { p_event_id: eventId });
  if (error) throw new Error('checkout_recovery_unavailable');
  if (data == null) return null;
  const parsed = normalizeActiveCheckout(data, eventId);
  if (!parsed || Date.parse(parsed.reservationExpiresAt) <= Date.now()) return null;
  return parsed;
}

async function getAuthenticatedUser() {
  const { data: sessionData } = await supabase.auth.getSession();
  const user = sessionData.session?.user;
  if (!user) return null;
  if (!user.email_confirmed_at) {
    routeToAccount('/signin');
    return null;
  }
  const { data: assurance, error: assuranceError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (assuranceError || !assurance || await currentSessionRequiresMfa(assurance)) {
    routeToAccount('/mfa');
    return null;
  }
  return user;
}

async function currentSessionRequiresMfa(assurance) {
  if (assurance?.currentLevel === 'aal2') return false;
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error || !data) return true;
  return isMfaRequiredForSession(assurance, data.all || []);
}

function checkoutErrorMessage(code) {
  const messages = {
    ticket_inventory_unavailable: 'A disponibilidade mudou. Volte ao evento para escolher ingressos disponíveis.',
    ticket_sales_ended: 'O período de venda deste ingresso terminou.',
    ticket_quantity_limit: 'A quantidade selecionada ultrapassa o limite por compra.',
    ticket_order_quantity_limit: 'O limite por pedido é de 10 ingressos.',
    event_unavailable: 'Este evento não está mais disponível para compra.',
    host_payment_account_not_ready: 'A casa ainda está preparando o recebimento de pagamentos para este evento.',
    host_payment_account_unavailable: 'O pagamento deste evento está temporariamente indisponível.',
    minimum_age_18_required: 'Complete seu perfil para continuar a compra.',
    profile_completion_required: 'Falta uma informação no seu perfil para concluir a compra.',
    authentication_required: 'Entre na sua conta Matchie para continuar.',
    mfa_required: 'Confirme sua autenticação em duas etapas para continuar.',
    rate_limited: 'Muitas tentativas em pouco tempo. Aguarde e tente novamente.',
    checkout_busy: 'Estamos validando sua reserva. Aguarde alguns segundos e tente novamente.',
    checkout_reservation_expired: 'Sua reserva expirou. Volte ao evento para escolher os ingressos novamente.',
    checkout_attempt_closed: 'Esta tentativa de compra foi encerrada. Volte ao evento e selecione os ingressos novamente.',
    checkout_payment_processing: 'Seu pagamento ainda está sendo processado. Confira o status antes de iniciar outra compra.',
    checkout_provider_unavailable: 'O meio de pagamento está indisponível neste momento. Tente novamente em instantes.',
    checkout_service_unavailable: 'Não foi possível iniciar o checkout. Tente novamente em instantes.',
  };
  return messages[code] || 'Não foi possível iniciar o checkout. Confira sua seleção e tente novamente.';
}

async function renderCheckout(message = '', { kind = 'error' } = {}) {
  clearInterval(reservationTimer);
  if (!cart) {
    renderCard({ eyebrow: 'SELEÇÃO NÃO ENCONTRADA', title: 'Escolha seus ingressos', copy: 'Selecione os ingressos na página do evento para continuar.', body: '<div class="checkout-actions"><a class="checkout-button" href="/events">Explorar eventos</a></div>', message });
    return;
  }
  if (!eventDetails) {
    renderCard({ title: 'Carregando evento', copy: 'Estamos conferindo os ingressos e o total da sua compra.' });
    try { eventDetails = await loadEventDetails(cart.eventId); } catch {
      renderCard({ eyebrow: 'EVENTO INDISPONÍVEL', title: 'Não foi possível carregar o evento', copy: 'Volte à página do evento para conferir a disponibilidade.', body: `<div class="checkout-actions"><a class="checkout-button" href="${esc(cart.returnPath)}">Voltar ao evento</a></div>` });
      return;
    }
  }
  const user = await getAuthenticatedUser();
  if (!user) {
    if (!accountRedirecting) accountGate(message);
    return;
  }
  if (!currentQuote) {
    renderCard({ title: 'Conferindo os ingressos', copy: 'Consultando novamente a disponibilidade e os valores do evento.' });
    try { currentQuote = await fetchQuote(cart); } catch (error) {
      renderCard({ eyebrow: 'SELEÇÃO INDISPONÍVEL', title: 'Atualize sua seleção', copy: 'Os valores e a disponibilidade são validados pelo Matchie antes da reserva.', body: `<div class="checkout-actions"><a class="checkout-button" href="${esc(cart.returnPath)}">Voltar ao evento</a></div>`, message: checkoutErrorMessage(error.message), kind: 'error' });
      return;
    }
  }
  const attemptId = getCheckoutAttemptId(cart);
  if (!attemptId) {
    renderCard({ title: 'Ative o armazenamento do navegador', copy: 'O Matchie precisa guardar uma referência segura para retomar a compra sem duplicar a reserva.', body: `<div class="checkout-actions"><a class="checkout-secondary" href="${esc(cart.returnPath)}">Voltar ao evento</a></div>`, message: 'Não foi possível salvar sua tentativa de compra.', kind: 'error' });
    return;
  }

  const eventName = typeof eventDetails.title === 'string' ? eventDetails.title : 'Seu evento';
  const quoteSummary = summaryMarkup(currentQuote);
  const previousReservation = activeReservation
    ? '<p class="checkout-secure">Encontramos uma reserva ativa na sua conta. Ao continuar, o Matchie vai retomar ou atualizar essa mesma reserva.</p>'
    : '';
  const content = `${eventMetaMarkup()}${quoteSummary}${previousReservation}<p class="checkout-secure">O pagamento é processado pela Stripe. A reserva dos ingressos só é criada quando você continuar.</p><div class="checkout-actions"><button id="checkout-continue" class="checkout-button" type="button">Continuar para pagamento</button><a class="checkout-secondary" href="${esc(cart.returnPath)}">Alterar ingressos</a><a class="checkout-secondary" href="/tickets">Meus ingressos</a></div>`;
  renderCard({ eyebrow: 'INGRESSOS', title: `Garanta seu lugar em ${eventName}`, copy: 'Confira os valores e continue com segurança no navegador.', body: content, message, kind });
  root.querySelector('#checkout-continue')?.addEventListener('click', () => void beginCheckout(attemptId));
}

async function invokeEventCheckout(attemptId, { editSourceOrderId = null } = {}) {
  const requestBody = {
    event_id: cart.eventId,
    items: cart.items.map((item) => ({ ticket_type_id: item.ticketTypeId, quantity: item.quantity })),
    checkout_attempt_id: attemptId,
    ...(editSourceOrderId ? { edit_source_order_id: editSourceOrderId } : {}),
  };
  const data = await postAuthenticatedApi('/api/event-checkout', requestBody);
  if (data.error === 'minimum_age_18_required') {
    if (!await completeSavedProfileForCheckout()) throw new Error('profile_completion_required');
    const retry = await postAuthenticatedApi('/api/event-checkout', requestBody);
    if (typeof retry.error === 'string') throw new Error(retry.error);
    return validateEventCheckoutResponse(retry);
  }
  return validateEventCheckoutResponse(data);
}

async function postAuthenticatedApi(path, body) {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  if (sessionError || !accessToken) throw new Error('authentication_required');
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      apikey: publicConfig.publishableKey,
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  if (!payload || typeof payload !== 'object') throw new Error('checkout_service_unavailable');
  if (!response.ok && typeof payload.error !== 'string') throw new Error('checkout_service_unavailable');
  return payload;
}

async function completeSavedProfileForCheckout() {
  const result = await postAuthenticatedApi('/api/complete-saved-profile', {});
  if (result.status === 'completed') return true;
  if (result.error === 'profile_completion_required') return false;
  throw new Error(result.error || 'profile_service_unavailable');
}

function validateEventCheckoutResponse(data) {
  if (!data || typeof data !== 'object') throw new Error('checkout_response_invalid');
  if (typeof data.error === 'string') throw new Error(data.error);
  if (!UUID_PATTERN.test(data.order_id || '') || !['pending_payment', 'paid'].includes(data.status)) throw new Error('checkout_response_invalid');
  return data;
}

async function beginCheckout(attemptId, overrideMessage = '') {
  if (busy) return;
  busy = true;
  try {
    const user = await getAuthenticatedUser();
    if (!user) return;
    if (!publicConfig.stripePublishableKey || !publicConfig.stripePublishableKey.startsWith('pk_test_')) {
      renderCheckout('O ambiente atual não está configurado com uma chave publicável Stripe de teste.', { kind: 'error' });
      return;
    }
    if (!activeReservation) {
      try { activeReservation = await loadActiveReservation(cart.eventId); } catch (error) {
        renderCheckout(checkoutErrorMessage(error.message), { kind: 'error' });
        return;
      }
    }
    const activeItems = activeReservation?.items || [];
    const reuseExisting = activeReservation && sameSelection(cart.items, activeItems);
    const id = reuseExisting ? activeReservation.checkoutAttemptId : attemptId;
    const editSourceOrderId = activeReservation && !reuseExisting ? activeReservation.orderId : null;
    renderCard({ eyebrow: 'RESERVA SEGURA', title: 'Protegendo seus ingressos', copy: 'O Matchie está validando o lote e criando uma reserva temporária antes de abrir o pagamento.' });
    const result = await invokeEventCheckout(id, { editSourceOrderId });
    if (!setReturnOrder(result.order_id)) throw new Error('checkout_storage_unavailable');
    if (result.status === 'paid' || result.payment_intent_status === 'succeeded' || result.payment_intent_status === 'processing') {
      await renderReturn(result.order_id);
      return;
    }
    const exactReservation = await loadActiveReservation(cart.eventId).catch(() => null);
    if (!exactReservation || exactReservation.orderId !== result.order_id
        || !validateQuote(exactReservation.quote, cart)) {
      renderCard({ eyebrow: 'RESERVA SEGURA', title: 'Confira o status da reserva', copy: 'O Matchie iniciou a reserva, mas não conseguiu validar os valores finais. O pagamento não será exibido até essa conferência.', body: `<div class="checkout-actions"><a class="checkout-button" href="/checkout/return?order_id=${encodeURIComponent(result.order_id)}">Consultar status</a><button class="checkout-secondary" id="retry-reservation">Tentar novamente</button></div>`, message: 'Nenhum pagamento foi confirmado.', kind: 'error' });
      root.querySelector('#retry-reservation')?.addEventListener('click', () => void beginCheckout(id));
      return;
    }
    activeReservation = exactReservation;
    currentQuote = exactReservation.quote;
    const exactPaymentAmounts = resolvePaymentAmounts(result, currentQuote);
    const paymentInput = {
      orderId: result.order_id,
      amountMinor: exactPaymentAmounts?.amountMinor,
      currency: exactPaymentAmounts?.currency,
      clientSecret: result.payment_intent_client_secret,
      stripeAccountId: result.stripe_account_id || null,
      customerId: result.customer_id || null,
      customerSessionClientSecret: result.customer_session_client_secret || null,
      reservationExpiresAt: result.reservation_expires_at,
    };
    if (!exactPaymentAmounts || typeof paymentInput.clientSecret !== 'string'
        || !Number.isSafeInteger(paymentInput.amountMinor) || paymentInput.amountMinor <= 0
        || !['BRL', 'USD', 'EUR'].includes(paymentInput.currency)
        || !(paymentInput.stripeAccountId === null || /^acct_[A-Za-z0-9]+$/.test(paymentInput.stripeAccountId))
        || !(paymentInput.customerId === null || typeof paymentInput.customerId === 'string')
        || !(paymentInput.customerSessionClientSecret === null || typeof paymentInput.customerSessionClientSecret === 'string')
        || ((paymentInput.customerId === null) !== (paymentInput.customerSessionClientSecret === null))
        || !Number.isFinite(Date.parse(paymentInput.reservationExpiresAt))) {
      throw new Error('checkout_response_invalid');
    }
    await renderPayment(paymentInput, overrideMessage);
  } catch (error) {
    const code = error instanceof Error ? error.message : 'checkout_service_unavailable';
    if (code === 'authentication_required') { routeToAccount('/signin'); return; }
    if (code === 'mfa_required') { routeToAccount('/mfa'); return; }
    if (['minimum_age_18_required', 'profile_completion_required'].includes(code)) { routeToAccount('/signin?flow=profile'); return; }
    if (['checkout_attempt_closed', 'checkout_reservation_expired'].includes(code)) {
      await renderExpired(code);
      return;
    }
    renderCheckout(checkoutErrorMessage(code), { kind: 'error' });
  } finally {
    busy = false;
  }
}

function reservationSeconds(expiresAt) {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - Date.now()) / 1000));
}

function countdownLabel(seconds) {
  if (seconds <= 0) return 'A reserva expirou. Escolha os ingressos novamente.';
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `Ingressos reservados por mais ${minutes}:${String(remainingSeconds).padStart(2, '0')}.`;
}

async function renderPayment(input, message = '') {
  clearInterval(reservationTimer);
  const remaining = reservationSeconds(input.reservationExpiresAt);
  const body = `<div class="checkout-items">${ticketRows(currentQuote)}</div><div class="checkout-summary"><div class="checkout-summary-row"><span>Total da compra</span><strong class="checkout-total">${esc(money(input.amountMinor, input.currency))}</strong></div></div><p id="checkout-countdown" class="checkout-countdown" aria-live="polite">${esc(countdownLabel(remaining))}</p>${messageMarkup(message, 'error')}<div class="checkout-payment"><div id="payment-element" class="checkout-payment-element"><span class="checkout-loading-dot"></span>Carregando pagamentos seguros…</div><div id="payment-error"></div><button id="payment-submit" class="checkout-button" type="button" disabled>Confirmar pagamento</button></div><div class="checkout-actions"><a class="checkout-secondary" href="/checkout/return?order_id=${encodeURIComponent(input.orderId)}">Ver status do pagamento</a></div>`;
  renderCard({ eyebrow: 'PAGAMENTO SEGURO', title: 'Escolha como pagar', copy: 'Seus ingressos estão reservados temporariamente enquanto você conclui o pagamento.', body });
  const paymentElementRoot = root.querySelector('#payment-element');
  const button = root.querySelector('#payment-submit');
  const errorNode = root.querySelector('#payment-error');
  const countdownNode = root.querySelector('#checkout-countdown');
  let seconds = remaining;
  const refreshCountdown = () => {
    seconds = reservationSeconds(input.reservationExpiresAt);
    countdownNode.textContent = countdownLabel(seconds);
    button.disabled = seconds <= 0 || !paymentReady || confirming;
  };
  let paymentReady = false;
  let confirming = false;
  reservationTimer = setInterval(refreshCountdown, 1000);
  refreshCountdown();

  try {
    const stripePromise = loadStripe(publicConfig.stripePublishableKey, input.stripeAccountId
      ? { stripeAccount: input.stripeAccountId, locale: 'pt-BR' }
      : { locale: 'pt-BR' });
    const stripe = await stripePromise;
    if (!stripe) throw new Error('stripe_unavailable');
    const { paymentIntent, error: retrieveError } = await stripe.retrievePaymentIntent(input.clientSecret);
    if (retrieveError || !paymentIntent) throw new Error('payment_status_unavailable');
    if (!isPaymentIntentFormStatus(paymentIntent.status)) {
      await renderReturn(input.orderId);
      return;
    }
    const elements = stripe.elements({
      clientSecret: input.clientSecret,
      ...(input.customerSessionClientSecret ? { customerSessionClientSecret: input.customerSessionClientSecret } : {}),
      appearance: PAYMENT_APPEARANCE,
    });
    const element = elements.create('payment', {
      layout: { type: 'accordion', defaultCollapsed: false },
      fields: { billingDetails: { name: 'always' } },
    });
    element.mount(paymentElementRoot);
    element.on('ready', () => {
      paymentReady = true;
      button.disabled = seconds <= 0 || confirming;
      paymentElementRoot.dataset.ready = 'true';
    });
    element.on('loaderror', () => {
      errorNode.innerHTML = messageMarkup('Não foi possível carregar os meios de pagamento. Atualize a página para tentar novamente.', 'error');
    });
    button.addEventListener('click', async () => {
      if (!paymentReady || confirming || reservationSeconds(input.reservationExpiresAt) <= 0) return;
      confirming = true;
      button.disabled = true;
      button.textContent = 'Confirmando pagamento…';
      errorNode.innerHTML = '';
      try {
        const result = await stripe.confirmPayment({
          elements,
          confirmParams: { return_url: returnUrl(input.orderId) },
          redirect: 'if_required',
        });
        if (result.error) {
          const { paymentIntent: latest } = await stripe.retrievePaymentIntent(input.clientSecret).catch(() => ({ paymentIntent: null }));
          if (latest && ['succeeded', 'processing'].includes(latest.status)) {
            await renderReturn(input.orderId);
            return;
          }
          const code = PAYMENT_FAILURE_CODES.has(result.error.code) ? result.error.code : '';
          const copy = code === 'card_declined'
            ? 'O pagamento foi recusado. Confira os dados ou escolha outra forma de pagamento.'
            : code === 'insufficient_funds'
              ? 'O pagamento não foi aprovado. Confira o saldo ou escolha outra forma de pagamento.'
              : 'Não foi possível confirmar o pagamento. Confira os dados e tente novamente.';
          errorNode.innerHTML = messageMarkup(copy, 'error');
          return;
        }
        if (result.paymentIntent && ['succeeded', 'processing'].includes(result.paymentIntent.status)) {
          await renderReturn(input.orderId);
          return;
        }
        errorNode.innerHTML = messageMarkup('O pagamento ainda não foi confirmado. Consulte o status ou tente novamente.', 'info');
      } catch {
        errorNode.innerHTML = messageMarkup('Não foi possível confirmar o pagamento. Acesse o status para conferir a atualização do servidor.', 'error');
      } finally {
        confirming = false;
        button.textContent = 'Confirmar pagamento';
        refreshCountdown();
      }
    });
  } catch {
    paymentElementRoot.innerHTML = messageMarkup('Não foi possível carregar o pagamento. Atualize esta página para retomar a mesma reserva.', 'error');
    button.hidden = true;
  }
}

async function fetchOrder(orderId) {
  const { data, error } = await supabase.rpc('get_my_event_order', { p_order_id: orderId });
  if (error || !data || typeof data !== 'object' || data.id !== orderId) throw new Error('order_unavailable');
  return data;
}

function validOrder(order) {
  return UUID_PATTERN.test(order.id || '') && UUID_PATTERN.test(order.event_id || '')
    && typeof order.event_title === 'string' && typeof order.status === 'string'
    && Number.isSafeInteger(order.total_minor) && ['BRL', 'USD', 'EUR'].includes(order.currency)
    && Array.isArray(order.items) && Array.isArray(order.tickets);
}

async function renderReturn(orderId, { immediate = false } = {}) {
  clearTimeout(returnPollTimer);
  clearInterval(reservationTimer);
  if (returnOrderId !== orderId) returnPollCount = 0;
  if (!UUID_PATTERN.test(orderId)) {
    history.replaceState({}, '', '/checkout/return');
    renderCard({ eyebrow: 'COMPRA MATCHIE', title: 'Pedido não encontrado', copy: 'Entre na sua conta para consultar o status da compra.', body: '<div class="checkout-actions"><a class="checkout-button" href="/signin">Entrar</a><a class="checkout-secondary" href="/events">Explorar eventos</a></div>', message: 'O link de retorno não contém um identificador válido.', kind: 'error' });
    return;
  }
  if (!setReturnOrder(orderId)) {
    renderCard({ eyebrow: 'COMPRA MATCHIE', title: 'Ative o armazenamento do navegador', copy: 'Precisamos guardar a referência segura do pedido para acompanhar a confirmação.', message: 'Não foi possível salvar a referência desta compra.', kind: 'error' });
    return;
  }
  returnOrderId = orderId;
  history.replaceState({}, '', `/checkout/return?order_id=${encodeURIComponent(orderId)}`);
  const user = await getAuthenticatedUser();
  if (!user) {
    if (!accountRedirecting) accountGate('Entre na conta Matchie usada para iniciar esta compra.');
    return;
  }
  let order;
  try { order = await fetchOrder(orderId); } catch {
    renderCard({ eyebrow: 'STATUS DA COMPRA', title: 'Não foi possível consultar o pedido', copy: 'Confira se entrou na conta Matchie usada na compra e tente novamente.', body: `<div class="checkout-actions"><button id="retry-return" class="checkout-button">Consultar novamente</button><a class="checkout-secondary" href="/tickets">Meus ingressos</a></div>`, message: 'O status exibido pelo navegador não substitui a confirmação do backend.', kind: 'error' });
    root.querySelector('#retry-return')?.addEventListener('click', () => void renderReturn(orderId));
    return;
  }
  if (!validOrder(order)) {
    renderCard({ eyebrow: 'STATUS DA COMPRA', title: 'Pedido em atualização', copy: 'Estamos aguardando o backend confirmar o pagamento e emitir os ingressos.', body: `<div class="checkout-actions"><button id="retry-return" class="checkout-button">Atualizar status</button></div>` });
    root.querySelector('#retry-return')?.addEventListener('click', () => void renderReturn(orderId));
    return;
  }
  const state = getOrderReturnState(order);
  const orderEvent = eventDetails?.id === order.event_id ? eventDetails : await loadEventDetails(order.event_id).catch(() => null);
  eventDetails = orderEvent;
  if (state === 'paid') {
    clearCartAndAttempt();
    clearReturnOrder(orderId);
    renderSuccess(order, orderEvent);
    return;
  }
  if (state === 'paid_pending_tickets') {
    renderCard({ eyebrow: 'PAGAMENTO RECEBIDO', title: 'Estamos emitindo seus ingressos', copy: 'O pagamento foi confirmado e o Matchie está finalizando a emissão. Esta tela atualiza automaticamente.', body: `${eventMetaMarkup(orderEvent)}<div class="checkout-summary"><div class="checkout-summary-row"><span>Total pago</span><strong>${esc(money(order.total_minor, order.currency))}</strong></div></div><div class="checkout-actions"><button id="retry-return" class="checkout-button">Verificar novamente</button></div>` });
    root.querySelector('#retry-return')?.addEventListener('click', () => void renderReturn(orderId));
    if (!immediate) scheduleReturnPoll(orderId);
    return;
  }
  if (state === 'refund_required') {
    renderCard({ eyebrow: 'STATUS DA COMPRA', title: 'Estamos verificando o pagamento', copy: 'O pagamento precisa de uma validação adicional. Não inicie outra compra; o Matchie atualizará esta página quando o backend concluir a análise.', body: `${eventMetaMarkup(orderEvent)}${orderSummaryMarkup(order)}<div class="checkout-actions"><button id="retry-return" class="checkout-button">Atualizar status</button><a class="checkout-secondary" href="/tickets">Meus ingressos</a></div>` });
    root.querySelector('#retry-return')?.addEventListener('click', () => void renderReturn(orderId));
    if (!immediate) scheduleReturnPoll(orderId);
    return;
  }
  if (state === 'refunded' || state === 'partially_refunded') {
    const partial = state === 'partially_refunded';
    renderCard({ eyebrow: 'STATUS DA COMPRA', title: partial ? 'Reembolso parcial processado' : 'Compra reembolsada', copy: partial ? 'Parte do valor foi devolvida. Consulte em Meus ingressos quais ingressos continuam válidos.' : 'O Matchie confirmou o reembolso total desta compra. Os ingressos não estão válidos.', body: `${eventMetaMarkup(orderEvent)}${orderSummaryMarkup(order, 'Valor original do pedido')}<div class="checkout-actions"><a class="checkout-button" href="/tickets">Acessar meus ingressos</a><a class="checkout-secondary" href="/events">Explorar eventos</a></div>` });
    return;
  }
  if (state === 'disputed') {
    renderCard({ eyebrow: 'STATUS DA COMPRA', title: 'Pagamento em análise', copy: 'A Stripe e o Matchie estão verificando este pagamento. Não inicie outra compra enquanto a análise estiver aberta.', body: `${eventMetaMarkup(orderEvent)}${orderSummaryMarkup(order)}<div class="checkout-actions"><button id="retry-return" class="checkout-button">Atualizar status</button><a class="checkout-secondary" href="/tickets">Meus ingressos</a></div>` });
    root.querySelector('#retry-return')?.addEventListener('click', () => void renderReturn(orderId));
    if (!immediate) scheduleReturnPoll(orderId);
    return;
  }
  if (state === 'expired' || state === 'cancelled' || state === 'declined') {
    const retryable = order.status === 'pending_payment' && order.reservation_state === 'active'
      && Date.parse(order.reservation_expires_at) > Date.now();
    if (retryable) {
      const description = state === 'declined'
        ? 'O pagamento não foi aprovado. Sua reserva ainda está ativa, então você pode tentar outra forma de pagamento.'
        : state === 'cancelled'
          ? 'O pagamento foi cancelado. Você ainda pode tentar novamente enquanto a reserva estiver ativa.'
          : 'A forma de pagamento não foi concluída. Tente novamente enquanto os ingressos estiverem reservados.';
      renderCard({ eyebrow: 'PAGAMENTO NÃO CONCLUÍDO', title: state === 'declined' ? 'Pagamento recusado' : state === 'cancelled' ? 'Pagamento cancelado' : 'Pagamento pendente', copy: description, body: `${eventMetaMarkup(orderEvent)}${orderSummaryMarkup(order)}<div class="checkout-actions"><button id="retry-checkout" class="checkout-button">Tentar outro pagamento</button><a class="checkout-secondary" href="/tickets">Meus ingressos</a></div>` });
      root.querySelector('#retry-checkout')?.addEventListener('click', () => void retryCheckout(order));
      return;
    }
    clearCartAndAttempt();
    const title = state === 'expired' ? 'Sua reserva expirou' : state === 'cancelled' ? 'Compra cancelada' : 'Pagamento não aprovado';
    const copy = state === 'expired'
      ? 'Os ingressos foram liberados. Volte ao evento para conferir os lotes e valores atuais.'
      : state === 'cancelled'
        ? 'Esta tentativa foi encerrada. Você pode voltar ao evento e iniciar uma nova compra.'
        : 'O pagamento não foi confirmado. Você pode selecionar os ingressos novamente.';
    renderCard({ eyebrow: 'STATUS DA COMPRA', title, copy, body: `${eventMetaMarkup(orderEvent)}${orderSummaryMarkup(order)}<div class="checkout-actions"><a class="checkout-button" href="${esc(cart?.returnPath || '/events')}">Voltar ao evento</a><a class="checkout-secondary" href="/tickets">Meus ingressos</a></div>` });
    return;
  }
  renderCard({ eyebrow: 'PAGAMENTO PENDENTE', title: 'Estamos confirmando seu pagamento', copy: 'A confirmação chega pelo fluxo seguro da Stripe e do Matchie. Não faça outra compra enquanto o status estiver pendente.', body: `${eventMetaMarkup(orderEvent)}${orderSummaryMarkup(order)}<div class="checkout-actions"><button id="retry-return" class="checkout-button">Atualizar status</button><a class="checkout-secondary" href="/tickets">Meus ingressos</a></div>` });
  root.querySelector('#retry-return')?.addEventListener('click', () => void renderReturn(orderId));
  if (!immediate) scheduleReturnPoll(orderId);
}

function scheduleReturnPoll(orderId) {
  returnPollCount += 1;
  returnPollTimer = setTimeout(() => void renderReturn(orderId), returnPollCount <= 10 ? 2500 : 15000);
}

function orderSummaryMarkup(order, totalLabel = 'Total') {
  const items = order.items.map((item) => `<article class="checkout-ticket"><span>${esc(item.quantity)} × ${esc(item.name)}</span><strong>${esc(money(item.line_total_minor ?? (item.unit_price_minor || 0) * item.quantity, order.currency))}</strong></article>`).join('');
  return `<div class="checkout-summary"><div class="checkout-summary-row"><span>Pedido</span><strong>#${esc(order.reference)}</strong></div>${items}<div class="checkout-summary-row checkout-total"><span>${esc(totalLabel)}</span><strong>${esc(money(order.total_minor, order.currency))}</strong></div></div>`;
}

function renderSuccess(order, event) {
  const itemMarkup = order.items.map((item) => `<article class="checkout-ticket"><span>${esc(item.quantity)} × ${esc(item.name)}</span><strong>${esc(money(item.line_total_minor ?? (item.unit_price_minor || 0) * item.quantity, order.currency))}</strong></article>`).join('');
  const body = `<div class="checkout-success-mark" aria-hidden="true">✓</div>${eventMetaMarkup(event)}<div class="checkout-summary"><div class="checkout-summary-row"><span>Pedido</span><strong>#${esc(order.reference)}</strong></div>${itemMarkup}<div class="checkout-summary-row checkout-total"><span>Valor pago</span><strong>${esc(money(order.total_minor, order.currency))}</strong></div><div class="checkout-summary-row"><span>Ingressos emitidos</span><strong>${esc(order.tickets.filter((ticket) => ticket.status === 'valid').length)}</strong></div></div><div class="checkout-secure">Ingresso garantido. Agora começa a experiência! Seus ingressos ficam vinculados à conta Matchie desta compra. Você pode acessá-los pelo navegador em “Meus ingressos”; o aplicativo é opcional.</div><div class="checkout-actions"><a class="checkout-button" href="/tickets">Acessar meus ingressos</a><a class="checkout-secondary" href="/events">Explorar eventos</a></div><h2 class="checkout-app-invite">Leve sua experiência com você</h2><p class="checkout-copy">Baixe o Matchie para ter seus ingressos sempre à mão, descobrir quem também vai ao evento, conhecer pessoas, dar Match e combinar o rolê antes do show.</p>${storeLinksMarkup()}`;
  renderCard({ eyebrow: 'COMPRA CONFIRMADA', title: 'Ingresso garantido. Agora começa a experiência!', copy: event?.title || order.event_title, body });
}

async function retryCheckout(order) {
  const savedCart = normalizeCheckoutCart(localStorage.getItem(CHECKOUT_CART_KEY));
  cart = restoreCheckoutCartForOrder(order, savedCart);
  if (!cart) {
    renderCard({ eyebrow: 'RETOMAR PAGAMENTO', title: 'Seleção não encontrada', copy: 'Volte à página do evento para conferir os ingressos novamente.', body: '<div class="checkout-actions"><a class="checkout-button" href="/events">Explorar eventos</a></div>' });
    return;
  }
  try { localStorage.setItem(CHECKOUT_CART_KEY, JSON.stringify(cart)); } catch { /* checkout retry will report storage errors */ }
  const attemptId = getCheckoutAttemptId(cart);
  if (!attemptId) { renderCheckout('Não foi possível retomar a referência da tentativa.', { kind: 'error' }); return; }
  try { currentQuote = await fetchQuote(cart); } catch {
    renderCheckout('A seleção atual não está mais disponível. Volte ao evento para escolher novamente.', { kind: 'error' });
    return;
  }
  await beginCheckout(attemptId);
}

async function renderExpired(code) {
  clearCartAndAttempt();
  renderCard({ eyebrow: 'RESERVA ENCERRADA', title: 'Escolha os ingressos novamente', copy: checkoutErrorMessage(code), body: `<div class="checkout-actions"><a class="checkout-button" href="${esc(cart?.returnPath || '/events')}">Voltar ao evento</a><a class="checkout-secondary" href="/events">Explorar eventos</a></div>` });
}

function ticketStatusLabel(ticket) {
  if (ticket.ticket_status === 'checked_in') return 'Entrada já validada';
  if (ticket.ticket_status === 'cancelled') return 'Ingresso cancelado';
  if (ticket.ticket_status === 'transferred') return 'Ingresso transferido';
  if (ticket.order_status === 'refunded' || ticket.order_status === 'disputed') return 'Pedido indisponível';
  return 'Ingresso válido';
}

async function renderTickets(message = '') {
  clearInterval(reservationTimer);
  const user = await getAuthenticatedUser();
  if (!user) {
    if (accountRedirecting) return;
    const previousCart = normalizeCheckoutCart(localStorage.getItem(CHECKOUT_CART_KEY));
    if (previousCart) cart = previousCart;
    accountGate('Entre na conta que usou para comprar ou receber os ingressos.');
    return;
  }
  const { data, error } = await supabase.rpc('get_my_event_tickets');
  if (error || !Array.isArray(data)) {
    renderCard({ eyebrow: 'MEUS INGRESSOS', title: 'Não foi possível carregar seus ingressos', copy: 'Entre na sua conta Matchie e tente novamente.', body: '<div class="checkout-actions"><button class="checkout-button" id="tickets-reload">Tentar novamente</button></div>', message: 'Seus ingressos continuam vinculados à sua conta.', kind: 'error' });
    root.querySelector('#tickets-reload')?.addEventListener('click', () => void renderTickets());
    return;
  }
  if (!data.length) {
    renderCard({ eyebrow: 'MEUS INGRESSOS', title: 'Seus próximos eventos aparecem aqui', copy: 'Quando você comprar ou receber um ingresso, ele estará disponível nesta página e no aplicativo Matchie.', body: '<div class="checkout-actions"><a class="checkout-button" href="/events">Explorar eventos</a></div>', message });
    return;
  }
  const cards = data.map((ticket) => {
    const place = [ticket.venue_name, ticket.venue_address, ticket.city].filter(Boolean).join(' · ');
    const canShowQr = ticket.ticket_status === 'valid' && ['paid', 'partially_refunded'].includes(ticket.order_status);
    return `<article class="checkout-ticket-card" data-ticket-card="${esc(ticket.ticket_id)}"><div class="checkout-ticket-heading"><div><p class="checkout-eyebrow">${esc(ticketStatusLabel(ticket))}</p><h2>${esc(ticket.event_title)}</h2></div><span class="checkout-ticket-number">#${esc(ticket.ticket_number)}</span></div><p>${esc(ticket.ticket_name)}</p><p>${esc(formatDate(ticket.starts_at, ticket.event_timezone))}</p><p>${esc(place)}</p><p>Pedido #${esc(ticket.order_reference)}</p>${canShowQr ? `<button class="checkout-secondary" type="button" data-ticket-qr="${esc(ticket.ticket_id)}">Exibir ingresso</button><div class="checkout-qr-slot" id="qr-${esc(ticket.ticket_id)}"></div>` : ''}</article>`;
  }).join('');
  renderCard({ eyebrow: 'MEUS INGRESSOS', title: 'Seus ingressos, sempre à mão', copy: 'Acesse pelo navegador com sua conta Matchie. O download do aplicativo é opcional.', body: `<div class="checkout-ticket-list">${cards}</div><div class="checkout-actions"><a class="checkout-secondary" href="/events">Explorar eventos</a></div>`, message });
  root.querySelectorAll('[data-ticket-qr]').forEach((button) => {
    button.addEventListener('click', () => void showTicketQr(button));
  });
}

async function showTicketQr(button) {
  if (button.disabled) return;
  const ticketId = button.dataset.ticketQr;
  const slot = root.querySelector(`#qr-${CSS.escape(ticketId)}`);
  if (!ticketId || !slot) return;
  button.disabled = true;
  button.textContent = 'Preparando ingresso…';
  try {
    const { data, error } = await supabase.rpc('issue_member_event_ticket_qr', { p_ticket_id: ticketId });
    if (error) throw new Error(error.message || 'ticket_qr_unavailable');
    const result = Array.isArray(data) ? data[0] : null;
    if (!result || typeof result.qr_token !== 'string' || !Number.isFinite(Date.parse(result.expires_at))) throw new Error('ticket_qr_unavailable');
    const image = await QRCode.toDataURL(result.qr_token, {
      errorCorrectionLevel: 'M', margin: 2, width: 240,
      color: { dark: '#120b16', light: '#ffffff' },
    });
    slot.innerHTML = `<div class="checkout-qr"><img src="${image}" alt="QR code seguro do ingresso"><p>Apresente este código na entrada. Disponível até ${esc(formatDate(result.expires_at))}.</p></div>`;
    button.textContent = 'Atualizar código';
    button.disabled = false;
  } catch (error) {
    const message = /window_closed|checkin_window_closed/i.test(error.message || '')
      ? 'O código de entrada ficará disponível próximo ao evento.'
      : 'Não foi possível gerar o código agora. Tente novamente mais tarde.';
    slot.innerHTML = messageMarkup(message, 'info');
    button.textContent = 'Tentar novamente';
    button.disabled = false;
  }
}

async function initCheckout() {
  try {
    publicConfig = await loadConfig();
    supabase = createClient(publicConfig.supabaseUrl, publicConfig.publishableKey, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: false, flowType: 'pkce' },
    });
  } catch {
    renderCard({ eyebrow: 'CHECKOUT MATCHIE', title: 'Não foi possível iniciar', copy: 'O serviço de acesso está temporariamente indisponível.', message: 'Atualize a página em instantes.', kind: 'error' });
    return false;
  }

  const path = location.pathname.replace(/\/+$/, '') || '/checkout';
  const params = new URLSearchParams(location.search);
  if (path === '/checkout/return') {
    returnOrderId = params.get('order_id') || '';
    returnPollCount = 0;
    history.replaceState({}, '', '/checkout/return');
    await renderReturn(returnOrderId);
    return false;
  }
  if (path === '/tickets') {
    history.replaceState({}, '', '/tickets');
    await renderTickets();
    return false;
  }

  cart = normalizeCheckoutCart(localStorage.getItem(CHECKOUT_CART_KEY));
  if (!cart) {
    renderCard({ eyebrow: 'INGRESSOS', title: 'Sua seleção expirou', copy: 'Volte ao evento e selecione os ingressos novamente.', body: '<div class="checkout-actions"><a class="checkout-button" href="/events">Explorar eventos</a></div>' });
    return false;
  }
  try {
    eventDetails = await loadEventDetails(cart.eventId);
    const user = await getAuthenticatedUser();
    if (!user && accountRedirecting) return false;
    if (user) {
      activeReservation = await loadActiveReservation(cart.eventId);
      if (activeReservation && sameSelection(cart.items, activeReservation.items)) {
        const quoteFromReservation = activeReservation.quote;
        if (validateQuote(quoteFromReservation, cart)) {
          currentQuote = quoteFromReservation;
          const attemptId = activeReservation.checkoutAttemptId;
          await beginCheckout(attemptId);
          return true;
        }
      }
    }
    currentQuote = await fetchQuote(cart);
    await renderCheckout();
    return false;
  } catch (error) {
    const code = error instanceof Error ? error.message : 'checkout_service_unavailable';
    if (code === 'authentication_required') { await renderCheckout(); return false; }
    if (['minimum_age_18_required', 'profile_completion_required'].includes(code)) { routeToAccount('/signin?flow=profile'); return false; }
    renderCard({ eyebrow: 'SELEÇÃO INDISPONÍVEL', title: 'Não foi possível preparar sua compra', copy: 'Volte ao evento para conferir a disponibilidade dos ingressos.', body: `<div class="checkout-actions"><a class="checkout-button" href="${esc(cart.returnPath)}">Voltar ao evento</a></div>`, message: checkoutErrorMessage(code), kind: 'error' });
    return false;
  }
}

void initCheckout();
