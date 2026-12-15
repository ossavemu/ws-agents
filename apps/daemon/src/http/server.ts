import { timingSafeEqual } from 'node:crypto'
import type {
  CatalogRequest,
  CoachRequest,
  HealthResponse,
  PairingCodeRequest,
  SendRequest,
  SimulateRequest,
} from '@ws-agents/core/daemon-api'
import { isValidPhone, normalizePhone, phoneToJid } from '@ws-agents/core/phone'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { Logger } from 'pino'
import type { CatalogReader } from '../agent/catalog.ts'
import { CatalogError, MAX_CATALOG_BYTES } from '../agent/catalog.ts'
import { LlmError } from '../agent/llm.ts'
import { ForbiddenError, NotFoundError } from '../sessions/manager.ts'
import type { SessionManager } from '../sessions/manager.ts'

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

const BUSINESS_ID = /^[A-Za-z0-9-]{1,64}$/

/** Internal API. Only the web app calls it, with the shared secret; never expose it without one. */
export function createApp(input: {
  manager: SessionManager
  secret: string
  logger: Logger
  startedAt: number
  catalog?: CatalogReader
}) {
  const { manager, secret, logger } = input
  const app = new Hono()

  app.use('/v1/*', async (c, next) => {
    const header = c.req.header('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
    if (!sameSecret(token, secret)) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    await next()
  })

  app.use('/v1/sessions/:businessId/*', async (c, next) => {
    if (!BUSINESS_ID.test(c.req.param('businessId') ?? '')) {
      return c.json({ error: 'invalid business id' }, 400)
    }
    await next()
  })

  app.onError((error, c) => {
    if (error instanceof NotFoundError) {
      return c.json({ error: error.message }, 404)
    }
    if (error instanceof ForbiddenError) {
      return c.json({ error: error.message }, 403)
    }
    if (error instanceof CatalogError) {
      const status = error.code === 'llm_unavailable' ? 502 : error.code === 'limit' ? 429 : 422
      return c.json({ error: error.message, code: error.code }, status)
    }
    if (error instanceof LlmError) {
      logger.warn({ attempts: error.attempts }, 'no model answered')
      return c.json({ error: 'llm_unavailable' }, 502)
    }
    logger.error({ err: error, path: c.req.path }, 'request failed')
    return c.json({ error: error.message || 'internal error' }, 500)
  })

  app.get('/v1/health', (c) => {
    const stats = manager.stats()
    const body: HealthResponse = {
      ok: true,
      ...stats,
      rssMiB: Math.round((process.memoryUsage.rss() / 1024 / 1024) * 10) / 10,
      uptimeSeconds: Math.round((Date.now() - input.startedAt) / 1000),
    }
    return c.json(body)
  })

  app.get('/v1/sessions/:businessId', (c) => {
    const businessId = c.req.param('businessId')
    const state = manager.state(businessId)
    return c.json(state ?? { businessId, status: 'idle', qr: null, phone: '', lastError: '', updatedAt: 0 })
  })

  app.post('/v1/sessions/:businessId/start', async (c) => {
    return c.json(await manager.start(c.req.param('businessId')))
  })

  app.post('/v1/sessions/:businessId/pairing-code', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<PairingCodeRequest>
    if (!body.phone || !isValidPhone(body.phone)) {
      return c.json({ error: 'Escribe el número con el código del país, por ejemplo 52 55 1234 5678.' }, 400)
    }
    const code = await manager.pairingCode(c.req.param('businessId'), normalizePhone(body.phone))
    return c.json({ code })
  })

  app.post('/v1/sessions/:businessId/logout', async (c) => {
    await manager.logout(c.req.param('businessId'))
    return c.json({ ok: true })
  })

  app.post('/v1/sessions/:businessId/send', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<SendRequest>
    if (!body.to || !body.text || !isValidPhone(body.to)) {
      return c.json({ error: 'to and text are required' }, 400)
    }
    const id = await manager.send(c.req.param('businessId'), phoneToJid(body.to), body.text)
    return c.json({ id: id ?? '' })
  })

  app.post('/v1/sessions/:businessId/simulate', async (c) => {
    const body = parseSimulate(await c.req.json().catch(() => null))
    if (!body) {
      return c.json({ error: 'text and history are required' }, 400)
    }
    return c.json(await manager.simulate(c.req.param('businessId'), body))
  })

  app.post('/v1/sessions/:businessId/coach', async (c) => {
    const body = parseCoach(await c.req.json().catch(() => null))
    if (!body) {
      return c.json({ error: 'text and history are required' }, 400)
    }
    return c.json(await manager.coach(c.req.param('businessId'), body))
  })

  app.post('/v1/catalog/:ownerKey/extract', async (c) => {
    const ownerKey = c.req.param('ownerKey')
    if (!input.catalog || !/^[A-Za-z0-9_-]{1,80}$/.test(ownerKey)) {
      return c.json({ error: 'not available' }, 404)
    }
    const body = (await c.req.json().catch(() => null)) as Partial<CatalogRequest> | null
    if (
      !body ||
      typeof body.data !== 'string' ||
      typeof body.fileName !== 'string' ||
      typeof body.mimetype !== 'string'
    ) {
      return c.json({ error: 'fileName, mimetype and data are required' }, 400)
    }
    if (body.data.length > Math.ceil((MAX_CATALOG_BYTES * 4) / 3) + 8) {
      return c.json({ error: 'El archivo pesa más de 10 MB.', code: 'too_big' }, 413)
    }
    const result = await input.catalog(ownerKey, {
      fileName: body.fileName.slice(0, 200),
      mimetype: body.mimetype.slice(0, 100),
      data: Buffer.from(body.data, 'base64'),
    })
    return c.json(result)
  })

  app.get('/v1/sessions/:businessId/events', (c) => {
    const businessId = c.req.param('businessId')
    return streamSSE(c, async (stream) => {
      const current = manager.state(businessId)
      if (current) {
        await stream.writeSSE({ event: 'state', data: JSON.stringify(current) })
      }
      const unsubscribe = manager.subscribe(businessId, (state) => {
        void stream.writeSSE({ event: 'state', data: JSON.stringify(state) })
      })
      stream.onAbort(unsubscribe)
      while (!stream.aborted) {
        await stream.sleep(15_000)
        await stream.writeSSE({ event: 'ping', data: '' })
      }
      unsubscribe()
    })
  })

  return app
}

const MAX_TEXT = 2_000
const MAX_HISTORY = 40

/** Validate the simulator body: bounded sizes, known authors, strings only. */
export function parseCoach(value: unknown): CoachRequest | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const { text, history } = value as Record<string, unknown>
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT || !Array.isArray(history)) {
    return null
  }
  const items: CoachRequest['history'] = []
  for (const item of history.slice(-MAX_HISTORY)) {
    const { role, content } = (item ?? {}) as Record<string, unknown>
    if ((role !== 'owner' && role !== 'coach') || typeof content !== 'string' || content.length > MAX_TEXT) {
      return null
    }
    items.push({ role, content })
  }
  return { text: text.trim(), history: items }
}

export function parseSimulate(value: unknown): SimulateRequest | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const { text, history, customerName } = value as Record<string, unknown>
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT || !Array.isArray(history)) {
    return null
  }
  const items: SimulateRequest['history'] = []
  for (const item of history.slice(-MAX_HISTORY)) {
    const { author, body } = (item ?? {}) as Record<string, unknown>
    if ((author !== 'customer' && author !== 'assistant') || typeof body !== 'string' || body.length > MAX_TEXT) {
      return null
    }
    items.push({ author, body })
  }
  return {
    text: text.trim(),
    history: items,
    customerName: typeof customerName === 'string' ? customerName.slice(0, 80) : '',
  }
}
