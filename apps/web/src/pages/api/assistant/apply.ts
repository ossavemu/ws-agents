import type { CoachChange } from '@ws-agents/core/coach'
import { COACH_FIELDS, applyChange, gapKey } from '@ws-agents/core/coach'
import { businesses, knowledgeGaps } from '@ws-agents/core/schema'
import type { APIRoute } from 'astro'
import { and, eq } from 'drizzle-orm'
import { json, withBusiness } from '../../../lib/api.ts'
import { getDb } from '../../../lib/server.ts'

/**
 * Apply one change the coach proposed and the owner accepted. It is applied to the value
 * saved now, not to what the browser saw: if that text changed since, nothing is written.
 */
export const POST: APIRoute = (ctx) =>
  withBusiness(ctx, async (business) => {
    const body = (await ctx.request.json().catch(() => ({}))) as { change?: Partial<CoachChange> }
    const change = body.change
    if (
      !change ||
      typeof change.field !== 'string' ||
      !(change.field in COACH_FIELDS) ||
      (change.action !== 'add' && change.action !== 'replace' && change.action !== 'remove')
    ) {
      return json({ error: 'Ese cambio no es válido.' }, 400)
    }
    const field = change.field as keyof typeof COACH_FIELDS
    const next = applyChange(business[field], {
      field,
      action: change.action,
      find: typeof change.find === 'string' ? change.find : '',
      text: typeof change.text === 'string' ? change.text : '',
    })
    if (next === null) {
      return json({ error: 'Ese texto ya cambió o ya estaba. Pídele al coach que lo revise otra vez.' }, 409)
    }
    const now = Date.now()
    const db = getDb()
    await db
      .update(businesses)
      .set({ [field]: next, updatedAt: now })
      .where(eq(businesses.id, business.id))
    const key = typeof change.gap === 'string' ? gapKey(change.gap) : ''
    if (key) {
      await db
        .update(knowledgeGaps)
        .set({ resolvedAt: now })
        .where(and(eq(knowledgeGaps.businessId, business.id), eq(knowledgeGaps.key, key)))
    }
    return json({ ok: true, field, value: next, resolvedGap: key })
  })
