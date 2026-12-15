import type { MediaConfig } from './agent/media.ts'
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
  media: MediaConfig
  /** Messages a customer sends within this window are answered together. */
  debounceMs: number
  /** Past messages sent to the model with each reply. */
  historyLimit: number
  /** When the owner writes in a chat from their phone, the assistant stays quiet this long. */
  ownerPauseMinutes: number
  /** Appointment reminders to customers; REMINDERS=off turns them off. */
  reminders: boolean
  /** Write again to customers who go quiet mid-sale (FOLLOW_UPS=off disables). */
  followUps: boolean
  /** Reading an owner's price list (PDF, Excel, photo) through the same OpenRouter key. */
  catalog: { fileModels: string[]; dailyPerKey: number }
}

function intFrom(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * Free OpenRouter models, best first. Checked on 2026-12-15 against shop questions: the
 * first one said "no tengo ese dato" instead of guessing, in under a second.
 */
export const DEFAULT_MODELS = [
  'nvidia/nemotron-3.5-super-vl:free',
  'google/gemma-4-31b-it:free',
  'z-ai/glm-5.3:free',
  'google/gemma-4-26b-a4b-it:free',
  'nvidia/nemotron-3.5-lightning:free',
] as const

/**
 * Free OpenRouter models that take PDFs and photos, for reading price lists. Checked on
 * 2026-12-15: nemotron-3.5-super-vl read a synthetic PDF menu exactly in about 6 s.
 */
export const DEFAULT_CATALOG_MODELS = [
  'nvidia/nemotron-3.5-super-vl:free',
  'google/gemma-4-31b-it:free',
  'google/gemma-4-26b-a4b-it:free',
] as const

/** Gemini models, fastest first. Checked on 2026-12-15: flash-lite answered in under 1.5 s. */
export const DEFAULT_GOOGLE_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3.5-flash-lite',
  'gemini-flash-latest',
] as const

function listFrom(value: string | undefined, fallback: readonly string[]): string[] {
  const listed = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return listed.length > 0 ? listed : [...fallback]
}

/** OpenRouter's router across its free models. */
export const FREE_ROUTER = 'openrouter/free'

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const secret = requireEnv('DAEMON_SECRET')
  if (secret.length < 32) {
    throw new Error('DAEMON_SECRET must be at least 32 characters.')
  }
  const listed = (env.LLM_MODELS ?? '')
    .split(',')
    .map((model) => model.trim())
    .filter(Boolean)
  const models = listed.length > 0 ? listed : [...DEFAULT_MODELS]
  // OpenRouter's own free router picks any free model that is up: the last resort.
  if (env.LLM_BASE_URL?.includes('openrouter.ai') !== false && !models.includes(FREE_ROUTER)) {
    models.push(FREE_ROUTER)
  }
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
      models,
      timeoutMs: intFrom(env.LLM_TIMEOUT_MS, 45_000),
    },
    media: {
      googleApiKey: env.GOOGLE_API_KEY ?? '',
      googleModels: listFrom(env.GOOGLE_MODELS, DEFAULT_GOOGLE_MODELS),
      deepgramApiKey: env.DEEPGRAM_API_KEY ?? '',
      perBusinessDaily: intFrom(env.MEDIA_DAILY_PER_BUSINESS, 30),
      totalDaily: intFrom(env.MEDIA_DAILY_TOTAL, 200),
      timeoutMs: 25_000,
    },
    debounceMs: intFrom(env.REPLY_DEBOUNCE_MS, 3_000),
    historyLimit: intFrom(env.HISTORY_LIMIT, 16),
    ownerPauseMinutes: intFrom(env.OWNER_PAUSE_MINUTES, 12 * 60),
    reminders: (env.REMINDERS ?? '').trim().toLowerCase() !== 'off',
    followUps: (env.FOLLOW_UPS ?? '').trim().toLowerCase() !== 'off',
    catalog: {
      fileModels: listFrom(env.CATALOG_MODELS, DEFAULT_CATALOG_MODELS),
      dailyPerKey: intFrom(env.CATALOG_DAILY_PER_OWNER, 10),
    },
  }
}
