import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOptionalPhone } from './phone-utils.js';

test('normalizes valid Brazilian and international phone numbers to E.164', () => {
  assert.equal(normalizeOptionalPhone('  '), '');
  assert.equal(normalizeOptionalPhone('(41) 99999-1234'), '+5541999991234');
  assert.equal(normalizeOptionalPhone('+14155552671'), '+14155552671');
});

test('rejects phone numbers that fail the app phone validation', () => {
  assert.equal(normalizeOptionalPhone('123'), null);
  assert.equal(normalizeOptionalPhone('+1 123 456 7890'), null);
});
