import type { Logger } from 'pino'
import type { MediaKind } from './text.ts'

export type MediaConfig = {
  /** Google AI Studio key, for images and documents (Gemini). Empty: off. */
  googleApiKey: string
  /** Tried in order; the next one is used when a model is busy, missing or slow. */
  googleModels: string[]
  /** Deepgram key, for voice notes. Empty: off. */
  deepgramApiKey: string
  /** Files one business may have read per day, across both services. */
  perBusinessDaily: number
  /** Files the whole daemon may have read per day, per service: both keys have small free quotas. */
  totalDaily: number
  timeoutMs: number
}

export type MediaFile = {
  kind: MediaKind
  mimetype: string
  fileName: string
  /** Size WhatsApp announced, in bytes; 0 if unknown. */
  bytes: number
  download: () => Promise<Buffer>
}

/** Turns a customer's file into text the assistant can read, or null to fall back to a label. */
export type MediaReader = (businessId: string, file: MediaFile) => Promise<string | null>

type FetchFn = typeof fetch

const MAX_BYTES: Partial<Record<MediaKind, number>> = {
  audio: 16 * 1024 * 1024,
  image: 8 * 1024 * 1024,
  document: 12 * 1024 * 1024,
}
/** Gemini reads these inline; other documents (Word, Excel) keep the plain label. */
const DOCUMENT_TYPES = /^(application\/pdf|text\/|image\/(png|jpe?g|webp|heic|heif))/

const IMAGE_PROMPT =
  'Eres los ojos del asistente de WhatsApp de un negocio pequeño. Un cliente envió esta imagen. ' +
  'Describe en español, en máximo 3 frases, lo que muestra y lo que probablemente quiere el cliente. ' +
  'Si tiene texto (una lista de pedido, un comprobante de pago, una dirección), transcríbelo tal cual.'
const DOCUMENT_PROMPT =
  'Eres el asistente de WhatsApp de un negocio pequeño. Un cliente envió este documento. ' +
  'Resúmelo en español en máximo 6 líneas y copia los datos clave: productos, cantidades, fechas, totales, nombres.'

export function createMediaReader(
  config: MediaConfig,
  logger: Logger,
  fetchFn: FetchFn = fetch,
  now: () => number = Date.now,
): MediaReader {
  const used = new Map<string, number>()
  /** Count one use if the business and the service are under today's limits. */
  const take = (service: string, businessId: string): boolean => {
    const day = new Date(now()).toISOString().slice(0, 10)
    for (const key of used.keys()) {
      if (!key.startsWith(day)) {
        used.delete(key)
      }
    }
    const businessKey = `${day}:business:${businessId}`
    const serviceKey = `${day}:service:${service}`
    if ((used.get(businessKey) ?? 0) >= config.perBusinessDaily || (used.get(serviceKey) ?? 0) >= config.totalDaily) {
      logger.warn({ businessId, service }, 'daily media limit reached')
      return false
    }
    used.set(businessKey, (used.get(businessKey) ?? 0) + 1)
    used.set(serviceKey, (used.get(serviceKey) ?? 0) + 1)
    return true
  }

  return async (businessId, file) => {
    const service = serviceFor(config, file)
    const limit = MAX_BYTES[file.kind] ?? 0
    if (!service || (file.bytes && file.bytes > limit) || !take(service, businessId)) {
      return null
    }
    try {
      const data = await file.download()
      if (data.length > limit) {
        return null
      }
      if (service === 'deepgram') {
        const transcript = await transcribe(config, fetchFn, data, file.mimetype)
        return transcript ? `[Nota de voz del cliente]: "${transcript}"` : null
      }
      const isImage = file.kind === 'image'
      const text = await describe(config, fetchFn, data, file.mimetype, isImage ? IMAGE_PROMPT : DOCUMENT_PROMPT)
      if (!text) {
        return null
      }
      return isImage
        ? `[Imagen del cliente: ${text}]`
        : `[Documento del cliente "${file.fileName || 'sin nombre'}": ${text}]`
    } catch (error) {
      logger.warn({ err: error, businessId, kind: file.kind }, 'could not read a media message')
      return null
    }
  }
}

function serviceFor(config: MediaConfig, file: MediaFile): 'deepgram' | 'google' | null {
  if (file.kind === 'audio') {
    return config.deepgramApiKey ? 'deepgram' : null
  }
  if (file.kind === 'image' || (file.kind === 'document' && DOCUMENT_TYPES.test(file.mimetype))) {
    return config.googleApiKey ? 'google' : null
  }
  return null
}

/** Deepgram pre-recorded transcription, Spanish. */
export async function transcribe(
  config: Pick<MediaConfig, 'deepgramApiKey' | 'timeoutMs'>,
  fetchFn: FetchFn,
  audio: Buffer,
  mimetype: string,
): Promise<string> {
  const response = await fetchFn('https://api.deepgram.com/v1/listen?model=nova-3&language=es&smart_format=true', {
    method: 'POST',
    headers: { authorization: `Token ${config.deepgramApiKey}`, 'content-type': mimetype || 'audio/ogg' },
    body: new Uint8Array(audio),
    signal: AbortSignal.timeout(config.timeoutMs),
  })
  if (!response.ok) {
    throw new Error(`Deepgram HTTP ${response.status}`)
  }
  const data = (await response.json()) as {
    results?: { channels?: { alternatives?: { transcript?: string }[] }[] }
  }
  return data.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? ''
}

/** One part of a Gemini request: text, or a file sent inline. */
export type GeminiPart = { text: string } | { inline_data: { mime_type: string; data: string } }

export type GeminiAnswer = { text: string; model: string; truncated: boolean }

/**
 * Asks Gemini, falling through busy, missing or slow models in order. A rejected key
 * (HTTP 400/401/403) stops at once: no other model would accept it either.
 */
export async function geminiGenerate(
  config: Pick<MediaConfig, 'googleApiKey' | 'googleModels' | 'timeoutMs'>,
  fetchFn: FetchFn,
  parts: GeminiPart[],
  options: { temperature: number; maxOutputTokens: number },
): Promise<GeminiAnswer> {
  const failures: string[] = []
  for (const model of config.googleModels) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
    try {
      const response = await fetchFn(url, {
        method: 'POST',
        headers: { 'x-goog-api-key': config.googleApiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: options }),
        signal: AbortSignal.timeout(config.timeoutMs),
      })
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        throw new Error(`Gemini HTTP ${response.status}`)
      }
      if (!response.ok) {
        failures.push(`${model}: HTTP ${response.status}`)
        continue
      }
      const body = (await response.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[]
      }
      const candidate = body.candidates?.[0]
      const text = (candidate?.content?.parts ?? [])
        .map((part) => part.text ?? '')
        .join('')
        .trim()
      if (text) {
        return { text, model, truncated: candidate?.finishReason === 'MAX_TOKENS' }
      }
      failures.push(`${model}: empty answer`)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Gemini HTTP')) {
        throw error
      }
      failures.push(`${model}: ${error instanceof Error ? error.name : 'error'}`)
    }
  }
  throw new Error(`No Gemini model answered (${failures.join('; ')})`)
}

/** Gemini reads an image or document inline and answers the prompt, falling through busy models. */
export async function describe(
  config: Pick<MediaConfig, 'googleApiKey' | 'googleModels' | 'timeoutMs'>,
  fetchFn: FetchFn,
  data: Buffer,
  mimetype: string,
  prompt: string,
): Promise<string> {
  const answer = await geminiGenerate(
    config,
    fetchFn,
    [{ inline_data: { mime_type: mimetype, data: data.toString('base64') } }, { text: prompt }],
    { temperature: 0.2, maxOutputTokens: 1_024 },
  )
  return answer.text
}
