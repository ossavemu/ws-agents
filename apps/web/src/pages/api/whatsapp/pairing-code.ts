import type { APIRoute } from 'astro'
import { json, withBusiness } from '../../../lib/api.ts'
import { pairingCode } from '../../../lib/daemon.ts'

export const POST: APIRoute = (ctx) =>
  withBusiness(ctx, async (business) => {
    const body = (await ctx.request.json().catch(() => ({}))) as { phone?: string }
    return json(await pairingCode(business.id, body.phone ?? ''))
  })
