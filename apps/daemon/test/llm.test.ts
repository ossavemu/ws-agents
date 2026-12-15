import { describe, expect, it } from 'vitest'
import { LlmError, createChat, stripThinking } from '../src/agent/llm.ts'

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
