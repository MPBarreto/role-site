import config from './config.js';
import { initializeTracking } from './tracking.js';

let contactToken = null;
let contactTokenPromise = null;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const toast = $('[data-toast]');
function showToast(message) {
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('show'), 3200);
}

const header = $('[data-header]');
const onScroll = () => header?.classList.toggle('scrolled', window.scrollY > 20);
onScroll();
addEventListener('scroll', onScroll, { passive: true });

const menuButton = $('[data-menu-toggle]');
const mobileMenu = $('[data-mobile-menu]');
menuButton?.addEventListener('click', () => {
  const open = mobileMenu?.classList.toggle('open');
  menuButton.setAttribute('aria-expanded', String(Boolean(open)));
  menuButton.setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
  menuButton.textContent = open ? 'Fechar' : 'Menu';
});
$$('[data-mobile-menu] a').forEach(link => link.addEventListener('click', () => {
  mobileMenu?.classList.remove('open');
  menuButton?.setAttribute('aria-expanded', 'false');
  menuButton?.setAttribute('aria-label', 'Abrir menu');
  if (menuButton) menuButton.textContent = 'Menu';
}));

const observer = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
  entries.forEach(entry => {
    if (!entry.isIntersecting) return;
    entry.target.classList.add('visible');
    observer.unobserve(entry.target);
  });
}, { threshold: 0.12 }) : null;
$$('.reveal').forEach(element => observer ? observer.observe(element) : element.classList.add('visible'));

function configureStoreLinks() {
  const stores = [
    {
      selector: '[data-app-store]',
      url: config.APP_STORE_URL,
      visible: config.SHOW_APP_STORE_BADGE,
      unavailableMessage: 'O link da App Store será liberado assim que o app estiver publicado.'
    },
    {
      selector: '[data-play-store]',
      url: config.GOOGLE_PLAY_URL,
      visible: config.SHOW_GOOGLE_PLAY_BADGE,
      unavailableMessage: 'O link do Google Play será liberado assim que o app estiver publicado.'
    }
  ];
  let hasVisibleStore = false;

  stores.forEach(({ selector, url, visible, unavailableMessage }) => {
    $$(selector).forEach(element => {
      const enabled = visible;
      element.hidden = !enabled;
      if (!enabled) return;

      hasVisibleStore = true;
      if (url) {
        element.href = url;
        element.target = '_blank';
        element.rel = 'noopener';
      } else {
        element.addEventListener('click', event => {
          event.preventDefault();
          showToast(unavailableMessage);
        });
      }
    });
  });

  const storeColumn = $('[data-store-links]');
  if (storeColumn) storeColumn.hidden = !hasVisibleStore;
}

function configureProducerLinks() {
  if (!config.PRODUCER_SIGNUP_URL) return;
  $$('[data-producer-link]').forEach(element => {
    element.href = config.PRODUCER_SIGNUP_URL;
    element.target = '_blank';
    element.rel = 'noopener';
  });
}

function formatEventDate(iso) {
  if (!iso) return 'PRÓXIMO ROLÊ';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'PRÓXIMO ROLÊ';
  const day = new Intl.DateTimeFormat('pt-BR', { day: '2-digit' }).format(date);
  const month = new Intl.DateTimeFormat('pt-BR', { month: 'short' }).format(date).replace('.', '').toUpperCase();
  const time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(date);
  return `${day} ${month} · ${time}`;
}

function formatMoney(minor, currency = 'BRL') {
  if (minor === null || minor === undefined || !Number.isFinite(Number(minor))) return null;
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency, minimumFractionDigits: 0 }).format(Number(minor) / 100);
}

function addTextElement(parent, tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = value;
  parent.append(element);
  return element;
}

function eventSlug(value) {
  return String(value || 'role').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 96).replace(/-+$/g, '') || 'role';
}

function createEventShareButton(url, title) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'event-share-button';
  button.setAttribute('aria-label', `Compartilhar evento ${title}`);
  button.title = 'Compartilhar evento';
  button.dataset.shareUrl = new URL(url, window.location.origin).toString();
  button.dataset.shareTitle = title;
  button.dataset.shareText = `Confira este evento no Matchie: ${title}`;
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><path d="m8.7 10.7 6.6-4.4M8.7 13.3l6.6 4.4"></path></svg>';
  return button;
}

function renderEvent(event) {
  const article = document.createElement('article');
  article.className = 'event-card reveal visible';
  const title = event.title || 'Evento no Matchie';
  const eventUrl = event.publicShareCode
    ? `/events/${encodeURIComponent(event.publicShareCode)}/${encodeURIComponent(eventSlug(title))}`
    : null;
  if (eventUrl) {
    // Makes the card itself a keyboard-accessible shortcut to the public event page.
    article.classList.add('event-card-clickable');
    article.tabIndex = 0;
    article.setAttribute('role', 'link');
    article.setAttribute('aria-label', `Ver evento ${title}`);
    const navigateToEvent = () => window.location.assign(eventUrl);
    article.addEventListener('click', eventClick => {
      // Keep the share button and the explicit CTA in control of their own actions.
      if (eventClick.target.closest('a, button')) return;
      navigateToEvent();
    });
    article.addEventListener('keydown', eventKey => {
      if (eventKey.target !== article || (eventKey.key !== 'Enter' && eventKey.key !== ' ')) return;
      eventKey.preventDefault();
      navigateToEvent();
    });
  }

  const cover = document.createElement('div');
  cover.className = 'event-cover';
  if (event.coverUrl) {
    const image = document.createElement('img');
    image.className = 'event-cover-image';
    image.src = event.coverUrl;
    image.alt = `Capa do evento ${event.title || 'no Matchie'}`;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.width = 1280;
    image.height = 720;
    cover.append(image);
  }
  addTextElement(cover, 'span', 'event-date', formatEventDate(event.startsAt));
  if (eventUrl) cover.append(createEventShareButton(eventUrl, title));
  article.append(cover);

  const body = document.createElement('div');
  body.className = 'event-body';
  addTextElement(body, 'h3', '', title);
  const location = [event.venueName, event.city].filter(Boolean).join(' · ') || 'Local a confirmar';
  addTextElement(body, 'p', 'event-location', location);
  const meta = document.createElement('div');
  meta.className = 'event-meta';
  addTextElement(meta, 'b', '', 'Descubra quem também vai');
  const price = formatMoney(event.lowestPriceMinor, event.currency);
  addTextElement(meta, 'span', '', price ? `a partir de ${price}` : 'Confira no app');
  body.append(meta);

  const tags = document.createElement('div');
  tags.className = 'event-tags';
  (Array.isArray(event.tags) ? event.tags : []).slice(0, 3).forEach(tag => addTextElement(tags, 'span', '', tag));
  body.append(tags);
  const link = document.createElement('a');
  link.className = 'event-cta';
  link.href = eventUrl || '/#app';
  addTextElement(link, 'span', '', 'Ver evento');
  body.append(link);
  article.append(body);
  return article;
}

function renderEmptyEvents(grid) {
  grid.replaceChildren();
  const empty = document.createElement('div');
  empty.className = 'events-empty-state';
  addTextElement(empty, 'h3', '', 'Seu próximo evento está chegando.');
  addTextElement(empty, 'p', '', 'Ainda não há eventos publicados por aqui. Volte em breve para descobrir novidades.');
  grid.append(empty);
}

function renderEventsUnavailable(grid) {
  grid.replaceChildren();
  const unavailable = document.createElement('div');
  unavailable.className = 'events-empty-state events-unavailable-state';
  unavailable.setAttribute('role', 'status');
  addTextElement(unavailable, 'h3', '', 'Não foi possível carregar os eventos agora.');
  addTextElement(unavailable, 'p', '', 'Tente novamente em instantes.');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'btn btn-ghost btn-small events-retry';
  retry.textContent = 'Tentar novamente';
  retry.addEventListener('click', () => loadEvents(retry));
  unavailable.append(retry);
  grid.append(unavailable);
}

async function loadEvents(retryButton = null) {
  const grid = $('[data-events-grid]');
  if (!grid) return;
  if (retryButton) {
    retryButton.disabled = true;
    retryButton.textContent = 'Tentando…';
  }
  try {
    const endpoint = config.EVENTS_API_URL;
    const response = await fetch(`${endpoint}${endpoint.includes('?') ? '&' : '?'}limit=6`, {
      headers: { Accept: 'application/json' }
    });
    const payload = await response.json();
    if (!response.ok || payload?.source === 'unavailable') throw new Error('events_unavailable');
    const events = Array.isArray(payload) ? payload : (payload.events || payload.data || []);
    grid.classList.toggle('has-multiple-events', events.length > 1);
    if (!events.length) {
      renderEmptyEvents(grid);
      return;
    }
    grid.replaceChildren(...events.map(renderEvent));
  } catch {
    renderEventsUnavailable(grid);
  }
}

async function getContactToken() {
  if (contactToken && Date.now() < contactToken.refreshAt) return contactToken.token;
  contactToken = null;

  if (!contactTokenPromise) {
    contactTokenPromise = (async () => {
      const response = await fetch(config.CONTACT_TOKEN_URL, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('token');
      const payload = await response.json();
      if (typeof payload.token !== 'string' || !Number.isFinite(payload.readyInMs) || !Number.isFinite(payload.refreshInMs)) {
        throw new Error('token');
      }
      const waitMs = Math.max(0, payload.readyInMs);
      if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
      contactToken = { token: payload.token, refreshAt: Date.now() + payload.refreshInMs };
      return contactToken.token;
    })();
  }

  try {
    return await contactTokenPromise;
  } finally {
    contactTokenPromise = null;
  }
}

void getContactToken().catch(() => {});

async function openContact() {
  try {
    const token = await getContactToken();
    const response = await fetch(config.CONTACT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, company: $('[data-honeypot]')?.value || '' })
    });
    if (!response.ok) throw new Error('contact');
    const payload = await response.json();
    if (!payload.url) throw new Error('url');
    const destination = new URL(payload.url);
    if (destination.protocol !== 'https:' || destination.hostname !== 'wa.me') throw new Error('url');
    const whatsappWindow = window.open('', '_blank');
    if (!whatsappWindow) throw new Error('popup');
    whatsappWindow.opener = null;
    whatsappWindow.location.href = destination.href;
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: 'matchie_whatsapp_contact' });
  } catch {
    showToast('Não foi possível abrir o contato agora. Tente novamente em instantes.');
  }
}

$$('[data-contact-trigger]').forEach(element => element.addEventListener('click', event => {
  event.preventDefault();
  openContact();
}));
$$('[data-producer-link]').forEach(element => element.addEventListener('click', event => {
  if (config.PRODUCER_SIGNUP_URL) return;
  event.preventDefault();
  openContact();
}));

configureStoreLinks();
configureProducerLinks();
initializeTracking();
loadEvents();
