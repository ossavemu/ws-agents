import { fromRoot, requireEnv } from '@ws-agents/core/env'

export type LlmConfig = {
  baseUrl: string
  apiKey: string
  /** Tried in order; the next one is used when a model is rate limited or fails. */
  models: string[]
  timeoutMs: number
}

export type Config = {
  port: number
  host: string
  secret: string
  sessionsDir: string
  databaseUrl: string
  databaseAuthToken: string | undefined
  publicAppUrl: string
  llm: LlmConfig
  /** Messages a customer sends within this window are answered together. */
  debounceMs: number
  /** Past messages sent to the model with each reply. */
  historyLimit: number
  /** When the owner writes in a chat from their phone, the assistant stays quiet this long. */
  ownerPauseMinutes: number
}

function intFrom(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const secret = requireEnv('DAEMON_SECRET')
  if (secret.length < 32) {
    throw new Error('DAEMON_SECRET must be at least 32 characters.')
  }
  const models = (env.LLM_MODELS ?? '')
    .split(',')
    .map((model) => model.trim())
    .filter(Boolean)
  return {
    port: intFrom(env.DAEMON_PORT, 4010),
    host: env.DAEMON_HOST ?? '127.0.0.1',
    secret,
    sessionsDir: fromRoot(env.SESSIONS_DIR ?? 'data/sessions'),
    databaseUrl: requireEnv('DATABASE_URL'),
    databaseAuthToken: env.DATABASE_AUTH_TOKEN || undefined,
    publicAppUrl: (env.PUBLIC_APP_URL ?? 'http://localhost:4321').replace(/\/$/, ''),
    llm: {
      baseUrl: (env.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
      apiKey: env.LLM_API_KEY ?? '',
      models: models.length > 0 ? models : ['z-ai/glm-5.3:free'],
      timeoutMs: intFrom(env.LLM_TIMEOUT_MS, 45_000),
    },
    debounceMs: intFrom(env.REPLY_DEBOUNCE_MS, 3_000),
    historyLimit: intFrom(env.HISTORY_LIMIT, 16),
    ownerPauseMinutes: intFrom(env.OWNER_PAUSE_MINUTES, 12 * 60),
  }
}
