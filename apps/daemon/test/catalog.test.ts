import { readFileSync } from 'node:fs'
import pino from 'pino'
import { describe, expect, it, vi } from 'vitest'
import type { CatalogItem } from '../src/agent/catalog.ts'
import {
  CatalogError,
  createCatalogReader,
  itemsFromTable,
  kindOf,
  parseCsv,
  parseLines,
  verify,
} from '../src/agent/catalog.ts'

// Synthetic price lists only.
const XLSX = readFileSync(new URL('./files/precios.xlsx', import.meta.url))
const config = {
  baseUrl: 'https://openrouter.test/api/v1',
  apiKey: 'test-key',
  models: ['text/a:free', 'text/b:free'],
  fileModels: ['vision/a:free', 'vision/b:free'],
  timeoutMs: 1000,
  dailyPerKey: 2,
  google: { apiKey: '', models: [] },
}
const ok = (content: string, finish = 'stop') =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }] }), { status: 200 })
const silent = pino({ level: 'silent' })
const gemini = (text: string, finishReason = 'STOP') =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason }] }), { status: 200 })

describe('reading a price list without a model', () => {
  it('knows the file types it can read', () => {
    expect(kindOf({ fileName: 'Lista.PDF', mimetype: '' })).toBe('pdf')
    expect(kindOf({ fileName: 'x.xlsx', mimetype: 'application/octet-stream' })).toBe('xlsx')
    expect(kindOf({ fileName: 'menu.jpg', mimetype: 'image/jpeg' })).toBe('image')
    expect(kindOf({ fileName: 'p.csv', mimetype: 'text/csv' })).toBe('csv')
    expect(kindOf({ fileName: 'p.docx', mimetype: 'application/msword' })).toBeNull()
  })

  it('parses CSV with quotes and semicolons', () => {
    expect(parseCsv('Producto;Precio\n"Pan ""francés""";$3.000\r\nTorta;25000\n')).toEqual([
      ['Producto', 'Precio'],
      ['Pan "francés"', '$3.000'],
      ['Torta', '25000'],
    ])
  })

  it('reads columns by their headers, below a title row, and flags rows without price', () => {
    const items = itemsFromTable([
      ['Lista de precios'],
      ['Producto', 'Tamaño', 'Precio'],
      ['Pan francés', 'bolsa x6', '3000'],
      ['Postre', 'vaso', ''],
      ['', '', '99'],
    ])
    expect(items).toEqual([
      { name: 'Pan francés', price: '$3,000', detail: 'bolsa x6', check: 'ok' },
      { name: 'Postre', price: null, detail: 'vaso', check: 'no_price' },
    ])
  })

  it('returns null when no header names a product and a price', () => {
    expect(
      itemsFromTable([
        ['Pan', '3000'],
        ['Torta', '25000'],
      ]),
    ).toBeNull()
  })

  it('reads a real .xlsx file without calling any model', async () => {
    const fetchFn = vi.fn<typeof fetch>()
    const read = createCatalogReader(config, silent, fetchFn)
    const result = await read('user_1', { fileName: 'precios.xlsx', mimetype: '', data: XLSX })
    expect(fetchFn).not.toHaveBeenCalled()
    expect(result.method).toBe('table')
    expect(result.items.map((item) => [item.name, item.price, item.detail, item.check])).toEqual([
      ['Pan francés', '$3,000', 'bolsa x6', 'ok'],
      ['Torta de chocolate', '$25,000', '8 porciones', 'ok'],
      ['Postre de natas', null, 'vaso', 'no_price'],
      ['Café con leche', '$2,800.5', '', 'ok'],
    ])
  })
})

describe('reading the model answer', () => {
  it('keeps only "name | price | detail" lines, without inventing prices', () => {
    const items = parseLines(
      'Aquí está:\n1. Pan francés | $3.000 | bolsa x6\n- Postre |  | vaso\nnombre | precio | detalle\nPan francés | $3.000 | bolsa x6',
    )
    expect(items).toEqual<CatalogItem[]>([
      { name: 'Pan francés', price: '$3.000', detail: 'bolsa x6', check: 'ok' },
      { name: 'Postre', price: null, detail: 'vaso', check: 'no_price' },
    ])
    expect(parseLines('NINGUNO')).toEqual([])
  })

  it('drops a copied title and a detail already in the name', () => {
    expect(
      parseLines(
        'Pastelería Prueba - Lista de precios | |\nMuffin de coco familiar | $95 | familiar\nMenú del día | $120 |',
      ),
    ).toEqual([
      { name: 'Muffin de coco familiar', price: '$95', detail: '', check: 'ok' },
      { name: 'Menú del día', price: '$120', detail: '', check: 'ok' },
    ])
  })

  it('flags a price that is not in the file', () => {
    const items = verify(parseLines('Pan | $3.000 |\nTorta | $27.000 |'), 'Pan | 3.000\nTorta | 25.000')
    expect(items.map((item) => item.check)).toEqual(['ok', 'check'])
  })
})

describe('createCatalogReader with OpenRouter', () => {
  it('sends a PDF through the free cloudflare-ai parser to a file model, falling through a busy one', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      bodies.push(body)
      return body.model === 'vision/a:free'
        ? new Response('busy', { status: 429 })
        : ok('Pan | $3.000 | bolsa\nPostre | |')
    })
    const read = createCatalogReader(config, silent, fetchFn)
    const result = await read('user_1', {
      fileName: 'lista.pdf',
      mimetype: 'application/pdf',
      data: Buffer.from('%PDF-1.4'),
    })
    expect(bodies.map((body) => body.model)).toEqual(['vision/a:free', 'vision/b:free'])
    expect(bodies[1]?.plugins).toEqual([{ id: 'file-parser', pdf: { engine: 'cloudflare-ai' } }])
    const content = (bodies[1]!.messages as { content: { type: string }[] }[])[0]?.content
    expect(content?.map((part) => part.type)).toEqual(['text', 'file'])
    expect(result).toEqual({
      method: 'ai',
      truncated: false,
      items: [
        { name: 'Pan', price: '$3.000', detail: 'bolsa', check: 'ok' },
        { name: 'Postre', price: null, detail: '', check: 'no_price' },
      ],
    })
  })

  it('sends a photo as an image and reports a cut-off answer', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => ok('Pan | $3.000 |', 'length'))
    const read = createCatalogReader(config, silent, fetchFn)
    const result = await read('user_1', { fileName: 'menu.jpg', mimetype: 'image/jpeg', data: Buffer.from('jpg') })
    const body = JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body)) as { messages: { content: { type: string }[] }[] }
    expect(body.messages[0]?.content[1]?.type).toBe('image_url')
    expect(result.truncated).toBe(true)
  })

  it('sends a table without headers to a text model and checks its prices against the file', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => ok('Pan | 3000 |\nTorta | 99999 |'))
    const read = createCatalogReader(config, silent, fetchFn)
    const result = await read('user_1', {
      fileName: 'p.csv',
      mimetype: 'text/csv',
      data: Buffer.from('Pan,3000\nTorta,25000\n'),
    })
    expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body)).model).toBe('text/a:free')
    expect(result.items.map((item) => item.check)).toEqual(['ok', 'check'])
  })

  it('limits model reads per owner per day, and refuses other file types', async () => {
    const read = createCatalogReader(
      config,
      silent,
      vi.fn<typeof fetch>(async () => ok('Pan | 1 |')),
    )
    const file = { fileName: 'a.jpg', mimetype: 'image/jpeg', data: Buffer.from('x') }
    await read('user_1', file)
    await read('user_1', file)
    await expect(read('user_1', file)).rejects.toMatchObject({ code: 'limit' })
    await expect(read('user_2', file)).resolves.toBeTruthy()
    await expect(
      read('user_1', { ...file, fileName: 'a.docx', mimetype: 'application/msword' }),
    ).rejects.toBeInstanceOf(CatalogError)
  })

  it('fails clearly when no model answers', async () => {
    const read = createCatalogReader(
      config,
      silent,
      vi.fn<typeof fetch>(async () => new Response('x', { status: 503 })),
    )
    await expect(
      read('user_1', { fileName: 'a.pdf', mimetype: 'application/pdf', data: Buffer.from('x') }),
    ).rejects.toMatchObject({
      code: 'llm_unavailable',
    })
  })
})

describe('createCatalogReader falling back to Google', () => {
  const withGoogle = { ...config, google: { apiKey: 'google-key', models: ['gemini-a', 'gemini-b'] } }
  const pdf = { fileName: 'lista.pdf', mimetype: 'application/pdf', data: Buffer.from('%PDF synthetic') }

  it('sends the PDF inline to Gemini when every OpenRouter model is down', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes('openrouter')) return new Response('x', { status: 503 })
      if (String(url).includes('gemini-a')) return new Response('busy', { status: 429 })
      return gemini('Pan | $3.000 | bolsa', 'MAX_TOKENS')
    })
    const read = createCatalogReader(withGoogle, silent, fetchFn)
    const result = await read('user_1', pdf)
    const urls = fetchFn.mock.calls.map(([url]) => String(url))
    expect(urls.filter((url) => url.includes('openrouter'))).toHaveLength(2)
    expect(urls.at(-1)).toContain('/models/gemini-b:generateContent')
    const init = fetchFn.mock.calls.at(-1)?.[1]
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('google-key')
    const body = JSON.parse(String(init?.body)) as {
      contents: { parts: ({ text: string } | { inline_data: { mime_type: string; data: string } })[] }[]
    }
    expect(body.contents[0]?.parts[1]).toEqual({
      inline_data: { mime_type: 'application/pdf', data: pdf.data.toString('base64') },
    })
    expect(result).toEqual({
      method: 'ai',
      truncated: true,
      items: [{ name: 'Pan', price: '$3.000', detail: 'bolsa', check: 'ok' }],
    })
  })

  it('goes straight to Gemini without an OpenRouter key, and checks table prices the same way', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => gemini('Pan | 3000 |\nTorta | 99999 |'))
    const read = createCatalogReader({ ...withGoogle, apiKey: '' }, silent, fetchFn)
    const result = await read('user_1', {
      fileName: 'p.csv',
      mimetype: 'text/csv',
      data: Buffer.from('Pan,3000\nTorta,25000\n'),
    })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(String(fetchFn.mock.calls[0]?.[0])).toContain('generativelanguage.googleapis.com')
    expect(result.items.map((item) => item.check)).toEqual(['ok', 'check'])
  })

  it('also covers a rejected OpenRouter key, and fails clearly when Google fails too', async () => {
    const fetchFn = vi.fn<typeof fetch>(
      async (url) => new Response('x', { status: String(url).includes('openrouter') ? 401 : 503 }),
    )
    const read = createCatalogReader(withGoogle, silent, fetchFn)
    await expect(read('user_1', pdf)).rejects.toMatchObject({ code: 'llm_unavailable' })
    expect(fetchFn.mock.calls.map(([url]) => String(url).includes('openrouter'))).toEqual([true, false, false])
  })
})
