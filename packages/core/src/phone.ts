/** Digits only, as WhatsApp addresses expect: country code included, no "+". */
export function digitsOnly(value: string): string {
  return value.replace(/\D/g, '')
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
