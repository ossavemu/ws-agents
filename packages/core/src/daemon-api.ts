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
} as const
