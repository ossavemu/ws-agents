import type { SimulateRequest } from '@ws-agents/core/daemon-api'
import type { APIRoute } from 'astro'
import { json, withBusiness } from '../../../lib/api.ts'
import { DaemonError, simulate } from '../../../lib/daemon.ts'

/** The owner chats with their own assistant from the app. The daemon validates the body. */
export const POST: APIRoute = (ctx) =>
  withBusiness(ctx, async (business) => {
    const body = (await ctx.request.json().catch(() => ({}))) as Partial<SimulateRequest>
    const request: SimulateRequest = {
      text: typeof body.text === 'string' ? body.text : '',
      history: Array.isArray(body.history) ? body.history : [],
      customerName: typeof body.customerName === 'string' ? body.customerName : '',
    }
    try {
      return json(await simulate(business.id, request))
    } catch (error) {
      if (error instanceof DaemonError && error.message === 'llm_unavailable') {
        return json({ error: 'Los modelos gratuitos están ocupados. Intenta de nuevo en un minuto.' }, 503)
      }
      throw error
    }
  })
