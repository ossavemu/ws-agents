import type { APIContext } from 'astro'
import type { Business } from '@ws-agents/core/schema'
import { DaemonError } from './daemon.ts'
import { findBusiness, userId } from './server.ts'

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** Run a handler for the signed-in owner's business, mapping daemon failures to JSON errors. */
export async function withBusiness(
  ctx: APIContext,
  handler: (business: Business) => Promise<Response>,
): Promise<Response> {
  const business = await findBusiness(userId(ctx))
  if (!business) {
    return json({ error: 'Primero crea tu negocio.' }, 404)
  }
  try {
    return await handler(business)
  } catch (error) {
    if (error instanceof DaemonError) {
      return json({ error: error.message }, error.status >= 500 ? 503 : error.status)
    }
    throw error
  }
}
