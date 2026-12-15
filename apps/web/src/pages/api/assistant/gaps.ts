import { knowledgeGaps } from '@ws-agents/core/schema'
import type { APIRoute } from 'astro'
import { and, eq } from 'drizzle-orm'
import { json, withBusiness } from '../../../lib/api.ts'
import { getDb } from '../../../lib/server.ts'

/** The owner dismisses an unanswered topic. A customer asking again opens it again. */
export const POST: APIRoute = (ctx) =>
  withBusiness(ctx, async (business) => {
    const body = (await ctx.request.json().catch(() => ({}))) as { key?: unknown }
    if (typeof body.key !== 'string' || !body.key) {
      return json({ error: 'Falta el tema.' }, 400)
    }
    await getDb()
      .update(knowledgeGaps)
      .set({ resolvedAt: Date.now() })
      .where(and(eq(knowledgeGaps.businessId, business.id), eq(knowledgeGaps.key, body.key)))
    return json({ ok: true })
  })
