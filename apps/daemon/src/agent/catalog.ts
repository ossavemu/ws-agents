import readXlsxFile from 'read-excel-file/node'
import type { Logger } from 'pino'
import type { LlmConfig } from '../config.ts'
import { OPENAI_URL, type OpenAiSetup } from './llm.ts'
import { geminiGenerate, type GeminiPart } from './media.ts'

/** One product or service as read from the owner's file. The owner reviews every one. */
export type CatalogItem = {
  name: string
  /** Exactly as written in the file ("$3.000", "25 mil"); null when the file has none. */
  price: string | null
  /** Size, presentation or variant, when the file says it. */
  detail: string
  /**
   * `ok` read as is; `no_price` the file has no price for it; `check` the model gave a price
   * that does not appear in the file text, so the owner must confirm it.
   */
  check: 'ok' | 'no_price' | 'check'
}

export type CatalogResult = {
  items: CatalogItem[]
  /** `table`: read straight from the spreadsheet columns, no AI. `ai`: a model read it. */
  method: 'table' | 'ai'
  /** The model ran out of room: there may be more products in the file than these. */
  truncated: boolean
}

export type CatalogFile = { fileName: string; mimetype: string; data: Buffer }

export type CatalogReader = (key: string, file: CatalogFile) => Promise<CatalogResult>

export class CatalogError extends Error {
  readonly code: 'unsupported' | 'too_big' | 'limit' | 'unreadable' | 'empty' | 'llm_unavailable'
  constructor(code: CatalogError['code'], message: string) {
    super(message)
    this.name = 'CatalogError'
    this.code = code
  }
}

export const MAX_CATALOG_BYTES = 10 * 1024 * 1024
/** Rows of a spreadsheet sent to a model when the columns cannot be told apart. */
const MAX_TABLE_ROWS = 1_500
const MAX_TABLE_CHARS = 60_000

type Kind = 'pdf' | 'image' | 'xlsx' | 'csv'

export function kindOf(file: Pick<CatalogFile, 'fileName' | 'mimetype'>): Kind | null {
  const name = file.fileName.toLowerCase()
  const type = file.mimetype.toLowerCase()
  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf'
  if (/^image\/(png|jpe?g|webp)$/.test(type) || /\.(png|jpe?g|webp)$/.test(name)) return 'image'
  if (type.includes('spreadsheetml') || name.endsWith('.xlsx')) return 'xlsx'
  if (type === 'text/csv' || name.endsWith('.csv') || (type === 'text/plain' && name.endsWith('.txt'))) return 'csv'
  return null
}

const PROMPT = [
  'Pasa a limpio la lista de productos o servicios que vende un negocio pequeño.',
  'Copia cada producto o servicio en una línea, con este formato exacto:',
  'nombre | precio | detalle',
  'Reglas:',
  '- Copia el precio exactamente como aparece, con su símbolo y separadores. Si un producto no tiene precio escrito, deja el precio vacío. Nunca calcules ni inventes un precio.',
  '- detalle: presentación, tamaño o variante solo si aparece; si no, vacío.',
  '- Sin títulos, encabezados, totales, numeración ni texto extra. Una línea por producto.',
  '- Si no hay productos ni servicios, responde solo: NINGUNO',
].join('\n')

type Part =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'file'; file: { filename: string; file_data: string } }

const REST_MS = 2 * 60_000

export type CatalogConfig = LlmConfig & {
  fileModels: string[]
  dailyPerKey: number
  /** Gemini, used when no OpenRouter model answers. Empty key: no fallback. */
  google: { apiKey: string; models: string[] }
  /** OpenAI, tried first when its key is set and today's budget is not spent. */
  openai?: OpenAiSetup | null
}

/** Gemini reads the PDF or photo inline, so the OpenRouter parts map one to one. */
function geminiParts(parts: Part[]): GeminiPart[] {
  return parts.map((part) => {
    if (part.type === 'text') return { text: part.text }
    const url = part.type === 'file' ? part.file.file_data : part.image_url.url
    const [, mimetype = 'application/octet-stream', data = ''] = /^data:([^;]+);base64,(.*)$/s.exec(url) ?? []
    return { inline_data: { mime_type: mimetype, data } }
  })
}

/**
 * Reads an owner's price list with OpenRouter. Spreadsheets with recognizable columns are
 * read without any model; anything else goes to the configured models, falling through on
 * rate limits. PDFs use OpenRouter's free `cloudflare-ai` parser. When no OpenRouter model
 * answers (busy, down, out of free quota or no key), Gemini reads the same request.
 */
export function createCatalogReader(
  config: CatalogConfig,
  logger: Logger,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
): CatalogReader {
  const used = new Map<string, number>()
  const resting = new Map<string, number>()

  const askGoogle = async (parts: Part[], reason: string) => {
    if (!config.google.apiKey) throw new CatalogError('llm_unavailable', reason)
    try {
      const answer = await geminiGenerate(
        { googleApiKey: config.google.apiKey, googleModels: config.google.models, timeoutMs: 120_000 },
        fetchFn,
        geminiParts(parts),
        { temperature: 0, maxOutputTokens: 16_000 },
      )
      logger.info({ model: answer.model }, 'catalog read by the Google fallback')
      return answer
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.message : 'error' }, 'Google fallback failed too')
      throw new CatalogError('llm_unavailable', reason)
    }
  }

  /** OpenAI reads PDFs and photos natively, in the same message parts. */
  const askOpenAi = async (parts: Part[]) => {
    const openai = config.openai
    if (!openai?.apiKey || (openai.budget && !openai.budget.available())) return null
    for (const model of openai.models) {
      try {
        const response = await fetchFn(`${OPENAI_URL}/chat/completions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${openai.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: parts }],
            max_completion_tokens: 16_000,
            reasoning_effort: 'none',
          }),
          signal: AbortSignal.timeout(Math.max(config.timeoutMs, 120_000)),
        })
        if (!response.ok) {
          logger.warn({ model, status: response.status }, 'OpenAI did not read the catalog')
          if (response.status === 401 || response.status === 403) return null
          continue
        }
        const data = (await response.json()) as {
          choices?: { message?: { content?: string | null }; finish_reason?: string }[]
          usage?: { total_tokens?: number }
        }
        openai.budget?.add(data.usage?.total_tokens ?? 0)
        const choice = data.choices?.[0]
        const text = choice?.message?.content?.trim() ?? ''
        if (text) return { text, model, truncated: choice?.finish_reason === 'length' }
      } catch (error) {
        logger.warn({ model, error: error instanceof Error ? error.name : 'error' }, 'OpenAI did not read the catalog')
      }
    }
    return null
  }

  const ask = async (parts: Part[], models: string[], plugins: unknown[] | undefined) => {
    const first = await askOpenAi(parts)
    if (first) return first
    try {
      return await askOpenRouter(parts, models, plugins)
    } catch (error) {
      if (!(error instanceof CatalogError) || error.code !== 'llm_unavailable') throw error
      return askGoogle(parts, error.message)
    }
  }

  const askOpenRouter = async (parts: Part[], models: string[], plugins: unknown[] | undefined) => {
    if (!config.apiKey) throw new CatalogError('llm_unavailable', 'no OpenRouter key')
    const attempts: string[] = []
    const ready = models.filter((model) => (resting.get(model) ?? 0) <= now())
    for (const model of [...ready, ...models.filter((name) => !ready.includes(name))]) {
      for (const reason of [false, true]) {
        try {
          const response = await fetchFn(`${config.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${config.apiKey}`,
              'content-type': 'application/json',
              'x-title': 'ws-agents',
            },
            body: JSON.stringify({
              model,
              messages: [{ role: 'user', content: parts }],
              temperature: 0,
              max_tokens: 16_000,
              ...(reason ? { reasoning: { effort: 'low' } } : { reasoning: { enabled: false } }),
              ...(plugins ? { plugins } : {}),
            }),
            signal: AbortSignal.timeout(Math.max(config.timeoutMs, 120_000)),
          })
          if (!reason && response.status === 400 && /reasoning is mandatory/i.test(await response.clone().text())) {
            continue
          }
          if (!response.ok) {
            attempts.push(`${model}: HTTP ${response.status}`)
            if (response.status === 429 || response.status >= 500) resting.set(model, now() + REST_MS)
            if (response.status === 401 || response.status === 403) throw new CatalogError('llm_unavailable', 'bad key')
            break
          }
          const data = (await response.json()) as {
            choices?: { message?: { content?: string | null }; finish_reason?: string }[]
          }
          const choice = data.choices?.[0]
          const text = choice?.message?.content?.trim() ?? ''
          if (!text) {
            attempts.push(`${model}: empty answer`)
            break
          }
          resting.delete(model)
          return { text, model, truncated: choice?.finish_reason === 'length' }
        } catch (error) {
          if (error instanceof CatalogError) throw error
          attempts.push(`${model}: ${error instanceof Error ? error.name : 'error'}`)
          resting.set(model, now() + REST_MS)
          break
        }
      }
    }
    logger.warn({ attempts }, 'no model read the catalog')
    throw new CatalogError('llm_unavailable', 'No model answered')
  }

  const take = (key: string) => {
    const day = new Date(now()).toISOString().slice(0, 10)
    for (const stored of used.keys()) if (!stored.startsWith(day)) used.delete(stored)
    const slot = `${day}:${key}`
    const count = used.get(slot) ?? 0
    if (count >= config.dailyPerKey) return false
    used.set(slot, count + 1)
    return true
  }

  return async (key, file) => {
    const kind = kindOf(file)
    if (!kind) throw new CatalogError('unsupported', 'Sube un PDF, un Excel (.xlsx), un CSV o una foto.')
    if (file.data.length > MAX_CATALOG_BYTES) throw new CatalogError('too_big', 'El archivo pesa más de 10 MB.')

    if (kind === 'xlsx' || kind === 'csv') {
      const rows = kind === 'csv' ? parseCsv(file.data.toString('utf8')) : await xlsxRows(file.data)
      const fromColumns = itemsFromTable(rows)
      if (fromColumns && fromColumns.length > 0) {
        return { items: fromColumns, method: 'table', truncated: false }
      }
      const text = tableText(rows)
      if (!text.trim()) throw new CatalogError('empty', 'El archivo está vacío.')
      if (!take(key))
        throw new CatalogError('limit', 'Ya leímos varios archivos hoy. Intenta mañana o escribe tu lista.')
      const answer = await ask([{ type: 'text', text: `${PROMPT}\n\nTabla:\n${text}` }], config.models, undefined)
      return { items: verify(parseLines(answer.text), text), method: 'ai', truncated: answer.truncated }
    }

    if (!take(key)) throw new CatalogError('limit', 'Ya leímos varios archivos hoy. Intenta mañana o escribe tu lista.')
    const dataUrl = `data:${kind === 'pdf' ? 'application/pdf' : file.mimetype};base64,${file.data.toString('base64')}`
    const answer = await ask(
      [
        { type: 'text', text: PROMPT },
        kind === 'pdf'
          ? { type: 'file', file: { filename: file.fileName || 'lista.pdf', file_data: dataUrl } }
          : { type: 'image_url', image_url: { url: dataUrl } },
      ],
      config.fileModels,
      kind === 'pdf' ? [{ id: 'file-parser', pdf: { engine: 'cloudflare-ai' } }] : undefined,
    )
    const items = parseLines(answer.text)
    logger.info({ kind, items: items.length, model: answer.model, truncated: answer.truncated }, 'catalog read')
    return { items, method: 'ai', truncated: answer.truncated }
  }
}

async function xlsxRows(data: Buffer): Promise<string[][]> {
  try {
    const sheets = await readXlsxFile(data)
    return sheets.flatMap((sheet) => sheet.data.map((row) => row.map(cellText)))
  } catch {
    throw new CatalogError('unreadable', 'No pudimos abrir ese Excel. Guárdalo como .xlsx e inténtalo otra vez.')
  }
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100)
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).trim()
}

/** A small RFC 4180 reader: quoted fields, doubled quotes, comma or semicolon separators. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '')
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? ''
  const separator = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ','
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < clean.length; i += 1) {
    const char = clean[i]!
    if (quoted) {
      if (char === '"' && clean[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (char === '"') {
        quoted = false
      } else {
        cell += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === separator) {
      row.push(cell.trim())
      cell = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && clean[i + 1] === '\n') i += 1
      row.push(cell.trim())
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += char
    }
  }
  if (cell || row.length > 0) {
    row.push(cell.trim())
    rows.push(row)
  }
  return rows.filter((items) => items.some(Boolean))
}

const strip = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
const NAME_HEADER = /^(producto|productos|nombre|articulo|item|servicio|servicios|descripcion|plato|referencia)\b/
const PRICE_HEADER = /^(precio|precios|valor|costo|price|pvp|tarifa|importe|precio de venta|precio venta)\b/
const DETAIL_HEADER = /^(presentacion|tamano|unidad|medida|contenido|variante|detalle|descripcion)\b/

/**
 * Read a spreadsheet by its columns when a header names the product and the price.
 * Returns null when no such header is found in the first rows.
 */
export function itemsFromTable(rows: string[][]): CatalogItem[] | null {
  for (let h = 0; h < Math.min(rows.length, 10); h += 1) {
    const header = rows[h]!.map(strip)
    const name = header.findIndex((cell) => NAME_HEADER.test(cell))
    const price = header.findIndex((cell) => PRICE_HEADER.test(cell))
    if (name < 0 || price < 0 || name === price) continue
    const detail = header.findIndex((cell, index) => index !== name && index !== price && DETAIL_HEADER.test(cell))
    const items: CatalogItem[] = []
    for (const row of rows.slice(h + 1)) {
      const itemName = (row[name] ?? '').trim()
      if (!itemName) continue
      const rawPrice = (row[price] ?? '').trim()
      const formatted = /\d/.test(rawPrice) ? formatPrice(rawPrice) : null
      items.push({
        name: itemName,
        price: formatted,
        detail: detail >= 0 ? (row[detail] ?? '').trim() : '',
        check: formatted ? 'ok' : 'no_price',
      })
    }
    return items
  }
  return null
}

/** A bare number from a cell becomes "$3,000"; text such as "$3.000" or "25 mil" is kept. */
function formatPrice(raw: string): string {
  if (/^\d+(\.\d+)?$/.test(raw)) {
    return `$${new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 }).format(Number(raw))}`
  }
  return raw
}

function tableText(rows: string[][]): string {
  let text = ''
  for (const row of rows.slice(0, MAX_TABLE_ROWS)) {
    const line = row.filter(Boolean).join(' | ')
    if (!line) continue
    if (text.length + line.length > MAX_TABLE_CHARS) break
    text += `${line}\n`
  }
  return text
}

const TITLE = /\b(lista de precios|precios|menu|carta|catalogo)\b/

/** The model's "nombre | precio | detalle" lines, cleaned. Anything else is dropped. */
export function parseLines(text: string): CatalogItem[] {
  if (/^\s*NINGUNO\s*$/i.test(text)) return []
  const items: CatalogItem[] = []
  const seen = new Set<string>()
  for (const raw of text.split('\n')) {
    const line = raw
      .replace(/^[\s*\-•\d.)]+(?=\S)/, '')
      .replace(/`/g, '')
      .trim()
    if (!line.includes('|')) continue
    const [name = '', price = '', rawDetail = ''] = line.split('|').map((part) => part.trim())
    if (!name || /^nombre$/i.test(name) || /^-+$/.test(name)) continue
    const hasPrice = /\d/.test(price)
    // Models sometimes copy the list's title as a product; a priceless "lista de precios" is not one.
    if (!hasPrice && TITLE.test(strip(name))) continue
    // …or repeat a size already in the name as its detail.
    const detail = rawDetail && strip(name).includes(strip(rawDetail)) ? '' : rawDetail
    const key = `${strip(name)}|${strip(detail)}`
    if (seen.has(key)) continue
    seen.add(key)
    items.push({ name, price: hasPrice ? price : null, detail, check: hasPrice ? 'ok' : 'no_price' })
  }
  return items
}

/** A price whose digits do not appear in the source text is flagged for the owner. */
export function verify(items: CatalogItem[], source: string): CatalogItem[] {
  const digits = source.replace(/[^\d\n|]/g, '')
  return items.map((item) => {
    if (!item.price) return item
    const own = item.price.replace(/\D/g, '')
    return own && digits.includes(own) ? item : { ...item, check: 'check' }
  })
}
