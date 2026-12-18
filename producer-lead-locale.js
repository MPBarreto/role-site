import { getCountries, getCountryCallingCode, parsePhoneNumberFromString } from 'libphonenumber-js/min';

export const producerCountries = getCountries();
const supported = new Set(producerCountries);
export const isProducerCountry = (country) => supported.has(country);
export { getCountryCallingCode };

export function parseProducerLocation(value, region, country) {
  const city = String(value ?? '').trim();
  if (country === 'BR') {
    const match = city.match(/^(.+?)\s*[/,-]\s*([A-Za-z]{2})$/);
    return match && match[1].trim().length >= 2 ? { city: match[1].trim(), region: match[2].toUpperCase() } : null;
  }
  const area = String(region ?? '').trim();
  return city.length >= 2 ? { city, region: area } : null;
}

export function normalizeProducerPhone(value, country) {
  if (!isProducerCountry(country)) return null;
  try {
    const phone = parsePhoneNumberFromString(String(value ?? ''), { defaultCountry: country, extract: false });
    if (!phone?.isValid() || phone.ext || phone.countryCallingCode !== getCountryCallingCode(country)) return null;
    if (phone.country && phone.country !== country) return null;
    return phone.number;
  } catch {
    return null;
  }
}
