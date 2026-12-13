import config from './config.js';

const root = document.querySelector('[data-producer-form]');
if (root) initProducerForm(root);

const CONSENT_TEXT = 'Posso usar esses dados para o time do Matchie te chamar no WhatsApp e no e-mail sobre a plataforma?';
const CONSENT_VERSION = 'produtores-v1';

const STEPS = [
  { field: 'nome', question: 'Como você se chama?', type: 'text', autocomplete: 'name', placeholder: 'Seu nome' },
  { field: 'casa_nome', question: 'Qual é o nome da sua casa ou produtora?', type: 'text', autocomplete: 'organization', placeholder: 'Nome da casa' },
  { field: 'cidade_uf', question: 'Em qual cidade e estado ela fica?', type: 'text', placeholder: 'Ex.: Curitiba/PR', hint: 'Cidade e UF, separados por barra.' },
  { field: 'tipo_casa', question: 'Que tipo de casa é?', type: 'choice', options: [['bar', 'Bar'], ['balada', 'Balada'], ['casa_de_show', 'Casa de show'], ['produtora', 'Produtora de eventos'], ['outro', 'Outro']] },
  { field: 'capacidade', question: 'Qual é a capacidade aproximada?', type: 'choice', options: [['ate_200', 'Até 200'], ['201_500', '201 a 500'], ['501_1000', '501 a 1.000'], ['mais_1000', 'Mais de 1.000']] },
  { field: 'eventos_mes', question: 'Quantos eventos vocês fazem por mês?', type: 'choice', options: [['1_3', '1 a 3'], ['4_8', '4 a 8'], ['9_15', '9 a 15'], ['mais_15', 'Mais de 15']] },
  { field: 'ticketeira_atual', question: 'Hoje vocês vendem ingresso por onde?', type: 'choice', options: [['outra_ticketeira', 'Outra ticketeira'], ['pix_transferencia', 'Pix/transferência'], ['portaria', 'Portaria'], ['nao_vende_online', 'Ainda não vendemos online']] },
  { field: 'ticketeira_nome', question: 'Qual ticketeira vocês usam hoje? (opcional)', type: 'text', optional: true, placeholder: 'Nome da ticketeira', when: (a) => a.ticketeira_atual === 'outra_ticketeira' },
  { field: 'dor_principal', question: 'O que mais pesa hoje?', type: 'choice', options: [['receber_depois', 'Receber depois do evento'], ['vender_ultima_hora', 'Vender só na última hora'], ['gestao_portaria', 'Gestão da portaria'], ['outro', 'Outro']] },
  { field: 'whatsapp', question: 'Qual é o seu WhatsApp com DDD? É por ele que o time te chama.', type: 'tel', autocomplete: 'tel-national', placeholder: '(41) 99999-9999' },
  { field: 'email', question: 'E o seu e-mail de trabalho?', type: 'email', autocomplete: 'email', placeholder: 'voce@suacasa.com.br' },
  { field: 'consentimento', question: CONSENT_TEXT, type: 'choice', options: [['sim', 'Sim, pode'], ['nao', 'Não']] },
];

function track(event, extra = {}) {
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ event, ...extra });

  // Meta Pixel (só /produtores, carregado por tracking.js): eventos sem
  // nenhum dado pessoal. Lead é o evento de otimização da campanha e só
  // dispara depois do sucesso do servidor, junto do producer_lead_submit.
  if (typeof window.fbq !== 'function') return;
  if (event === 'producer_form_open') {
    window.fbq('track', 'ViewContent', { content_name: 'produtores_form' });
  } else if (event === 'producer_lead_submit') {
    window.fbq('track', 'Lead', { content_name: 'produtores_form' });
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

function validate(step, value) {
  const v = String(value ?? '').trim();
  if (step.optional && !v) return '';
  switch (step.field) {
    case 'nome': return v.length >= 2 && v.length <= 80 ? '' : 'Conta pra gente o seu nome.';
    case 'casa_nome': return v.length >= 2 && v.length <= 120 ? '' : 'Qual é o nome da casa ou produtora?';
    case 'cidade_uf': return /^.+\s*[/,-]\s*[A-Za-z]{2}$/.test(v) ? '' : 'Use cidade e UF, por exemplo Curitiba/PR.';
    case 'whatsapp': {
      const digits = v.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
      return /^[1-9]\d9\d{8}$/.test(digits) ? '' : 'Confira o WhatsApp com DDD, por exemplo (41) 99999-9999.';
    }
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ? '' : 'Confira o e-mail, por exemplo voce@suacasa.com.br.';
    default: return v ? '' : 'Escolha uma opção para continuar.';
  }
}

function initProducerForm(el) {
  const attribution = captureAttribution();
  const answers = {};
  const idempotencyKey = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
  let index = -1; // -1 intro, >= steps.length done
  let tokenPromise = null;
  let opened = false;

  const visibleSteps = () => STEPS.filter((s) => !s.when || s.when(answers));

  function fetchToken() {
    if (!tokenPromise) {
      tokenPromise = fetch(config.CONTACT_TOKEN_URL, { headers: { Accept: 'application/json' } })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('token'))))
        .then(async (payload) => {
          const wait = Math.max(0, Number(payload.readyInMs) || 0);
          if (wait) await new Promise((res) => setTimeout(res, wait));
          return payload.token;
        })
        .catch(() => null);
    }
    return tokenPromise;
  }

  function shell(inner, progress) {
    el.innerHTML = `
      <div class="producer-form-head">
        <span>Conversa rápida</span>
        ${progress ? `<span>${progress.current} de ${progress.total}</span>` : ''}
      </div>
      ${progress ? `<div class="producer-form-progress" role="progressbar" aria-valuemin="1" aria-valuemax="${progress.total}" aria-valuenow="${progress.current}"><span style="width:${(progress.current / progress.total) * 100}%"></span></div>` : ''}
      ${inner}
      <input class="bot-trap" type="text" name="company" tabindex="-1" autocomplete="off" aria-hidden="true" data-producer-honeypot />`;
  }

  function renderIntro() {
    shell(`
      <p class="producer-form-question">Oi! Em menos de 1 minuto eu entendo se o Matchie faz sentido para a sua casa. Posso te fazer algumas perguntas rápidas?</p>
      <div class="producer-form-actions producer-form-intro-actions">
        <button class="btn btn-primary" type="button" data-form-start>Pode começar</button>
        <button class="btn btn-ghost" type="button" data-form-whatsapp>Prefiro falar no WhatsApp</button>
      </div>`);
    bindWhatsapp();
    el.querySelector('[data-form-start]').addEventListener('click', () => {
      track('producer_form_start');
      fetchToken();
      index = 0;
      renderStep();
    });
  }

  function renderStep(error = '') {
    const steps = visibleSteps();
    const step = steps[index];
    if (!step) return renderDone();
    const value = answers[step.field] ?? '';
    const body = step.type === 'choice'
      ? `<div class="producer-form-choices">${step.options.map(([val, label]) => `
          <button type="button" class="producer-form-choice${value === val ? ' selected' : ''}" data-choice="${val}" aria-pressed="${value === val}">${label}</button>`).join('')}
        </div>`
      : `<form data-form-text novalidate>
          <label class="producer-form-label" for="producer-form-input">${step.question}</label>
          <input id="producer-form-input" class="producer-form-input" type="${step.type}" value="${String(value).replace(/"/g, '&quot;')}"
            ${step.autocomplete ? `autocomplete="${step.autocomplete}"` : ''} placeholder="${step.placeholder || ''}"
            ${step.type === 'tel' ? 'inputmode="tel"' : ''} ${step.type === 'email' ? 'inputmode="email"' : ''} />
          ${step.hint ? `<p class="producer-form-hint">${step.hint}</p>` : ''}
          <div class="producer-form-actions">
            <button class="btn btn-primary" type="submit">${step.optional ? 'Continuar' : 'Continuar'}</button>
          </div>
        </form>`;
    shell(`
      ${step.type === 'choice' ? `<p class="producer-form-question" id="producer-form-q">${step.question}</p>` : ''}
      ${body}
      ${error ? `<p class="producer-form-error" role="alert">${error}</p>` : ''}
      <div class="producer-form-nav">
        ${index > 0 ? '<button type="button" class="producer-form-back" data-form-back>← Voltar</button>' : '<span></span>'}
      </div>`, { current: index + 1, total: steps.length });

    el.querySelector('[data-form-back]')?.addEventListener('click', () => { index -= 1; renderStep(); });
    el.querySelectorAll('[data-choice]').forEach((btn) => btn.addEventListener('click', () => advance(step, btn.dataset.choice)));
    const form = el.querySelector('[data-form-text]');
    if (form) {
      const input = form.querySelector('input');
      input.focus({ preventScroll: true });
      form.addEventListener('submit', (event) => { event.preventDefault(); advance(step, input.value); });
    }
  }

  async function advance(step, rawValue) {
    const value = String(rawValue ?? '').trim();
    const error = validate(step, value);
    if (error) return renderStep(error);
    answers[step.field] = value;
    track('producer_form_step', { step: index + 1, field: step.field });
    if (step.field === 'consentimento' && value !== 'sim') return renderDeclined();
    index += 1;
    if (index >= visibleSteps().length) return submit();
    renderStep();
  }

  function renderDeclined() {
    shell(`
      <p class="producer-form-question">Sem problema. A gente não envia seus dados sem a sua autorização.</p>
      <p class="producer-form-hint">Se preferir, você pode falar direto com o time no WhatsApp quando quiser.</p>
      <div class="producer-form-actions">
        <button class="btn btn-primary" type="button" data-form-whatsapp>Falar no WhatsApp</button>
      </div>`);
    bindWhatsapp();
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
      const response = await fetch(config.PRODUCER_LEAD_URL, {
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
      if (!response.ok) throw new Error(payload.error || 'Não foi possível enviar agora. Tente novamente em instantes.');
      track('producer_lead_submit');
      renderDone();
    } catch (err) {
      shell(`
        <p class="producer-form-question">Não consegui encaminhar agora.</p>
        <p class="producer-form-error" role="alert">${err.message}</p>
        <div class="producer-form-actions">
          <button class="btn btn-primary" type="button" data-form-retry>Tentar de novo</button>
          <button class="btn btn-ghost" type="button" data-form-whatsapp>Falar no WhatsApp</button>
        </div>`);
      el.querySelector('[data-form-retry]').addEventListener('click', submit);
      bindWhatsapp();
    }
  }

  function renderDone() {
    const firstName = String(answers.nome || '').split(' ')[0];
    shell(`
      <p class="producer-form-question">Pronto${firstName ? `, ${firstName}` : ''}. Já encaminhei os dados da sua casa para o time.</p>
      <p class="producer-form-hint">A gente te chama no WhatsApp para mostrar como o Matchie funcionaria para vocês, sem compromisso. Se quiser adiantar, é só tocar aqui.</p>
      <div class="producer-form-actions">
        <button class="btn btn-primary" type="button" data-form-whatsapp>Falar agora no WhatsApp</button>
      </div>`);
    bindWhatsapp();
  }

  document.querySelectorAll('[data-producer-form-open]').forEach((link) => {
    link.addEventListener('click', () => {
      if (!opened) { opened = true; track('producer_form_open'); }
      setTimeout(() => el.querySelector('[data-form-start], .producer-form-input, .producer-form-choice')?.focus({ preventScroll: true }), 600);
    });
  });
  new IntersectionObserver((entries) => {
    if (!opened && entries.some((e) => e.isIntersecting)) { opened = true; track('producer_form_open'); }
  }, { threshold: 0.35 }).observe(el);

  renderIntro();
}
