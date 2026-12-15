import type {
  CatalogRequest,
  CatalogResponse,
  CoachRequest,
  CoachResponse,
  PairingCodeResponse,
  SendResponse,
  SessionState,
  SimulateRequest,
  SimulateResponse,
} from '@ws-agents/core/daemon-api'
import { daemonRoutes } from '@ws-agents/core/daemon-api'
import { env } from './server.ts'

export class DaemonError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'DaemonError'
    this.status = status
  }
}

/** Call the WhatsApp daemon. Only server code calls this: the secret never reaches the browser. */
export async function daemon(path: string, init: RequestInit = {}): Promise<Response> {
  const base = env('DAEMON_URL', 'http://127.0.0.1:4010').replace(/\/$/, '')
  try {
    return await fetch(`${base}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${env('DAEMON_SECRET')}`,
        'content-type': 'application/json',
        ...init.headers,
      },
    })
  } catch {
    throw new DaemonError('El servicio de WhatsApp no está disponible. ¿Está corriendo el daemon?', 503)
  }
}

async function json<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) {
    throw new DaemonError(body.error ?? `HTTP ${response.status}`, response.status)
  }
  return body
}

export async function startSession(businessId: string): Promise<SessionState> {
  return json(await daemon(daemonRoutes.start(businessId), { method: 'POST' }))
}

export async function sessionState(businessId: string): Promise<SessionState> {
  return json(await daemon(daemonRoutes.session(businessId)))
}

export async function pairingCode(businessId: string, phone: string): Promise<PairingCodeResponse> {
  return json(await daemon(daemonRoutes.pairingCode(businessId), { method: 'POST', body: JSON.stringify({ phone }) }))
}

export async function logoutSession(businessId: string): Promise<void> {
  await json(await daemon(daemonRoutes.logout(businessId), { method: 'POST' }))
}

/** Best effort: a booking must not fail because WhatsApp is offline. */
export async function trySend(businessId: string, to: string, text: string): Promise<boolean> {
  try {
    await json<SendResponse>(
      await daemon(daemonRoutes.send(businessId), { method: 'POST', body: JSON.stringify({ to, text }) }),
    )
    return true
  } catch {
    return false
  }
}

/** Read an owner's price list file into products; keyed by the signed-in user. */
export async function readCatalog(ownerKey: string, request: CatalogRequest): Promise<CatalogResponse> {
  return json(await daemon(daemonRoutes.catalog(ownerKey), { method: 'POST', body: JSON.stringify(request) }))
}

export async function simulate(businessId: string, request: SimulateRequest): Promise<SimulateResponse> {
  return json(await daemon(daemonRoutes.simulate(businessId), { method: 'POST', body: JSON.stringify(request) }))
}

export async function coach(businessId: string, request: CoachRequest): Promise<CoachResponse> {
  return json(await daemon(daemonRoutes.coach(businessId), { method: 'POST', body: JSON.stringify(request) }))
}
