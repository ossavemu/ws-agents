/** Digits only, as WhatsApp addresses expect: country code included, no "+". */
export function digitsOnly(value: string): string {
  return value.replace(/\D/g, '')
}

/** Mexico is the main market: a bare 10-digit number is a Mexican one. */
export const DEFAULT_COUNTRY_CODE = '52'

/**
 * Digits with country code for a number an owner or customer typed. "55 1234 5678" (ten
 * digits, no country code) becomes "525512345678"; anything else is kept as typed.
 */
export function normalizePhone(value: string): string {
  const digits = digitsOnly(value)
  return digits.length === 10 ? `${DEFAULT_COUNTRY_CODE}${digits}` : digits
}

/** A phone JID (`573000000000@s.whatsapp.net`) for a number with country code. */
export function phoneToJid(phone: string): string {
  return `${digitsOnly(phone)}@s.whatsapp.net`
}

/** The phone digits in a phone JID, or '' for LIDs, groups and other addresses. */
export function jidToPhone(jid: string): string {
  const [user, server] = jid.split('@')
  if (server !== 's.whatsapp.net' || !user) {
    return ''
  }
  return user.split(':')[0] ?? ''
}

/** A plausible international number: 8 to 15 digits (E.164 without "+"). */
export function isValidPhone(phone: string): boolean {
  const digits = digitsOnly(phone)
  return digits.length >= 8 && digits.length <= 15
}

export function formatPhone(phone: string): string {
  const digits = digitsOnly(phone)
  return digits ? `+${digits}` : ''
}
