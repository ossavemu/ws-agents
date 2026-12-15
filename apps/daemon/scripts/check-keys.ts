/**
 * Check the optional API keys with tiny synthetic requests. Prints only OK/FAIL and the
 * HTTP status, never the keys. Run with: pnpm --filter @ws-agents/daemon keys:check
 */
import { loadRootEnv } from '@ws-agents/core/env'
import { OPENAI_URL, createChat } from '../src/agent/llm.ts'
import { describe, transcribe } from '../src/agent/media.ts'
import { loadConfig } from '../src/config.ts'

const say = (line: string) => process.stdout.write(`${line}\n`)

loadRootEnv()
const config = loadConfig()

/** One second of a 440 Hz tone as 16-bit mono WAV: enough to prove the key works. */
function toneWav(): Buffer {
  const rate = 16_000
  const samples = rate
  const data = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i += 1) {
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8_000), i * 2)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

async function check(name: string, configured: boolean, run: () => Promise<string>): Promise<boolean> {
  if (!configured) {
    say(`- ${name}: not set (optional)`)
    return true
  }
  try {
    say(`- ${name}: OK, ${await run()}`)
    return true
  } catch (error) {
    say(`- ${name}: FAIL, ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

const results = [
  await check('OpenAI (OPENAI_API_KEY)', Boolean(config.openai.apiKey), async () => {
    const answer = await createChat({
      ...config.llm,
      baseUrl: OPENAI_URL,
      apiKey: config.openai.apiKey,
      models: config.openai.models,
    })([{ role: 'user', content: 'Responde solo: listo' }])
    return `answered with ${answer.model}`
  }),
  await check('OpenRouter (LLM_API_KEY)', Boolean(config.llm.apiKey), async () => {
    const answer = await createChat(config.llm)([{ role: 'user', content: 'Responde solo: listo' }])
    return `answered with ${answer.model}`
  }),
  await check('Google (GOOGLE_API_KEY)', Boolean(config.media.googleApiKey), async () => {
    const text = await describe(
      config.media,
      fetch,
      Buffer.from('Pedido: 2 panes integrales y 1 torta de chocolate.'),
      'text/plain',
      'Resume en una frase.',
    )
    return `Gemini read a test document (${text.length} chars)`
  }),
  await check('Deepgram (DEEPGRAM_API_KEY)', Boolean(config.media.deepgramApiKey), async () => {
    await transcribe(config.media, fetch, toneWav(), 'audio/wav')
    return 'transcribed a test tone'
  }),
]
process.exit(results.every(Boolean) ? 0 : 1)
