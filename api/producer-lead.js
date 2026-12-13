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
    whatsapp: clean(a.whatsapp, 30),
    email: clean(a.email, 160).toLowerCase(),
    consentimento: clean(a.consentimento, 10),
  };
  const errors = {};
  if (lead.nome.length < 2) errors.nome = 'Nome obrigatório.';
  if (lead.casa_nome.length < 2) errors.casa_nome = 'Nome da casa obrigatório.';
  const cityMatch = lead.cidade_uf.match(/^(.+?)\s*[/,-]\s*([A-Za-z]{2})$/);
  if (!cityMatch) errors.cidade_uf = 'Informe cidade e UF, por exemplo Curitiba/PR.';
  else { lead.cidade = cityMatch[1].trim(); lead.uf = cityMatch[2].toUpperCase(); }
  for (const [field, allowed] of Object.entries(ENUMS)) {
    if (!allowed.includes(lead[field])) errors[field] = 'Opção inválida.';
  }
  const digits = lead.whatsapp.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  if (!/^[1-9]\d9\d{8}$/.test(digits)) errors.whatsapp = 'WhatsApp inválido. Use DDD + número.';
  else lead.whatsapp_e164 = `+55${digits}`;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(lead.email)) errors.email = 'E-mail inválido.';
  if (lead.consentimento !== 'sim') errors.consentimento = 'Sem consentimento, não enviamos o lead.';
  return { lead, errors, ok: Object.keys(errors).length === 0 };
}

export function scoreLead(lead) {
  let score = 0;
  if (['501_1000', 'mais_1000'].includes(lead.capacidade)) score += 2;
  else if (lead.capacidade === '201_500') score += 1;
  if (['9_15', 'mais_15'].includes(lead.eventos_mes)) score += 2;
  else if (lead.eventos_mes === '4_8') score += 1;
  if (lead.ticketeira_atual === 'outra_ticketeira') score += 2;
  else if (['pix_transferencia', 'portaria'].includes(lead.ticketeira_atual)) score += 1;
  if (lead.cidade && CAMPAIGN_CITIES.includes(normalizeCity(lead.cidade))) score += 1;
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

  const webhookUrl = process.env.HUBSPOT_PRODUCER_WEBHOOK_URL || '';
  if (!webhookUrl) {
    return res.status(503).json({ error: 'Canal de cadastro ainda não configurado. Fale com o time no WhatsApp.' });
  }
  const { score, priority } = scoreLead(lead);
  const attribution = {};
  if (body.attribution && typeof body.attribution === 'object') {
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid']) {
      const value = clean(body.attribution[key], 300);
      if (value) attribution[key] = value;
    }
  }
  const payload = {
    source: 'produtores_form',
    submitted_at: new Date().toISOString(),
    idempotency_key: idempotencyKey || null,
    contact: { nome: lead.nome, email: lead.email, whatsapp: lead.whatsapp_e164 },
    company: {
      casa_nome: lead.casa_nome, cidade: lead.cidade, uf: lead.uf,
      tipo_casa: lead.tipo_casa, capacidade: lead.capacidade,
      eventos_mes: lead.eventos_mes, ticketeira_atual: lead.ticketeira_atual,
      ticketeira_nome: lead.ticketeira_nome || null,
    },
    deal: {
      title: `${lead.casa_nome} — ${lead.cidade}/${lead.uf}`,
      dor_principal: lead.dor_principal, score, priority,
    },
    consent: {
      granted: true,
      text: clean(body.consent_text, 500),
      version: clean(body.consent_version, 50),
    },
    attribution,
    page_url: clean(body.page_url, 500),
  };
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.HUBSPOT_WEBHOOK_SECRET) {
      headers['X-Matchie-Webhook-Secret'] = process.env.HUBSPOT_WEBHOOK_SECRET;
    }
    const response = await fetch(webhookUrl, {
      method: 'POST', headers, body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`webhook_${response.status}`);
  } catch (error) {
    console.error('[api/producer-lead] HubSpot webhook failed:', error instanceof Error ? error.message : 'unknown');
    return res.status(502).json({ error: 'Não foi possível encaminhar agora. Tente de novo ou fale no WhatsApp.' });
  }
  if (idempotencyKey) {
    processedKeys.set(idempotencyKey, Date.now());
    if (processedKeys.size > 1000) processedKeys.delete(processedKeys.keys().next().value);
  }
  return res.status(200).json({ ok: true });
}
