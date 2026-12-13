import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProducerLead, scoreLead } from './producer-lead.js';

const valid = {
  answers: {
    nome: 'Marina', casa_nome: 'Bar Exemplo', cidade_uf: 'Curitiba/PR',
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
