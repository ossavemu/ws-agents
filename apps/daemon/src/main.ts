import { serve } from '@hono/node-server'
import { createDb, migrateDb } from '@ws-agents/core/db'
import { loadRootEnv } from '@ws-agents/core/env'
import pino from 'pino'
import { createCatalogReader } from './agent/catalog.ts'
import { DailyTokens } from './agent/budget.ts'
import { createAssistantChat } from './agent/llm.ts'
import { createMediaReader } from './agent/media.ts'
import { loadConfig } from './config.ts'
import { createApp } from './http/server.ts'
import { SessionManager } from './sessions/manager.ts'
import { Store } from './store.ts'

loadRootEnv()
const config = loadConfig()
const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' })

const db = createDb(config.databaseUrl, config.databaseAuthToken)
await migrateDb(db)

if (!config.llm.apiKey && !config.openai.apiKey && !config.media.googleApiKey) {
  logger.warn('No LLM key is set: the assistant will send a holding reply instead of answering.')
}
// One budget for every OpenAI call (chats and price lists): free daily tokens, never paid ones.
const openaiTokens = new DailyTokens(config.openai.dailyTokens, config.openai.usageFile)
const openai = { apiKey: config.openai.apiKey, models: config.openai.models, budget: openaiTokens }
logger.info(
  {
    openai: Boolean(config.openai.apiKey),
    openrouter: Boolean(config.llm.apiKey),
    gemini: Boolean(config.media.googleApiKey),
  },
  'assistant models',
)

logger.info(
  { voiceNotes: Boolean(config.media.deepgramApiKey), imagesAndDocuments: Boolean(config.media.googleApiKey) },
  'media reading',
)

const manager = new SessionManager({
  store: new Store(db),
  chat: createAssistantChat(
    config.llm,
    { apiKey: config.media.googleApiKey, models: config.media.googleModels },
    fetch,
    openai,
  ),
  media: createMediaReader(config.media, logger.child({ module: 'media' })),
  sessionsDir: config.sessionsDir,
  logger,
  options: {
    publicAppUrl: config.publicAppUrl,
    historyLimit: config.historyLimit,
    ownerPauseMinutes: config.ownerPauseMinutes,
    debounceMs: config.debounceMs,
    reminderGapMs: 1_500,
  },
})

const startedAt = Date.now()
const catalog = createCatalogReader(
  {
    ...config.llm,
    ...config.catalog,
    google: { apiKey: config.media.googleApiKey, models: config.media.googleModels },
    openai,
  },
  logger.child({ module: 'catalog' }),
)
const app = createApp({ manager, secret: config.secret, logger, startedAt, catalog })
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  logger.info({ port: info.port, host: config.host }, 'daemon listening')
})

const resumed = await manager.resume()
logger.info({ resumed }, 'sessions resumed')

// Appointment reminders and follow-ups: once a minute, never two rounds at the same time.
let reminding = false
const reminders =
  config.reminders || config.followUps
    ? setInterval(() => {
        if (reminding) {
          return
        }
        reminding = true
        void (async () => {
          if (config.reminders) {
            await manager.remindDue().catch((error: unknown) => logger.error({ err: error }, 'reminder round failed'))
          }
          if (config.followUps) {
            await manager
              .followUpDue()
              .catch((error: unknown) => logger.error({ err: error }, 'follow-up round failed'))
          }
        })().finally(() => {
          reminding = false
        })
      }, 60_000)
    : undefined
logger.info({ reminders: config.reminders, followUps: config.followUps }, 'appointment reminders and follow-ups')

let stopping = false
async function shutdown(signal: string): Promise<void> {
  if (stopping) {
    return
  }
  stopping = true
  logger.info({ signal }, 'shutting down')
  clearInterval(reminders)
  server.close()
  await manager.stopAll()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
