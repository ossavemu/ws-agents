import { digitsOnly, isValidPhone } from '@ws-agents/core/phone'
import { env } from './server.ts'

/**
 * A wa.me link to Clientfy's sales WhatsApp with the message already written, or
 * `null` when SALES_WHATSAPP is not set (callers then hide the button).
 */
export function salesLink(message: string): string | null {
  const phone = digitsOnly(env('SALES_WHATSAPP'))
  if (!phone || !isValidPhone(phone)) {
    return null
  }
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`
}
