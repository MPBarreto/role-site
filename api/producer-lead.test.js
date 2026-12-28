import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProducerLead, scoreLead, hubspotConfig, buildHubSpotSubmission } from './producer-lead.js';

const valid = {
  answers: {
    nome: 'Marina Lima', casa_nome: 'Bar Exemplo', cidade_uf: 'Curitiba/PR',
    tipo_casa: 'bar', capacidade: '501_1000', eventos_mes: '9_15',
    ticketeira_atual: 'outra_ticketeira', ticketeira_nome: 'X',
    dor_principal: 'vender_ultima_hora', whatsapp: '(41) 99999-9999',
    email: 'Marina@Casa.com.br', consentimento: 'sim',
  },
};

test('lead válido normaliza whatsapp, email, cidade e UF', () => {
  const { ok, lead } = validateProducerLead(valid);
  assert.equal(ok, true);
  assert.equal(lead.whatsapp_e164, '+5541999999999');
  assert.equal(lead.email, 'marina@casa.com.br');
  assert.equal(lead.cidade, 'Curitiba');
  assert.equal(lead.uf, 'PR');
});

test('sem consentimento não valida', () => {
  const body = structuredClone(valid);
  body.answers.consentimento = 'nao';
  const { ok, errors } = validateProducerLead(body);
  assert.equal(ok, false);
  assert.ok(errors.consentimento);
});

test('whatsapp e email inválidos são recusados', () => {
  const body = structuredClone(valid);
  body.answers.whatsapp = '123';
  body.answers.email = 'sem-arroba';
  const { ok, errors } = validateProducerLead(body);
  assert.equal(ok, false);
  assert.ok(errors.whatsapp);
  assert.ok(errors.email);
});

test('enum fora da lista é recusado', () => {
  const body = structuredClone(valid);
  body.answers.tipo_casa = 'shopping';
  assert.equal(validateProducerLead(body).ok, false);
});

test('pontuação segue a especificação', () => {
  const { lead } = validateProducerLead(valid);
  // capacidade 501+ (2) + eventos 9+ (2) + outra ticketeira (2) + Curitiba (1)
  assert.deepEqual(scoreLead(lead), { score: 7, priority: 'quente' });
});


test('config HubSpot exige portal e form ID válidos', () => {
  assert.equal(hubspotConfig({}), null);
  assert.equal(hubspotConfig({ HUBSPOT_PORTAL_ID: '12345' }), null);
  assert.equal(hubspotConfig({ HUBSPOT_PORTAL_ID: 'abc', HUBSPOT_PRODUCER_FORM_ID: 'form-1' }), null);
  assert.equal(hubspotConfig({ HUBSPOT_PORTAL_ID: '12345', HUBSPOT_PRODUCER_FORM_ID: 'form-1', HUBSPOT_FORMS_API_HOST: 'evil.example.com' }), null);
  assert.deepEqual(
    hubspotConfig({ HUBSPOT_PORTAL_ID: '12345', HUBSPOT_PRODUCER_FORM_ID: 'form-1' }),
    { portalId: '12345', formId: 'form-1', host: 'api.hsforms.com' },
  );
  assert.equal(
    hubspotConfig({ HUBSPOT_PORTAL_ID: '12345', HUBSPOT_PRODUCER_FORM_ID: 'form-1', HUBSPOT_FORMS_API_HOST: 'api-eu1.hsforms.com' }).host,
    'api-eu1.hsforms.com',
  );
});

test('payload Forms API usa só padrão + 2 personalizadas, contexto e consentimento', () => {
  const { lead } = validateProducerLead(valid);
  const body = {
    consent_text: 'Posso usar esses dados...?', consent_version: 'produtores-v1',
    idempotency_key: 'key-1', page_url: 'https://matchie.events/produtores?utm_source=meta#form',
    attribution: { utm_source: 'meta', utm_campaign: 'produtores', fbclid: 'abc123' },
  };
  const submission = buildHubSpotSubmission(lead, body);
  const fields = Object.fromEntries(submission.fields.map((f) => [f.name, f.value]));
  assert.equal(fields.firstname, 'Marina');
  assert.equal(fields.lastname, 'Lima');
  assert.equal(fields.email, 'marina@casa.com.br');
  assert.equal(fields.phone, '+5541999999999');
  assert.equal(fields.company, 'Bar Exemplo');
  assert.equal(fields.city, 'Curitiba');
  assert.equal(fields.state, 'PR');
  // Limite do plano gratuito: nenhuma personalizada além das 2 novas.
  const custom = Object.keys(fields).filter((name) => name.startsWith('matchie_'));
  assert.deepEqual(custom.sort(), ['matchie_lead_detalhes', 'matchie_lead_prioridade']);
  assert.equal(fields.matchie_lead_prioridade, 'quente');
  const detalhes = fields.matchie_lead_detalhes;
  assert.match(detalhes, /Tipo de casa: bar/);
  assert.match(detalhes, /Capacidade: 501_1000/);
  assert.match(detalhes, /Eventos por mês: 9_15/);
  assert.match(detalhes, /Ticketeira atual: outra_ticketeira \(X\)/);
  assert.match(detalhes, /Dor principal: vender_ultima_hora/);
  assert.match(detalhes, /Pontuação: 7/);
  assert.match(detalhes, /Origem: produtores_form/);
  assert.match(detalhes, /utm_source: meta/);
  assert.match(detalhes, /utm_campaign: produtores/);
  assert.match(detalhes, /fbclid: abc123/);
  assert.doesNotMatch(detalhes, /utm_medium/);
  assert.match(detalhes, /Versão do consentimento: produtores-v1/);
  assert.match(detalhes, /Chave de idempotência: key-1/);
  assert.equal(submission.context.pageUri, 'https://matchie.events/produtores?utm_source=meta');
  assert.equal(submission.context.hutk, undefined);
  assert.equal(submission.legalConsentOptions.consent.consentToProcess, true);
  assert.equal(submission.legalConsentOptions.consent.communications, undefined);
});

test('hutk só entra com consentimento de tracking e formato válido', () => {
  const { lead } = validateProducerLead(valid);
  const hutk = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
  assert.equal(buildHubSpotSubmission(lead, { hutk }).context.hutk, undefined);
  assert.equal(buildHubSpotSubmission(lead, { hutk, tracking_consent: true }).context.hutk, hutk);
  assert.equal(buildHubSpotSubmission(lead, { hutk: 'x";drop', tracking_consent: true }).context.hutk, undefined);
});

test('pede sobrenome antes de enviar para o HubSpot', () => {
  const body = structuredClone(valid);
  body.answers.nome = 'Marina';
  const { ok, errors } = validateProducerLead(body);
  assert.equal(ok, false);
  assert.equal(errors.nome, 'Informe nome e sobrenome.');
});

test('Portugal aceita Lisboa e repassa a região quando informada', () => {
  const body = structuredClone(valid);
  Object.assign(body.answers, { country: 'PT', cidade_uf: 'Lisboa', region: 'Lisboa', whatsapp: '912 345 678' });
  const { ok, lead } = validateProducerLead(body);
  assert.equal(ok, true);
  const fields = Object.fromEntries(buildHubSpotSubmission(lead).fields.map(({ name, value }) => [name, value]));
  assert.equal(fields.phone, '+351912345678');
  assert.equal(fields.city, 'Lisboa');
  assert.equal(fields.state, 'Lisboa');
  assert.match(fields.matchie_lead_detalhes, /País \(ISO\): PT/);
});
test('também aceita países diferentes de BR/PT e rejeita conflito de indicativo', () => {
  const body = structuredClone(valid);
  Object.assign(body.answers, { country: 'AR', cidade_uf: 'Buenos Aires', region: 'Buenos Aires', whatsapp: '+54 9 11 2345 6789' });
  assert.equal(validateProducerLead(body).ok, true);
  body.answers.whatsapp = '+351 912 345 678';
  assert.ok(validateProducerLead(body).errors.whatsapp);
});

test('quiz curto conserva contato, consentimento e origem sem inventar prioridade', () => {
  const { nome, casa_nome, cidade_uf, whatsapp, email, consentimento } = valid.answers;
  const body = {
    answers: { nome, casa_nome, cidade_uf, whatsapp, email, consentimento },
    consent_text: 'Autorização para contato',
    attribution: { utm_source: 'instagram' },
  };
  const { lead, ok, errors } = validateProducerLead(body);
  assert.deepEqual(errors, {});
  assert.equal(ok, true);
  const payload = buildHubSpotSubmission(lead, body);
  const fields = Object.fromEntries(payload.fields.map(({ name, value }) => [name, value]));
  assert.equal(fields.firstname, 'Marina');
  assert.equal(fields.lastname, 'Lima');
  assert.equal(fields.email, 'marina@casa.com.br');
  assert.equal(fields.phone, '+5541999999999');
  assert.equal(fields.state, 'PR');
  assert.equal(fields.matchie_lead_prioridade, undefined);
  assert.match(fields.matchie_lead_detalhes, /Qualificação: pendente de conversa/);
  assert.match(fields.matchie_lead_detalhes, /utm_source: instagram/);
  assert.equal(payload.legalConsentOptions.consent.text, body.consent_text);
  delete body.answers.consentimento;
  assert.ok(validateProducerLead(body).errors.consentimento);
});

test('código do telefone pode ser diferente do país da casa', () => {
  const body = structuredClone(valid);
  Object.assign(body.answers, { country: 'BR', phone_country: 'PT', whatsapp: '912 345 678' });
  const { lead, ok } = validateProducerLead(body);
  assert.equal(ok, true);
  assert.equal(lead.cidade, 'Curitiba');
  assert.equal(lead.uf, 'PR');
  assert.equal(lead.whatsapp_e164, '+351912345678');
  body.answers.phone_country = 'XX';
  assert.ok(validateProducerLead(body).errors.whatsapp);
});

test('região é opcional fora do Brasil; HubSpot recebe indicação explícita de ausência', () => {
  const body = structuredClone(valid);
  Object.assign(body.answers, { country: 'SG', cidade_uf: 'Singapura', whatsapp: '9123 4567' });
  const { lead, ok } = validateProducerLead(body);
  assert.equal(ok, true);
  assert.equal(lead.cidade, 'Singapura');
  assert.equal(lead.uf, '');
  const fields = Object.fromEntries(buildHubSpotSubmission(lead).fields.map(({ name, value }) => [name, value]));
  assert.equal(fields.state, 'Não informado');
  assert.equal(fields.phone, '+6591234567');
  body.answers.cidade_uf = '';
  assert.ok(validateProducerLead(body).errors.cidade_uf);
});

test('Brasil continua exigindo cidade e UF', () => {
  const body = structuredClone(valid);
  body.answers.cidade_uf = 'Curitiba';
  assert.ok(validateProducerLead(body).errors.cidade_uf);
});

test('new canonical producer URL and existing legacy URL are allowed, malicious lookalikes are rejected', () => {
  const {lead} = validateProducerLead(valid);
  const uri = url => buildHubSpotSubmission(lead, {page_url:url}).context.pageUri;
  assert.equal(uri('https://matchie.club/produtores/qualificacao?utm_source=qa#form'), 'https://matchie.club/produtores/qualificacao?utm_source=qa');
  assert.equal(uri('https://matchie.events/produtores?utm_source=old#form'), 'https://matchie.events/produtores?utm_source=old');
  assert.equal(uri('https://matchie.club.evil.test/produtores'), 'https://matchie.club/produtores');
  assert.equal(uri('https://matchie.club/produtores-mock'), 'https://matchie.club/produtores');
  assert.equal(uri('https://fake@matchie.club/produtores'), 'https://matchie.club/produtores');
});
