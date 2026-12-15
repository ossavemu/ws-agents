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

/**
 * Chat completion against any OpenAI-compatible endpoint (OpenRouter, Gemini's OpenAI
 * endpoint, a local server). Falls through the configured models on 429, 5xx, timeouts
 * and empty answers, which free models produce often.
 */
export function createChat(config: LlmConfig, fetchFn: FetchFn = fetch): ChatFn {
  return async (messages) => {
    if (!config.apiKey) {
      throw new LlmError('LLM_API_KEY is not set', [])
    }
    const attempts: string[] = []
    for (const model of config.models) {
      try {
        const response = await fetchFn(`${config.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.apiKey}`,
            'content-type': 'application/json',
            'x-title': 'ws-agents',
          },
          body: JSON.stringify({ model, messages, temperature: 0.4, max_tokens: 600 }),
          signal: AbortSignal.timeout(config.timeoutMs),
        })
        if (!response.ok) {
          attempts.push(`${model}: HTTP ${response.status}`)
          if (response.status === 401 || response.status === 403) {
            break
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
        return { text: stripThinking(text), model }
      } catch (error) {
        attempts.push(`${model}: ${error instanceof Error ? error.name : 'error'}`)
      }
    }
    throw new LlmError(`No model answered (${attempts.join('; ')})`, attempts)
  }
}

/** Some reasoning models leak `<think>` blocks into the answer. */
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
}
