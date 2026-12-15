import type { APIRoute } from 'astro'
import { json, withBusiness } from '../../../lib/api.ts'
import { startSession } from '../../../lib/daemon.ts'

export const POST: APIRoute = (ctx) => withBusiness(ctx, async (business) => json(await startSession(business.id)))
