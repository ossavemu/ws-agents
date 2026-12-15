import type { CoachChange, CoachTurn } from './coach.ts'
import type { WaStatus } from './schema.ts'

/** Contract between the web app and the daemon. Every call carries `Authorization: Bearer <DAEMON_SECRET>`. */

export type SessionState = {
  businessId: string
  status: WaStatus
  /** QR payload to render while `status` is `qr`. */
  qr: string | null
  /** Linked phone number (digits) once `status` is `open`. */
  phone: string
  lastError: string
  updatedAt: number
}

export type PairingCodeRequest = { phone: string }
export type PairingCodeResponse = { code: string }

export type SendRequest = { to: string; text: string }
export type SendResponse = { id: string }

/** Talk to a business's assistant without WhatsApp; nothing is stored or booked. */
export type SimulateRequest = {
  history: { author: 'customer' | 'assistant'; body: string }[]
  text: string
  customerName?: string
}
export type SimulateResponse = {
  reply: string
  model: string
  /** What would have happened for real, in words for the owner. */
  notes: string[]
}

/** The owner talks to the coach that improves their assistant; it only proposes changes. */
export type CoachRequest = { history: CoachTurn[]; text: string }
export type CoachResponse = { reply: string; changes: CoachChange[]; invented: number; model: string }

/** An owner's price list file, base64, read into products for the owner to review. */
export type CatalogRequest = { fileName: string; mimetype: string; data: string }
export type CatalogItemDto = {
  name: string
  price: string | null
  detail: string
  check: 'ok' | 'no_price' | 'check'
}
export type CatalogResponse = { items: CatalogItemDto[]; method: 'table' | 'ai'; truncated: boolean }

export type HealthResponse = {
  ok: true
  sessions: number
  open: number
  rssMiB: number
  uptimeSeconds: number
}

export const daemonRoutes = {
  health: '/v1/health',
  session: (businessId: string) => `/v1/sessions/${encodeURIComponent(businessId)}`,
  start: (businessId: string) => `/v1/sessions/${encodeURIComponent(businessId)}/start`,
  events: (businessId: string) => `/v1/sessions/${encodeURIComponent(businessId)}/events`,
  pairingCode: (businessId: string) => `/v1/sessions/${encodeURIComponent(businessId)}/pairing-code`,
  logout: (businessId: string) => `/v1/sessions/${encodeURIComponent(businessId)}/logout`,
  send: (businessId: string) => `/v1/sessions/${encodeURIComponent(businessId)}/send`,
  simulate: (businessId: string) => `/v1/sessions/${encodeURIComponent(businessId)}/simulate`,
  coach: (businessId: string) => `/v1/sessions/${encodeURIComponent(businessId)}/coach`,
  /** Keyed by owner, not business: it runs before the business exists, during sign-up. */
  catalog: (ownerKey: string) => `/v1/catalog/${encodeURIComponent(ownerKey)}/extract`,
} as const
