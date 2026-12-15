import { serve } from '@hono/node-server'
import { createDb, migrateDb } from '@ws-agents/core/db'
import { loadRootEnv } from '@ws-agents/core/env'
import pino from 'pino'
import { createChat } from './agent/llm.ts'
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

if (!config.llm.apiKey) {
  logger.warn('LLM_API_KEY is empty: the assistant will send a holding reply instead of answering.')
}

logger.info(
  { voiceNotes: Boolean(config.media.deepgramApiKey), imagesAndDocuments: Boolean(config.media.googleApiKey) },
  'media reading',
)

const manager = new SessionManager({
  store: new Store(db),
  chat: createChat(config.llm),
  media: createMediaReader(config.media, logger.child({ module: 'media' })),
  sessionsDir: config.sessionsDir,
  logger,
  options: {
    publicAppUrl: config.publicAppUrl,
    historyLimit: config.historyLimit,
    ownerPauseMinutes: config.ownerPauseMinutes,
    debounceMs: config.debounceMs,
  },
})

const startedAt = Date.now()
const app = createApp({ manager, secret: config.secret, logger, startedAt })
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  logger.info({ port: info.port, host: config.host }, 'daemon listening')
})

const resumed = await manager.resume()
logger.info({ resumed }, 'sessions resumed')

let stopping = false
async function shutdown(signal: string): Promise<void> {
  if (stopping) {
    return
  }
  stopping = true
  logger.info({ signal }, 'shutting down')
  server.close()
  await manager.stopAll()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
