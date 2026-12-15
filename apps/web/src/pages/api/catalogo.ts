import type { APIRoute } from 'astro'
import { json } from '../../lib/api.ts'
import { DaemonError, readCatalog } from '../../lib/daemon.ts'

const MAX_BYTES = 10 * 1024 * 1024

/**
 * The owner uploads a price list (PDF, Excel, CSV or photo); the daemon reads it into
 * products for the owner to review before anything is saved. Works before the business
 * exists, during sign-up, so it is keyed by the signed-in user.
 */
export const POST: APIRoute = async (ctx) => {
  const userId = ctx.locals.auth().userId
  if (!userId) {
    return json({ error: 'unauthorized' }, 401)
  }
  const form = await ctx.request.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File) || file.size === 0) {
    return json({ error: 'Elige un archivo.' }, 400)
  }
  if (file.size > MAX_BYTES) {
    return json({ error: 'El archivo pesa más de 10 MB. Prueba con uno más liviano.' }, 413)
  }
  try {
    const data = Buffer.from(await file.arrayBuffer()).toString('base64')
    return json(await readCatalog(userId, { fileName: file.name, mimetype: file.type, data }))
  } catch (error) {
    if (error instanceof DaemonError) {
      const busy = error.status === 502
      return json(
        { error: busy ? 'Los modelos gratuitos están ocupados. Intenta de nuevo en un minuto.' : error.message },
        busy ? 503 : error.status,
      )
    }
    throw error
  }
}
