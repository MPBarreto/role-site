import { producerCountries, getCountryCallingCode, normalizeProducerPhone, parseProducerLocation } from './producer-lead-locale.js';
const CONSENT_TEXT = 'Autorizo o Matchie a usar meus dados para entrar em contato sobre este teste, pelo WhatsApp ou e-mail.';
const CONSENT_VERSION = 'produtores-v2';

const STEPS = [
  { field: 'casa_nome', question: 'Qual é o nome da sua casa ou produtora?', type: 'text', autocomplete: 'organization', placeholder: 'Nome da casa' },
  { field: 'nome', question: 'Qual é o seu nome completo?', type: 'text', autocomplete: 'off', placeholder: 'Nome e sobrenome' },
  { field: 'cidade_uf', question: 'Em qual cidade fica a sua casa?', type: 'text' },
  { field: 'whatsapp', question: 'Qual é o seu WhatsApp?', type: 'tel', autocomplete: 'tel-national' },
  { field: 'email', question: 'E o seu e-mail de trabalho?', type: 'email', autocomplete: 'email', placeholder: 'voce@suacasa.com.br' },
];

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function track(event, extra = {}) {
  try {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event, ...extra });
    if (typeof window.fbq !== 'function') return;
    if (event === 'producer_form_open') {
      window.fbq('track', 'ViewContent', { content_name: 'produtores_form' });
    } else if (event === 'producer_lead_submit') {
      window.fbq('track', 'Lead', { content_name: 'produtores_form' });
    }
  } catch {
    // Measurement failures must not interrupt the form or its submission.
  }
}

function hubspotTrackingContext() {
  // hutk só é lido/enviado se a pessoa aceitou navegação e anúncios (modo all),
  // que é o consentimento que libera o tracking do HubSpot nesta página.
  try {
    const consent = JSON.parse(localStorage.getItem('role-site-tracking-consent-v1') || 'null');
    if (consent?.mode !== 'all') return {};
  } catch { return {}; }
  const match = document.cookie.split('; ').find((entry) => entry.startsWith('hubspotutk='));
  const hutk = match ? decodeURIComponent(match.slice('hubspotutk='.length)) : '';
  return /^[A-Za-z0-9-]{16,100}$/.test(hutk) ? { hutk, tracking_consent: true } : {};
}

function captureAttribution() {
  const params = new URLSearchParams(window.location.search);
  const keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid'];
  const stored = {};
  try { Object.assign(stored, JSON.parse(sessionStorage.getItem('matchie-producer-attribution') || '{}')); } catch {}
  for (const key of keys) {
    const value = params.get(key);
    if (value) stored[key] = value.slice(0, 300);
  }
  try { sessionStorage.setItem('matchie-producer-attribution', JSON.stringify(stored)); } catch {}
  return stored;
}

function validate(step, value, answers) {
  const v = String(value ?? '').trim();
  if (step.optional && !v) return '';
  switch (step.field) {
    case 'nome': return v.length <= 80 && v.split(/\s+/).filter(Boolean).length >= 2 ? '' : 'Informe nome e sobrenome.';
    case 'casa_nome': return v.length >= 2 && v.length <= 120 ? '' : 'Qual é o nome da casa ou produtora?';
    case 'cidade_uf': return parseProducerLocation(v, answers.region, answers.country) ? '' : answers.country === 'BR' ? 'Use cidade e UF, por exemplo Curitiba/PR.' : 'Informe a cidade da sua casa.';
    case 'whatsapp': return normalizeProducerPhone(v, answers.phone_country || answers.country) ? '' : 'Confira o número e o código do país selecionado.';
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ? '' : 'Confira o e-mail, por exemplo voce@suacasa.com.br.';
    default: return v ? '' : 'Escolha uma opção para continuar.';
  }
}

function countryNameList() {
  const names = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['pt-BR'], { type: 'region' }) : null;
  return producerCountries.map((country) => ({ country, name: names?.of(country) || country }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

function countryFields(step, answers) {
  const isPhone = step.field === 'whatsapp';
  if (!isPhone && step.field !== 'cidade_uf') return '';
  const selected = isPhone ? (answers.phone_country || answers.country) : answers.country;
  const options = countryNameList().map(({ country, name }) =>
    '<option value="' + country + '"' + (country === selected ? ' selected' : '') + '>'
    + escapeHtml(name) + (isPhone ? ' (+' + getCountryCallingCode(country) + ')' : '') + '</option>').join('');
  if (isPhone) {
    const flag = String.fromCodePoint(...[...selected].map((letter) => 0x1F1E6 + letter.charCodeAt(0) - 65));
    return `<div class="producer-phone-code">
      <span aria-hidden="true">${flag}</span><span aria-hidden="true">+${getCountryCallingCode(selected)}</span>
      <i class="ph ph-caret-down" aria-hidden="true"></i>
      <select id="producer-form-country" name="phone_country" aria-label="Código internacional do WhatsApp">${options}</select>
    </div>`;
  }
  return '<label class="producer-form-label" for="producer-form-country">País</label>'
    + '<select class="producer-form-input" id="producer-form-country" name="country" autocomplete="country">' + options + '</select>';
}

function regionField(step, answers) {
  if (step.field !== 'cidade_uf' || answers.country === 'BR') return '';
  return '<label class="producer-form-label" for="producer-form-region">Região, estado ou distrito (opcional)</label>'
    + '<input class="producer-form-input" id="producer-form-region" name="region" autocomplete="address-level1" maxlength="100" value="' + escapeHtml(answers.region || '') + '" />';
}

function initProducerForm(el, attribution) {
  const answers = { country: 'BR', region: '' };
  const tokenUrl = el.dataset.tokenUrl || '/api/contact-token';
  const leadUrl = el.dataset.leadUrl || '/api/producer-lead';
  const idempotencyKey = (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
  let index = 0;
  let tokenPromise = null;

  const visibleSteps = () => STEPS;

  function fetchToken() {
    if (!tokenPromise) {
      tokenPromise = Promise.resolve().then(() => fetch(tokenUrl, { headers: { Accept: 'application/json' } }))
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('token'))))
        .then(async (payload) => {
          const wait = Math.max(0, Number(payload.readyInMs) || 0);
          if (wait) await new Promise((res) => setTimeout(res, wait));
          return payload.token;
        })
        .catch(() => { tokenPromise = null; return null; });
    }
    return tokenPromise;
  }

  function shell(inner, progress) {
    el.innerHTML = `
      <div class="producer-form-head">
        <span>Conversa rápida</span>
        ${progress ? `<span>${progress.current} de ${progress.total}</span>` : ''}
      </div>
      ${progress ? `<div class="producer-form-progress" role="progressbar" aria-label="Progresso do formulário" aria-valuemin="1" aria-valuemax="${progress.total}" aria-valuenow="${progress.current}"><span style="width:${(progress.current / progress.total) * 100}%"></span></div>` : ''}
      ${inner}
      <input class="bot-trap" type="text" name="company" tabindex="-1" autocomplete="off" aria-hidden="true" data-producer-honeypot />`;
  }

  function renderStep(error = '', focus = true) {
    const steps = visibleSteps();
    const step = steps[index];
    if (!step) return renderDone();
    const value = answers[step.field] ?? '';
    const inputId = `producer-form-${step.field}`;
    const isPhone = step.field === 'whatsapp';
    const placeholder = step.field === 'cidade_uf' ? (answers.country === 'BR' ? 'Ex.: Curitiba/PR' : 'Sua cidade')
      : isPhone ? ((answers.phone_country || answers.country) === 'BR' ? '(41) 99999-9999' : 'Número local de WhatsApp') : step.placeholder || '';
    const finalStep = step.field === 'email';
    const body = `<form data-form-text novalidate>
          ${isPhone ? '' : countryFields(step, answers)}
          <label class="producer-form-label" for="${inputId}">${step.question}</label>
          ${isPhone ? `<div class="producer-phone-field">${countryFields(step, answers)}` : ''}
          <input id="${inputId}" name="${step.field}" class="producer-form-input" type="${step.type}" value="${escapeHtml(value)}"
            ${step.autocomplete ? `autocomplete="${step.autocomplete}"` : ''} placeholder="${placeholder}"
            ${step.type === 'tel' ? 'inputmode="tel"' : ''} ${step.type === 'email' ? 'inputmode="email"' : ''} />
          ${isPhone ? '</div>' : regionField(step, answers)}
          ${step.hint ? `<p class="producer-form-hint">${step.hint}</p>` : ''}
          ${finalStep ? `<label class="producer-form-consent"><input type="checkbox" name="consentimento" ${answers.consentimento === 'sim' ? 'checked' : ''} /> <span>${CONSENT_TEXT}</span></label>
          <p class="producer-form-hint"><a href="/privacy" target="_blank" rel="noopener">Política de Privacidade</a></p>` : ''}
          <div class="producer-form-actions">
            <button class="btn btn-primary" type="submit">${finalStep ? 'Enviar solicitação' : 'Continuar'}</button>
          </div>
        </form>`;
    shell(`
      ${body}
      ${error ? `<p class="producer-form-error" role="alert">${error}</p>` : ''}
      <div class="producer-form-nav">
        ${index > 0 ? '<button type="button" class="producer-form-back" data-form-back>← Voltar</button>' : '<span></span>'}
      </div>`, { current: index + 1, total: steps.length });

    el.querySelector('[data-form-back]')?.addEventListener('click', () => { index -= 1; renderStep(); });
    const form = el.querySelector('[data-form-text]');
    if (form) {
      const input = form.querySelector(`#${inputId}`);
      const region = form.querySelector('#producer-form-region');
      const country = form.querySelector('#producer-form-country');
      country?.addEventListener('change', () => {
        if (!producerCountries.includes(country.value)) return;
        answers[step.field] = input.value;
        if (region) answers.region = region.value;
        if (isPhone) answers.phone_country = country.value;
        else answers.country = country.value;
        renderStep('', false);
        el.querySelector('#producer-form-country')?.focus({ preventScroll: true });
      });
      if (focus) input.focus({ preventScroll: true });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (el.querySelector('[data-form-text]') !== form) return;
        if (region) answers.region = region.value;
        if (finalStep) {
          answers.email = input.value;
          const consent = form.elements.namedItem('consentimento');
          answers.consentimento = consent?.checked ? 'sim' : 'nao';
          if (answers.consentimento !== 'sim') {
            renderStep('Marque a autorização para enviar sua solicitação.', false);
            el.querySelector('[name="consentimento"]')?.focus({ preventScroll: true });
            return;
          }
        }
        advance(step, input.value);
      });
    }
  }

  async function advance(step, rawValue) {
    const value = String(rawValue ?? '').trim();
    const error = validate(step, value, answers);
    if (error) return renderStep(error);
    answers[step.field] = value;
    track('producer_form_step', { step: index + 1, field: step.field });
    index += 1;
    if (index >= visibleSteps().length) return submit();
    renderStep();
  }

  function bindWhatsapp() {
    el.querySelector('[data-form-whatsapp]')?.addEventListener('click', () => {
      document.querySelector('[data-contact-trigger]')?.click();
    });
  }

  async function submit() {
    shell('<p class="producer-form-question">Encaminhando seus dados para o time…</p>');
    try {
      const token = await fetchToken();
      if (!token) throw new Error('Não consegui iniciar o envio. Tente novamente em instantes.');
      const response = await fetch(leadUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          company: el.querySelector('[data-producer-honeypot]')?.value || '',
          idempotency_key: idempotencyKey,
          answers,
          consent_text: CONSENT_TEXT,
          consent_version: CONSENT_VERSION,
          attribution,
          ...hubspotTrackingContext(),
          page_url: window.location.href,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const steps = visibleSteps();
        const field = response.status === 422 && payload.fields
          ? steps.findIndex(({ field }) => typeof payload.fields[field] === 'string')
          : -1;
        if (field >= 0) {
          index = field;
          return renderStep(payload.fields[steps[field].field]);
        }
        throw new Error(payload.error || 'Não foi possível enviar agora. Tente novamente em instantes.');
      }
      if (!payload.duplicate) track('producer_lead_submit');
      renderDone();
    } catch (err) {
      shell(`
        <p class="producer-form-question">Não consegui encaminhar agora.</p>
        <p class="producer-form-error" role="alert">${escapeHtml(err.message)}</p>
        <div class="producer-form-actions">
          <button class="btn btn-primary" type="button" data-form-retry>Tentar de novo</button>
          <button class="btn btn-ghost" type="button" data-form-edit>Revisar respostas</button>
          <button class="btn btn-ghost" type="button" data-form-whatsapp>Falar no WhatsApp</button>
        </div>`);
      el.querySelector('[data-form-retry]').addEventListener('click', submit);
      el.querySelector('[data-form-edit]').addEventListener('click', () => {
        index = 0;
        renderStep();
      });
      bindWhatsapp();
    }
  }

  function renderDone() {
    const firstName = String(answers.nome || '').split(' ')[0];
    shell(`
      <p class="producer-form-question">Pronto${firstName ? `, ${escapeHtml(firstName)}` : ''}. Já encaminhei os dados da sua casa para o time.</p>
      <p class="producer-form-hint">A gente te chama no WhatsApp para mostrar como o Matchie funcionaria para vocês, sem compromisso. Se quiser adiantar, é só tocar aqui.</p>
      <div class="producer-form-actions">
        <button class="btn btn-primary" type="button" data-form-whatsapp>Falar agora no WhatsApp</button>
      </div>`);
    bindWhatsapp();
  }

  renderStep('', false);
  track('producer_form_open');
  track('producer_form_start');
  fetchToken();
}

const attribution = captureAttribution();
const root = document.querySelector('[data-producer-form]');
if (root) initProducerForm(root, attribution);
