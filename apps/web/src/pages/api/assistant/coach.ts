import type { CoachRequest } from '@ws-agents/core/daemon-api'
import type { APIRoute } from 'astro'
import { json, withBusiness } from '../../../lib/api.ts'
import { DaemonError, coach } from '../../../lib/daemon.ts'

/** The owner talks to the coach that improves their assistant. The daemon validates the body. */
export const POST: APIRoute = (ctx) =>
  withBusiness(ctx, async (business) => {
    const body = (await ctx.request.json().catch(() => ({}))) as Partial<CoachRequest>
    const request: CoachRequest = {
      text: typeof body.text === 'string' ? body.text : '',
      history: Array.isArray(body.history) ? body.history : [],
    }
    try {
      return json(await coach(business.id, request))
    } catch (error) {
      if (error instanceof DaemonError && error.message === 'llm_unavailable') {
        return json({ error: 'Los modelos gratuitos están ocupados. Intenta de nuevo en un minuto.' }, 503)
      }
      throw error
    }
  })
