import { parsePhoneNumberFromString } from 'libphonenumber-js/min';

export function normalizeOptionalPhone(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  const parsed = trimmed.startsWith('+')
    ? parsePhoneNumberFromString(trimmed)
    : parsePhoneNumberFromString(trimmed, 'BR');
  return parsed?.isValid() ? parsed.number : null;
}
