import pino from 'pino'
import { describe, expect, it } from 'vitest'
import type { MediaConfig, MediaFile } from '../src/agent/media.ts'
import { createMediaReader } from '../src/agent/media.ts'

const config: MediaConfig = {
  googleApiKey: 'g-key',
  googleModels: ['gemini-test'],
  deepgramApiKey: 'd-key',
  perBusinessDaily: 2,
  totalDaily: 3,
  timeoutMs: 1000,
}
const logger = pino({ level: 'silent' })

function file(patch: Partial<MediaFile>): MediaFile {
  return {
    kind: 'audio',
    mimetype: 'audio/ogg',
    fileName: '',
    bytes: 10,
    download: async () => Buffer.from('x'),
    ...patch,
  }
}

function fakeFetch(calls: { url: string; init: RequestInit | undefined }[]) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    if (String(url).includes('deepgram')) {
      return Response.json({ results: { channels: [{ alternatives: [{ transcript: ' hola, ¿tienen pan? ' }] }] } })
    }
    return Response.json({ candidates: [{ content: { parts: [{ text: 'Una lista: 2 panes.' }] } }] })
  }) as typeof fetch
}

describe('createMediaReader', () => {
  it('transcribes voice notes with Deepgram in Spanish', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const read = createMediaReader(config, logger, fakeFetch(calls))
    await expect(read('b1', file({}))).resolves.toBe('[Nota de voz del cliente]: "hola, ¿tienen pan?"')
    expect(calls[0]?.url).toContain('language=es')
    expect(new Headers(calls[0]?.init?.headers).get('authorization')).toBe('Token d-key')
  })

  it('describes images and PDFs with Gemini, and skips files it cannot read', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const read = createMediaReader({ ...config, perBusinessDaily: 10, totalDaily: 10 }, logger, fakeFetch(calls))
    await expect(read('b1', file({ kind: 'image', mimetype: 'image/jpeg' }))).resolves.toBe(
      '[Imagen del cliente: Una lista: 2 panes.]',
    )
    await expect(
      read('b1', file({ kind: 'document', mimetype: 'application/pdf', fileName: 'pedido.pdf' })),
    ).resolves.toBe('[Documento del cliente "pedido.pdf": Una lista: 2 panes.]')
    await expect(read('b1', file({ kind: 'document', mimetype: 'application/msword' }))).resolves.toBeNull()
    await expect(read('b1', file({ kind: 'sticker', mimetype: 'image/webp' }))).resolves.toBeNull()
    expect(calls.map((call) => call.url)).toEqual([
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent',
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent',
    ])
    const body = JSON.parse(String(calls[0]?.init?.body))
    expect(body.contents[0].parts[0].inline_data).toEqual({
      mime_type: 'image/jpeg',
      data: Buffer.from('x').toString('base64'),
    })
  })

  it('keeps to the daily limits per business and per service', async () => {
    let clock = Date.parse('2026-12-16T12:00:00Z')
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const read = createMediaReader(config, logger, fakeFetch(calls), () => clock)
    expect(await read('b1', file({}))).not.toBeNull()
    expect(await read('b1', file({}))).not.toBeNull()
    expect(await read('b1', file({}))).toBeNull() // b1 used its 2
    expect(await read('b2', file({}))).not.toBeNull()
    expect(await read('b3', file({}))).toBeNull() // Deepgram used its 3 today
    clock += 24 * 3_600_000
    expect(await read('b1', file({}))).not.toBeNull()
    expect(calls).toHaveLength(4)
  })

  it('does nothing without keys and refuses oversized files before downloading', async () => {
    let downloads = 0
    const download = async () => {
      downloads += 1
      return Buffer.from('x')
    }
    const off = createMediaReader({ ...config, googleApiKey: '', deepgramApiKey: '' }, logger, fakeFetch([]))
    await expect(off('b1', file({ download }))).resolves.toBeNull()
    const on = createMediaReader(config, logger, fakeFetch([]))
    await expect(on('b1', file({ bytes: 50 * 1024 * 1024, download }))).resolves.toBeNull()
    expect(downloads).toBe(0)
  })

  it('tries the next Gemini model when one is busy', async () => {
    const asked: string[] = []
    const read = createMediaReader({ ...config, googleModels: ['busy', 'ok'] }, logger, (async (url: string) => {
      asked.push(String(url).includes('/busy:') ? 'busy' : 'ok')
      return String(url).includes('/busy:')
        ? new Response('{}', { status: 503 })
        : Response.json({ candidates: [{ content: { parts: [{ text: 'Una foto de un pastel.' }] } }] })
    }) as typeof fetch)
    await expect(read('b1', file({ kind: 'image', mimetype: 'image/png' }))).resolves.toBe(
      '[Imagen del cliente: Una foto de un pastel.]',
    )
    expect(asked).toEqual(['busy', 'ok'])
  })

  it('falls back when the service fails', async () => {
    const failing = (async () => new Response('quota', { status: 429 })) as typeof fetch
    const read = createMediaReader(config, logger, failing)
    await expect(read('b1', file({}))).resolves.toBeNull()
  })
})
