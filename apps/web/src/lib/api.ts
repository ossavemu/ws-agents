import type { APIContext } from 'astro'
import type { Business } from '@ws-agents/core/schema'
import { DaemonError } from './daemon.ts'
import { actingBusiness } from './roles.ts'

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** Run a handler for the business the viewer works on, mapping daemon failures to JSON errors. */
export async function withBusiness(
  ctx: APIContext,
  handler: (business: Business) => Promise<Response>,
): Promise<Response> {
  const business = await actingBusiness(ctx)
  if (!business) {
    return json({ error: 'Primero crea tu negocio.' }, 404)
  }
  try {
    return await handler(business)
  } catch (error) {
    if (error instanceof DaemonError && error.message === 'account_suspended') {
      return json({ error: 'Esta cuenta está pausada, así que no puede conectar WhatsApp.' }, 403)
    }
    if (error instanceof DaemonError) {
      return json({ error: error.message }, error.status >= 500 ? 503 : error.status)
    }
    throw error
  }
}
