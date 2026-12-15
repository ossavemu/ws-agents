import type { Business, Franchise } from './schema.ts'

/** Free days a direct (B2C) customer gets after signing up. */
export const TRIAL_DAYS = 7
/** Monthly price of one WhatsApp number for a direct customer, Mexican pesos. */
export const PRICE_MXN = 990

const DAY = 86_400_000

export type AccessState = 'trial' | 'active' | 'expired' | 'suspended'

export type Access = {
  state: AccessState
  /** Whether the assistant may answer customers right now. */
  canReply: boolean
  /** Whole days left in the trial, at least 1 while it runs; null outside a trial. */
  trialDaysLeft: number | null
  /** Who pays: the shop itself, or the franchise that sold it. */
  source: 'direct' | 'franchise'
}

export function trialEnd(now: number): number {
  return now + TRIAL_DAYS * DAY
}

/**
 * May this business answer customers? Order matters: a suspended business is off even
 * inside a franchise, and a franchise shop ignores its own trial.
 */
export function accessOf(
  business: Pick<Business, 'status' | 'trialEndsAt' | 'franchiseId'>,
  franchise: Pick<Franchise, 'status'> | null | undefined,
  now: number,
): Access {
  const source = business.franchiseId ? 'franchise' : 'direct'
  const off = (state: AccessState): Access => ({ state, canReply: false, trialDaysLeft: null, source })
  if (business.status === 'suspended') {
    return off('suspended')
  }
  if (business.franchiseId) {
    return franchise?.status === 'active'
      ? { state: 'active', canReply: true, trialDaysLeft: null, source }
      : off('suspended')
  }
  if (business.status === 'active') {
    return { state: 'active', canReply: true, trialDaysLeft: null, source }
  }
  const end = business.trialEndsAt ?? 0
  if (end <= now) {
    return off('expired')
  }
  return { state: 'trial', canReply: true, trialDaysLeft: Math.max(1, Math.ceil((end - now) / DAY)), source }
}

export type Offer = {
  id: 'trial' | 'monthly' | 'franchise'
  name: string
  /** Pesos a month; 0 is free, null is agreed per customer. */
  priceMxn: number | null
  tagline: string
  features: string[]
  cta: string
  featured?: boolean
}

/** What the landing page sells. Prices and limits come from the constants above. */
export const OFFERS: readonly Offer[] = [
  {
    id: 'trial',
    name: 'Prueba',
    priceMxn: 0,
    tagline: `${TRIAL_DAYS} días para ver a tu asistente con clientes reales.`,
    features: ['Todo incluido', 'Agenda y enlace de reservas', 'Audios, fotos y PDFs', 'Sin tarjeta'],
    cta: 'Probar gratis',
  },
  {
    id: 'monthly',
    name: 'Clientfy',
    priceMxn: PRICE_MXN,
    tagline: 'Un número de WhatsApp, sin límite de mensajes.',
    features: ['Respuestas sin límite', 'Citas sin límite', 'Audios, fotos y PDFs', 'Avisos a tu WhatsApp personal'],
    cta: 'Empezar',
    featured: true,
  },
  {
    id: 'franchise',
    name: 'Franquicias',
    priceMxn: null,
    tagline: 'Para agencias y franquicias que atienden a muchos negocios.',
    features: ['Varios números de WhatsApp', 'Panel con todos tus negocios', 'Invita a cada dueño a su panel'],
    cta: 'Hablemos',
  },
]
