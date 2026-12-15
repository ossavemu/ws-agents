import type { Business } from './schema.ts'

export type PlanId = Business['plan']

export type Plan = {
  id: PlanId
  name: string
  /** Monthly price in Mexican pesos; 0 is free, null is quoted per customer. */
  priceMxn: number | null
  /** Replies the assistant may send to customers per period; null is unlimited. */
  replies: number | null
  /** `total`: the allowance never renews (the trial). `month`: it renews each calendar month. */
  period: 'total' | 'month'
  tagline: string
  features: string[]
  cta: string
  featured?: boolean
}

/** Plans from clientfy.com.mx: a free trial, Profesional at $990 MXN with 1,000 interactions, Empresarial. */
export const PLANS: readonly Plan[] = [
  {
    id: 'prueba',
    name: 'Prueba',
    priceMxn: 0,
    replies: 100,
    period: 'total',
    tagline: 'Para ver a tu asistente trabajar con clientes reales.',
    features: ['100 respuestas gratis', 'Agenda y enlace de reservas', 'Audios, fotos y PDFs', 'Sin tarjeta'],
    cta: 'Probar gratis',
  },
  {
    id: 'profesional',
    name: 'Profesional',
    priceMxn: 990,
    replies: 1_000,
    period: 'month',
    tagline: 'Para el negocio que ya vive de WhatsApp.',
    features: ['1,000 respuestas al mes', 'Citas sin límite', 'Audios, fotos y PDFs', 'Avisos a tu WhatsApp personal'],
    cta: 'Empezar',
    featured: true,
  },
  {
    id: 'empresarial',
    name: 'Empresarial',
    priceMxn: null,
    replies: null,
    period: 'month',
    tagline: 'Para varias sucursales o mucho volumen.',
    features: ['Respuestas a tu medida', 'Varios números de WhatsApp', 'Te ayudamos a configurarlo'],
    cta: 'Hablemos',
  },
]

export function planFor(id: string): Plan {
  return PLANS.find((plan) => plan.id === id) ?? PLANS[0]!
}

/** Start of the period whose replies count against the plan, in UTC epoch ms. */
export function periodStart(plan: Plan, business: Pick<Business, 'createdAt'>, now: number): number {
  if (plan.period === 'total') {
    return business.createdAt
  }
  const date = new Date(now)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
}

export type Quota = { plan: Plan; used: number; limit: number | null; left: number | null; exhausted: boolean }

export function quotaOf(plan: Plan, used: number): Quota {
  const limit = plan.replies
  const left = limit === null ? null : Math.max(0, limit - used)
  return { plan, used, limit, left, exhausted: left === 0 }
}
