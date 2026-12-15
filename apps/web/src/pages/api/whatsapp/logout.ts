import type { APIRoute } from 'astro'
import { json, withBusiness } from '../../../lib/api.ts'
import { logoutSession } from '../../../lib/daemon.ts'

export const POST: APIRoute = (ctx) =>
  withBusiness(ctx, async (business) => {
    await logoutSession(business.id)
    return json({ ok: true })
  })
