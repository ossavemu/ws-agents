import type { LlmConfig } from '../config.ts'

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

export type Completion = { text: string; model: string }

export type ChatFn = (messages: ChatMessage[]) => Promise<Completion>

export class LlmError extends Error {
  readonly attempts: string[]
  constructor(message: string, attempts: string[]) {
    super(message)
    this.name = 'LlmError'
    this.attempts = attempts
  }
}

type FetchFn = typeof fetch

/** How long a rate-limited or failing model is skipped. Free models recover within minutes. */
const REST_MS = 2 * 60_000

/**
 * Chat completion against any OpenAI-compatible endpoint (OpenRouter, Gemini's OpenAI
 * endpoint, a local server). Falls through the configured models on 429, 5xx, timeouts
 * and empty answers, which free models produce often.
 */
export function createChat(config: LlmConfig, fetchFn: FetchFn = fetch, now: () => number = Date.now): ChatFn {
  /** Models that were rate limited or failing, and until when to skip them. */
  const resting = new Map<string, number>()
  const rest = (model: string) => resting.set(model, now() + REST_MS)
  const openRouter = config.baseUrl.includes('openrouter.ai')
  /** Models that reject `reasoning: { enabled: false }`. */
  const mustReason = new Set<string>()
  return async (messages) => {
    if (!config.apiKey) {
      throw new LlmError('LLM_API_KEY is not set', [])
    }
    const attempts: string[] = []
    // Try rested models first, keeping the configured order; resting ones only as a last resort.
    const ready = config.models.filter((model) => (resting.get(model) ?? 0) <= now())
    const order = [...ready, ...config.models.filter((model) => !ready.includes(model))]
    for (const model of order) {
      try {
        const thinking = mustReason.has(model)
        const request = (reason: boolean) =>
          fetchFn(`${config.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${config.apiKey}`,
              'content-type': 'application/json',
              'x-title': 'ws-agents',
            },
            body: JSON.stringify({
              model,
              messages,
              temperature: 0.4,
              // Free reasoning models spend the token budget thinking and can return an empty
              // answer; a shop chat needs a quick short reply, so ask OpenRouter to skip it.
              // Some models refuse that; they get a bigger budget instead.
              max_tokens: reason ? 2_000 : 800,
              ...(openRouter && !reason ? { reasoning: { enabled: false } } : {}),
            }),
            signal: AbortSignal.timeout(config.timeoutMs),
          })
        let response = await request(thinking)
        if (!thinking && openRouter && response.status === 400) {
          const detail = await response.clone().text()
          if (/reasoning is mandatory/i.test(detail)) {
            mustReason.add(model)
            response = await request(true)
          }
        }
        if (!response.ok) {
          attempts.push(`${model}: HTTP ${response.status}`)
          if (response.status === 401 || response.status === 403) {
            break
          }
          if (response.status === 429 || response.status >= 500) {
            rest(model)
          }
          continue
        }
        const data = (await response.json()) as {
          choices?: { message?: { content?: string | null } }[]
        }
        const text = data.choices?.[0]?.message?.content?.trim() ?? ''
        if (!text) {
          attempts.push(`${model}: empty answer`)
          continue
        }
        resting.delete(model)
        return { text: stripThinking(text), model }
      } catch (error) {
        attempts.push(`${model}: ${error instanceof Error ? error.name : 'error'}`)
        rest(model)
      }
    }
    throw new LlmError(`No model answered (${attempts.join('; ')})`, attempts)
  }
}

/** Gemini's OpenAI-compatible endpoint, used when every OpenRouter model is down. */
export const GEMINI_OPENAI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai'

/**
 * The customer chat with a second provider behind the first: free OpenRouter models are
 * rate limited together (all of them answer 429 at once under load), and a customer left
 * without an answer is a lost sale.
 */
export function withFallback(first: ChatFn, second: ChatFn | null): ChatFn {
  if (!second) return first
  return async (messages) => {
    try {
      return await first(messages)
    } catch (error) {
      if (!(error instanceof LlmError)) throw error
      try {
        return await second(messages)
      } catch (fallbackError) {
        const more = fallbackError instanceof LlmError ? fallbackError.attempts : [String(fallbackError)]
        throw new LlmError(`No model answered (${[...error.attempts, ...more].join('; ')})`, [
          ...error.attempts,
          ...more,
        ])
      }
    }
  }
}

/** The assistant's chat: OpenRouter first, then Gemini when GOOGLE_API_KEY is set. */
export function createAssistantChat(
  llm: LlmConfig,
  google: { apiKey: string; models: string[] },
  fetchFn: FetchFn = fetch,
): ChatFn {
  const gemini = google.apiKey
    ? createChat(
        { baseUrl: GEMINI_OPENAI_URL, apiKey: google.apiKey, models: google.models, timeoutMs: llm.timeoutMs },
        fetchFn,
      )
    : null
  return withFallback(createChat(llm, fetchFn), gemini)
}

/** Some reasoning models leak `<think>` blocks into the answer. */
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
}
