import { describe, expect, it } from 'vitest'
import type { ChatFn } from '../src/agent/llm.ts'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DailyTokens } from '../src/agent/budget.ts'
import { LlmError, OPENAI_URL, createAssistantChat, createChat, stripThinking, withFallback } from '../src/agent/llm.ts'

const config = { baseUrl: 'https://llm.test/v1', apiKey: 'k', models: ['a:free', 'b:free', 'c:free'], timeoutMs: 1000 }

function reply(status: number, content?: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status })
}

describe('createChat', () => {
  it('falls through rate-limited and empty models', async () => {
    const asked: string[] = []
    const chat = createChat(config, async (_url, init) => {
      const model = JSON.parse(String(init?.body)).model as string
      asked.push(model)
      return model === 'a:free' ? reply(429) : model === 'b:free' ? reply(200, '  ') : reply(200, 'hola')
    })
    await expect(chat([{ role: 'user', content: 'x' }])).resolves.toEqual({ text: 'hola', model: 'c:free' })
    expect(asked).toEqual(['a:free', 'b:free', 'c:free'])
  })

  it('skips a rate-limited model for a while, then tries it again', async () => {
    let clock = 0
    const asked: string[] = []
    const chat = createChat(
      config,
      async (_url, init) => {
        const model = JSON.parse(String(init?.body)).model as string
        asked.push(model)
        return model === 'a:free' && clock === 0 ? reply(429) : reply(200, `de ${model}`)
      },
      () => clock,
    )
    await expect(chat([])).resolves.toMatchObject({ model: 'b:free' })
    await expect(chat([])).resolves.toMatchObject({ model: 'b:free' })
    clock = 3 * 60_000
    await expect(chat([])).resolves.toMatchObject({ model: 'a:free' })
    expect(asked).toEqual(['a:free', 'b:free', 'b:free', 'a:free'])
  })

  it('still tries resting models when every model is resting', async () => {
    const asked: string[] = []
    const chat = createChat(
      { ...config, models: ['a:free'] },
      async () => {
        asked.push('a')
        return asked.length === 1 ? reply(429) : reply(200, 'ok')
      },
      () => 0,
    )
    await expect(chat([])).rejects.toBeInstanceOf(LlmError)
    await expect(chat([])).resolves.toMatchObject({ text: 'ok' })
  })

  it('turns reasoning off on OpenRouter, and back on for models that require it', async () => {
    const bodies: { model: string; reasoning?: unknown; max_tokens: number }[] = []
    const chat = createChat(
      { ...config, baseUrl: 'https://openrouter.ai/api/v1', models: ['r:free'] },
      async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        bodies.push(body)
        return body.reasoning
          ? new Response('{"error":{"message":"Reasoning is mandatory for this endpoint and cannot be disabled."}}', {
              status: 400,
            })
          : reply(200, 'ok')
      },
    )
    await expect(chat([])).resolves.toMatchObject({ text: 'ok' })
    await expect(chat([])).resolves.toMatchObject({ text: 'ok' })
    // Second call goes straight to the reasoning request.
    expect(bodies.map((body) => [body.reasoning !== undefined, body.max_tokens])).toEqual([
      [true, 800],
      [false, 2000],
      [false, 2000],
    ])
  })

  it('stops at a bad key instead of trying every model', async () => {
    let calls = 0
    const chat = createChat(config, async () => {
      calls += 1
      return reply(401)
    })
    await expect(chat([])).rejects.toBeInstanceOf(LlmError)
    expect(calls).toBe(1)
  })

  it('requires an API key', async () => {
    await expect(createChat({ ...config, apiKey: '' })([])).rejects.toThrow('LLM_API_KEY')
  })

  it('removes leaked reasoning', () => {
    expect(stripThinking('<think>plan</think> Hola')).toBe('Hola')
  })
})

const answer =
  (model: string): ChatFn =>
  async () => ({ text: 'hola', model })
const down: ChatFn = async () => {
  throw new LlmError('No model answered (a: HTTP 429)', ['a: HTTP 429'])
}

describe('withFallback', () => {
  it('answers with the second provider when every model of the first is down', async () => {
    await expect(withFallback(down, answer('gemini'))([])).resolves.toEqual({ text: 'hola', model: 'gemini' })
  })

  it('keeps the first provider when it answers, and fails with every attempt listed', async () => {
    await expect(withFallback(answer('openrouter'), answer('gemini'))([])).resolves.toMatchObject({
      model: 'openrouter',
    })
    await expect(withFallback(down, down)([])).rejects.toMatchObject({ attempts: ['a: HTTP 429', 'a: HTTP 429'] })
  })

  it('is the first provider alone without a second one', () => {
    expect(withFallback(down, null)).toBe(down)
  })
})

function said(text: string, tokens: number): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }], usage: { total_tokens: tokens } }), {
    status: 200,
  })
}

const NOON = () => Date.UTC(2026, 11, 15, 12)

describe('OpenAI first, within a daily budget', () => {
  it('asks OpenAI without temperature and without reasoning tokens', async () => {
    const bodies: Record<string, unknown>[] = []
    const chat = createChat({ ...config, baseUrl: OPENAI_URL, models: ['gpt-5.4-mini'] }, async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return said('hola', 10)
    })
    await chat([{ role: 'user', content: 'x' }])
    expect(bodies[0]).toEqual({
      model: 'gpt-5.4-mini',
      messages: [{ role: 'user', content: 'x' }],
      max_completion_tokens: 800,
      reasoning_effort: 'none',
    })
  })

  it('goes OpenAI, then OpenRouter, then Gemini, and leaves OpenAI once the day is spent', async () => {
    let clock = Date.UTC(2026, 11, 15, 12)
    const budget = new DailyTokens(1_000, null, () => clock)
    const hosts: string[] = []
    let routerUp = true
    const fetchFn: typeof fetch = async (url) => {
      const host = new URL(String(url)).host
      hosts.push(host)
      if (host === 'api.openai.com') return said('de OpenAI', 600)
      if (host === 'openrouter.ai') return routerUp ? said('de OpenRouter', 1) : reply(429)
      return said('de Gemini', 1)
    }
    const chat = createAssistantChat(
      { ...config, baseUrl: 'https://openrouter.ai/api/v1', models: ['a:free'] },
      { apiKey: 'g', models: ['gemini-flash-lite-latest'] },
      fetchFn,
      { apiKey: 'o', models: ['gpt-5.4-mini'], budget },
    )
    await expect(chat([])).resolves.toMatchObject({ text: 'de OpenAI' })
    await expect(chat([])).resolves.toMatchObject({ text: 'de OpenAI' })
    // 1,200 tokens used of 1,000: OpenAI is not asked again today.
    await expect(chat([])).resolves.toMatchObject({ text: 'de OpenRouter' })
    routerUp = false
    await expect(chat([])).resolves.toMatchObject({ text: 'de Gemini' })
    expect(hosts.filter((host) => host === 'api.openai.com')).toHaveLength(2)
    // A new UTC day starts the budget again.
    clock += 24 * 3_600_000
    await expect(chat([])).resolves.toMatchObject({ text: 'de OpenAI' })
  })

  it('keeps the count across restarts', () => {
    const file = `${mkdtempSync(`${tmpdir()}/tokens-`)}/openai.json`
    new DailyTokens(1_000, file, NOON).add(900)
    const again = new DailyTokens(1_000, file, NOON)
    expect(again.used).toBe(900)
    again.add(200)
    expect(again.available()).toBe(false)
  })
})
