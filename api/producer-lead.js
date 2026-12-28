import { isProducerCountry, normalizeProducerPhone, parseProducerLocation } from '../producer-lead-locale.js';
import crypto from 'node:crypto';
import {
  CONTACT_TOKEN_MAX_AGE_MS,
  CONTACT_TOKEN_MIN_AGE_MS
} from '../contact-token-policy.js';
import { sameRequestOrigin } from '../request-origin.js';

const SECRET = process.env.CONTACT_SECRET || 'dev-only-change-me-before-production';
const WINDOW_MS = 60 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 6;
const attempts = globalThis.__roleProducerLeadAttempts || new Map();
globalThis.__roleProducerLeadAttempts = attempts;
// Idempotência básica em memória: evita reenvio duplicado na mesma instância.
// Persistência definitiva do lead fica fora desta etapa (banco do app / HubSpot).
const processedKeys = globalThis.__roleProducerLeadKeys || new Map();
globalThis.__roleProducerLeadKeys = processedKeys;

const ENUMS = {
  tipo_casa: ['bar', 'balada', 'casa_de_show', 'produtora', 'outro'],
  capacidade: ['ate_200', '201_500', '501_1000', 'mais_1000'],
  eventos_mes: ['1_3', '4_8', '9_15', 'mais_15'],
  ticketeira_atual: ['outra_ticketeira', 'pix_transferencia', 'portaria', 'nao_vende_online'],
  dor_principal: ['receber_depois', 'vender_ultima_hora', 'gestao_portaria', 'outro'],
};
const CAMPAIGN_CITIES = [
  'sao paulo', 'rio de janeiro', 'belo horizonte', 'curitiba', 'porto alegre',
  'florianopolis', 'salvador', 'recife', 'fortaleza', 'goiania', 'campinas',
  'brasilia', 'balneario camboriu', 'gramado', 'foz do iguacu', 'santos',
  'ribeirao preto', 'uberlandia',
];

function clean(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function normalizeCity(value) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export function validateProducerLead(body = {}) {
  const a = body.answers && typeof body.answers === 'object' ? body.answers : {};
  const lead = {
    nome: clean(a.nome, 80),
    casa_nome: clean(a.casa_nome, 120),
    cidade_uf: clean(a.cidade_uf, 120),
    tipo_casa: clean(a.tipo_casa, 40),
    capacidade: clean(a.capacidade, 40),
    eventos_mes: clean(a.eventos_mes, 40),
    ticketeira_atual: clean(a.ticketeira_atual, 40),
    ticketeira_nome: clean(a.ticketeira_nome, 120),
    dor_principal: clean(a.dor_principal, 40),
    whatsapp: clean(a.whatsapp, 40),
    country: clean(a.country, 10).toUpperCase() || 'BR',
    phone_country: clean(a.phone_country, 10).toUpperCase(),
    region: clean(a.region, 100),
    email: clean(a.email, 160).toLowerCase(),
    consentimento: clean(a.consentimento, 10),
  };
  const errors = {};
  if (lead.nome.split(/\s+/).filter(Boolean).length < 2) errors.nome = 'Informe nome e sobrenome.';
  if (lead.casa_nome.length < 2) errors.casa_nome = 'Nome da casa obrigatório.';
  const countryKnown = isProducerCountry(lead.country);
  if (!countryKnown) errors.cidade_uf = 'Selecione um país válido.';
  const location = countryKnown ? parseProducerLocation(lead.cidade_uf, lead.region, lead.country) : null;
  if (countryKnown && !location) errors.cidade_uf = lead.country === 'BR' ? 'Informe cidade e UF, por exemplo Curitiba/PR.' : 'Informe a cidade da sua casa.';
  if (location) { lead.cidade = location.city; lead.uf = location.region; }
  for (const [field, allowed] of Object.entries(ENUMS)) {
    if (lead[field] && !allowed.includes(lead[field])) errors[field] = 'Opção inválida.';
  }
  const phone = normalizeProducerPhone(lead.whatsapp, lead.phone_country || lead.country);
  if (!phone) errors.whatsapp = 'Informe um número válido para o país selecionado.';
  else lead.whatsapp_e164 = phone;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(lead.email)) errors.email = 'E-mail inválido.';
  if (lead.consentimento !== 'sim') errors.consentimento = 'Sem consentimento, não enviamos o lead.';
  return { lead, errors, ok: Object.keys(errors).length === 0 };
}

export function scoreLead(lead) {
  if (!lead.capacidade || !lead.eventos_mes || !lead.ticketeira_atual) {
    return { score: null, priority: null };
  }
  let score = 0;
  if (['501_1000', 'mais_1000'].includes(lead.capacidade)) score += 2;
  else if (lead.capacidade === '201_500') score += 1;
  if (['9_15', 'mais_15'].includes(lead.eventos_mes)) score += 2;
  else if (lead.eventos_mes === '4_8') score += 1;
  if (lead.ticketeira_atual === 'outra_ticketeira') score += 2;
  else if (['pix_transferencia', 'portaria'].includes(lead.ticketeira_atual)) score += 1;
  if ((!lead.country || lead.country === 'BR') && lead.cidade && CAMPAIGN_CITIES.includes(normalizeCity(lead.cidade))) score += 1;
  const priority = score >= 6 ? 'quente' : score >= 3 ? 'morno' : 'nutrir';
  return { score, priority };
}

function timingSafeEqual(a, b) {
  try {
    const aa = Buffer.from(a); const bb = Buffer.from(b);
    return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
  } catch { return false; }
}
function verifyToken(token) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [timestampRaw, nonce, signature] = parts;
  if (!/^\d{13}$/.test(timestampRaw) || !nonce) return false;
  const expected = crypto.createHmac('sha256', SECRET)
    .update(`${timestampRaw}.${nonce}`).digest('base64url');
  if (!timingSafeEqual(signature, expected)) return false;
  const age = Date.now() - Number(timestampRaw);
  return age >= CONTACT_TOKEN_MIN_AGE_MS && age <= CONTACT_TOKEN_MAX_AGE_MS;
}
function getIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string') return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}
function rateLimit(ip) {
  const now = Date.now();
  const current = attempts.get(ip);
  if (!current || now - current.startedAt > WINDOW_MS) {
    attempts.set(ip, { startedAt: now, count: 1 }); return true;
  }
  current.count += 1;
  attempts.set(ip, current);
  return current.count <= MAX_REQUESTS_PER_WINDOW;
}

// --- HubSpot Forms API -----------------------------------------------------
// Envio pelo formulário criado no HubSpot (Forms API de submissão), sem
// webhook genérico e sem token: portal ID + form ID identificam o form.
// Plano gratuito do HubSpot: limite de 10 propriedades personalizadas no
// total da conta, e já existem propriedades matchie_* de empresa. Por isso
// este form usa só propriedades padrão de contato (firstname, lastname,
// email, phone, company, city, state) e no máximo 2 personalizadas novas:
// matchie_lead_prioridade (dropdown quente/morno/nutrir) e
// matchie_lead_detalhes (texto multilinha com o restante da qualificação).
// Todos os campos enviados precisam existir no formulário do HubSpot com
// exatamente estes nomes internos, senão a submissão é recusada.
export function hubspotConfig(env = process.env) {
  const portalId = clean(env.HUBSPOT_PORTAL_ID, 30);
  const formId = clean(env.HUBSPOT_PRODUCER_FORM_ID, 80);
  const host = clean(env.HUBSPOT_FORMS_API_HOST, 80) || 'api.hsforms.com';
  if (!/^\d+$/.test(portalId) || !/^[A-Za-z0-9-]+$/.test(formId)) return null;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.hsforms\.com$/i.test(host)) return null;
  return { portalId, formId, host };
}

export function buildHubSpotSubmission(lead, body = {}, scored = scoreLead(lead)) {
  const attribution = {};
  if (body.attribution && typeof body.attribution === 'object') {
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid']) {
      const value = clean(body.attribution[key], 300);
      if (value) attribution[key] = value;
    }
  }
  const [firstname, ...rest] = lead.nome.split(/\s+/);
  // Qualificação e atribuição consolidadas em texto legível, para não
  // consumir propriedades personalizadas do plano gratuito. UTMs também
  // seguem pelo hutk/contexto quando há consentimento de tracking, mas os
  // valores textuais ficam registrados aqui para não se perderem.
  const detalhes = [
    `País (ISO): ${lead.country || 'BR'}`,
    ...(lead.tipo_casa ? [`Tipo de casa: ${lead.tipo_casa}`] : []),
    ...(lead.capacidade ? [`Capacidade: ${lead.capacidade}`] : []),
    ...(lead.eventos_mes ? [`Eventos por mês: ${lead.eventos_mes}`] : []),
    ...(lead.ticketeira_atual ? [`Ticketeira atual: ${lead.ticketeira_atual}${lead.ticketeira_nome ? ` (${lead.ticketeira_nome})` : ''}`] : []),
    ...(lead.dor_principal ? [`Dor principal: ${lead.dor_principal}`] : []),
    scored.score == null ? 'Qualificação: pendente de conversa' : `Pontuação: ${scored.score}`,
    'Origem: produtores_form',
    ...['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid']
      .filter((key) => attribution[key])
      .map((key) => `${key}: ${attribution[key]}`),
    ...(clean(body.consent_version, 50)
      ? [`Versão do consentimento: ${clean(body.consent_version, 50)}`] : []),
    ...(clean(body.idempotency_key, 100)
      ? [`Chave de idempotência: ${clean(body.idempotency_key, 100)}`] : []),
  ].join('\n');
  const values = {
    firstname,
    lastname: rest.join(' '),
    email: lead.email,
    phone: lead.whatsapp_e164,
    company: lead.casa_nome,
    city: lead.cidade,
    state: lead.uf || (lead.country && lead.country !== 'BR' ? 'Não informado' : undefined),
    matchie_lead_prioridade: scored.priority,
    matchie_lead_detalhes: detalhes,
  };
  const fields = Object.entries(values)
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
    .map(([name, value]) => ({ name, value: String(value) }));

  const pageUrl = clean(body.page_url, 500);
  let pageUri = 'https://matchie.club/produtores';
  try {
    const parsed = new URL(pageUrl);
    const validDomain = ['matchie.club', 'www.matchie.club', 'matchie.events', 'www.matchie.events'].includes(parsed.hostname);
    if (parsed.protocol === 'https:' && validDomain && !parsed.username && !parsed.password && !parsed.port &&
        /^\/produtores(?:\/qualificacao)?\/?$/.test(parsed.pathname)) {
      parsed.hash = '';
      pageUri = parsed.href;
    }
  } catch { /* Default to the current canonical producers page. */ }
  const context = {
    pageUri,
    pageName: 'Para Produtores — Matchie',
  };
  // hutk só com consentimento de tracking e formato válido do cookie hubspotutk.
  const hutk = clean(body.hutk, 100);
  if (body.tracking_consent === true && /^[A-Za-z0-9-]{16,100}$/.test(hutk)) {
    context.hutk = hutk;
  }
  return {
    fields,
    context,
    legalConsentOptions: {
      consent: {
        consentToProcess: true,
        text: clean(body.consent_text, 500),
      },
    },
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (!rateLimit(getIp(req))) {
    return res.status(429).json({ error: 'Muitas tentativas. Tente novamente em alguns minutos.' });
  }
  if (!sameRequestOrigin(req, { allowMissingOrigin: true })) {
    return res.status(403).json({ error: 'Origem não autorizada.' });
  }
  const body = req.body || {};
  if (body.company) return res.status(400).json({ error: 'Solicitação inválida.' });
  if (!verifyToken(body.token)) {
    return res.status(403).json({ error: 'Sessão inválida ou expirada. Recarregue a página e tente de novo.' });
  }
  const idempotencyKey = clean(body.idempotency_key, 100);
  if (idempotencyKey && processedKeys.has(idempotencyKey)) {
    return res.status(200).json({ ok: true, duplicate: true });
  }
  const { lead, errors, ok } = validateProducerLead(body);
  if (!ok) return res.status(422).json({ error: 'Confira os dados e tente de novo.', fields: errors });

  // A regular preview is never allowed to submit a real producer lead.
  // Keep the separate, explicitly configured QA-only branch behavior below.
  if (process.env.VERCEL_ENV === 'preview' && process.env.PRODUCER_LEAD_PREVIEW_QA_ONLY !== '1') {
    return res.status(503).json({ error: 'Envio desativado nesta prévia.' });
  }

  // Preview-only QA route: ordinary leads cannot use the live form from this preview.
  if (process.env.VERCEL_ENV === 'preview' && process.env.PRODUCER_LEAD_PREVIEW_QA_ONLY === '1') {
    const expectedHouse = 'QA Matchie Voucher 1812';
    const house = lead.casa_nome.toLowerCase().replace(/[^a-z0-9]/g, '');
    const fields = {};
    if (house !== 'qamatchievoucher1812') fields.casa_nome = `Para este teste, digite ${expectedHouse} como nome da casa.`;
    if (!/\+qa1812@/i.test(lead.email)) fields.email = 'Para este teste, confirme que +qa1812 está imediatamente antes do @ no e-mail.';
    if (Object.keys(fields).length) return res.status(422).json({ error: 'Confira os dados de teste e tente de novo.', fields });
    lead.casa_nome = expectedHouse;
    lead.cidade = lead.cidade.trim();
  }

  const hubspot = hubspotConfig();
  if (!hubspot) {
    return res.status(503).json({ error: 'Canal de cadastro ainda não configurado. Fale com o time no WhatsApp.' });
  }
  const submission = buildHubSpotSubmission(lead, body);
  try {
    const response = await fetch(
      `https://${hubspot.host}/submissions/v3/integration/submit/${hubspot.portalId}/${hubspot.formId}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(submission),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok) {
      const info = await response.json().catch(() => ({}));
      const acceptedKinds = new Set(['REQUIRED_FIELD', 'FIELD_NOT_IN_FORM_DEFINITION', 'INVALID_EMAIL', 'INVALID_PHONE_NUMBER', 'INVALID_NUMBER', 'BLOCKED_EMAIL', 'MISSING_REQUIRED_FIELD', 'INVALID_OPTION', 'MISSING_LEGAL_CONSENT', 'FORM_HAS_RECAPTCHA_ENABLED']);
      const kinds = Array.isArray(info?.errors) ? [...new Set(info.errors.map((item) => item?.errorType).filter((kind) => acceptedKinds.has(kind)))].slice(0, 5) : [];
      throw new Error(`hubspot_forms_${response.status}${kinds.length ? ':' + kinds.join(',') : ''}`);
    }
  } catch (error) {
    console.error('[api/producer-lead] HubSpot Forms API failed:', error instanceof Error ? error.message : 'unknown');
    return res.status(502).json({ error: 'Não foi possível encaminhar agora. Tente de novo ou fale no WhatsApp.' });
  }
  if (idempotencyKey) {
    processedKeys.set(idempotencyKey, Date.now());
    if (processedKeys.size > 1000) processedKeys.delete(processedKeys.keys().next().value);
  }
  return res.status(200).json({ ok: true });
}
