import type { APIRoute } from 'astro'
import { businesses } from '@ws-agents/core/schema'
import { eq } from 'drizzle-orm'
import { ACTING_COOKIE, canManage, viewer } from '../../lib/roles.ts'
import { getDb } from '../../lib/server.ts'
import { field } from '../../lib/text.ts'

/** Start or stop working on someone else's business from /admin or /franquicia. */
export const POST: APIRoute = async (ctx) => {
  const form = await ctx.request.formData()
  const who = await viewer(ctx)
  if (field(form, '_action', 10) === 'leave') {
    ctx.cookies.delete(ACTING_COOKIE, { path: '/' })
    return ctx.redirect(who.isAdmin ? '/admin' : who.franchiseIds.length > 0 ? '/franquicia' : '/app')
  }
  const id = field(form, 'id', 64)
  const business = id ? await getDb().query.businesses.findFirst({ where: eq(businesses.id, id) }) : undefined
  if (!business || !canManage(who, business)) {
    return ctx.redirect('/app')
  }
  ctx.cookies.set(ACTING_COOKIE, business.id, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: ctx.url.protocol === 'https:',
    maxAge: 12 * 60 * 60,
  })
  return ctx.redirect('/app')
}
