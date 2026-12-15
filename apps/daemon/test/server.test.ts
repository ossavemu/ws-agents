import pino from 'pino'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/http/server.ts'
import type { SessionManager } from '../src/sessions/manager.ts'

const SECRET = 'x'.repeat(40)
const manager = {
  stats: () => ({ sessions: 2, open: 1 }),
  state: () => undefined,
} as unknown as SessionManager
const app = createApp({ manager, secret: SECRET, logger: pino({ level: 'silent' }), startedAt: Date.now() })

describe('daemon API', () => {
  it('rejects calls without the shared secret', async () => {
    expect((await app.request('/v1/health')).status).toBe(401)
    expect((await app.request('/v1/health', { headers: { authorization: 'Bearer wrong' } })).status).toBe(401)
  })

  it('reports health with the secret', async () => {
    const response = await app.request('/v1/health', { headers: { authorization: `Bearer ${SECRET}` } })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, sessions: 2, open: 1 })
  })

  it('returns idle for a session never started', async () => {
    const response = await app.request('/v1/sessions/biz-1', { headers: { authorization: `Bearer ${SECRET}` } })
    expect(await response.json()).toMatchObject({ businessId: 'biz-1', status: 'idle' })
  })

  it('validates the pairing phone before touching WhatsApp', async () => {
    const response = await app.request('/v1/sessions/biz-1/pairing-code', {
      method: 'POST',
      headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '123' }),
    })
    expect(response.status).toBe(400)
  })

  it('rejects odd business ids', async () => {
    const response = await app.request('/v1/sessions/..%2Fetc/start', {
      method: 'POST',
      headers: { authorization: `Bearer ${SECRET}` },
    })
    expect(response.status).toBe(400)
  })
})
