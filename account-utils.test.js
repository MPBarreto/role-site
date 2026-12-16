import test from 'node:test';
import assert from 'node:assert/strict';
import { isMfaRequiredForSession, isStrongPassword, isValidIdentityDocument, isUuid, meetsMinimumAge18, normalizeIdentityDocument } from './account-utils.js';

test('validates the same CPF, passport, and password rules as member signup', () => {
  assert.equal(isValidIdentityDocument('529.982.247-25', 'cpf'), true);
  assert.equal(isValidIdentityDocument('529.982.247-26', 'cpf'), false);
  assert.equal(isValidIdentityDocument('111.111.111-11', 'cpf'), false);
  assert.equal(isValidIdentityDocument('ab-12 345', 'passport'), true);
  assert.equal(normalizeIdentityDocument('ab-12 345', 'passport'), 'AB12345');
  assert.equal(isStrongPassword('Matchie2026'), true);
  assert.equal(isStrongPassword('password'), false);
  assert.equal(isStrongPassword('abcdefghij'), false);
});

test('uses UTC age checks', () => {
  const today = new Date('2026-12-14T12:00:00Z');
  assert.equal(meetsMinimumAge18('2008-12-13', today), true);
  assert.equal(meetsMinimumAge18('2008-12-14', today), true);
  assert.equal(meetsMinimumAge18('2008-12-15', today), false);
  assert.equal(meetsMinimumAge18('2008-02-30', today), false);
});

test('requires AAL2 only for a session with an already verified MFA factor', () => {
  assert.equal(isMfaRequiredForSession({ currentLevel: 'aal1', nextLevel: 'aal1' }, []), false);
  assert.equal(isMfaRequiredForSession({ currentLevel: 'aal1', nextLevel: 'aal2' }, [{ status: 'unverified', factor_type: 'totp' }]), false);
  assert.equal(isMfaRequiredForSession({ currentLevel: 'aal1', nextLevel: 'aal2' }, [{ status: 'verified', factor_type: 'totp' }]), true);
  assert.equal(isMfaRequiredForSession({ currentLevel: 'aal1' }, [{ status: 'verified', factor_type: 'phone' }]), true);
  assert.equal(isMfaRequiredForSession({ currentLevel: 'aal2', nextLevel: 'aal2' }, [{ status: 'verified', factor_type: 'totp' }]), false);
});
