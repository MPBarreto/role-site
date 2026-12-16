export function normalizeIdentityDocument(value, type) {
  return type === 'cpf'
    ? String(value || '').replace(/\D/g, '')
    : String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidIdentityDocument(value, type) {
  const normalized = normalizeIdentityDocument(value, type);
  if (type === 'passport') return /^[A-Z0-9]{5,30}$/.test(normalized);
  if (type !== 'cpf' || !/^\d{11}$/.test(normalized) || /^(\d)\1{10}$/.test(normalized)) return false;
  const digits = normalized.split('').map(Number);
  const firstTotal = digits.slice(0, 9).reduce((sum, digit, index) => sum + digit * (10 - index), 0);
  const firstDigit = firstTotal % 11 < 2 ? 0 : 11 - firstTotal % 11;
  const secondTotal = digits.slice(0, 9).concat(firstDigit).reduce((sum, digit, index) => sum + digit * (11 - index), 0);
  const secondDigit = secondTotal % 11 < 2 ? 0 : 11 - secondTotal % 11;
  return digits[9] === firstDigit && digits[10] === secondDigit;
}

export function isStrongPassword(password) {
  return typeof password === 'string' && password.length >= 10 && /\p{L}/u.test(password) && /\d/.test(password);
}

export function isMfaRequiredForSession(assurance, factors) {
  if (assurance?.currentLevel === 'aal2' || !Array.isArray(factors)) return false;
  return factors.some((factor) => factor?.status === 'verified' && ['totp', 'phone'].includes(factor.factor_type));
}

export function meetsMinimumAge18(value, today = new Date()) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const birth = new Date(Date.UTC(year, month - 1, day));
  if (birth.getUTCFullYear() !== year || birth.getUTCMonth() !== month - 1 || birth.getUTCDate() !== day) return false;
  let age = today.getUTCFullYear() - year;
  if (today.getUTCMonth() < month - 1 || (today.getUTCMonth() === month - 1 && today.getUTCDate() < day)) age -= 1;
  return age >= 18;
}

export function isUuid(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
