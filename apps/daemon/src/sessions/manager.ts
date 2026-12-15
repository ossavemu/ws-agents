import { mkdir } from 'node:fs/promises'
import type { SessionState, SimulateRequest, SimulateResponse } from '@ws-agents/core/daemon-api'
import type { Logger } from 'pino'
import { Agent } from '../agent/agent.ts'
import type { AgentOptions } from '../agent/agent.ts'
import type { ChatFn } from '../agent/llm.ts'
import type { MediaReader } from '../agent/media.ts'
import { runTurn } from '../agent/turn.ts'
import type { Store } from '../store.ts'
import { WaSession } from './session.ts'

type Listener = (state: SessionState) => void

/** Every business's WhatsApp session lives in this one process. */
export class SessionManager {
  readonly #sessions = new Map<string, WaSession>()
  readonly #listeners = new Map<string, Set<Listener>>()
  readonly #store: Store
  readonly #chat: ChatFn
  readonly #media: MediaReader | undefined
  readonly #options: AgentOptions
  readonly #sessionsDir: string
  readonly #logger: Logger

  constructor(input: {
    store: Store
    chat: ChatFn
    media?: MediaReader
    options: AgentOptions
    sessionsDir: string
    logger: Logger
  }) {
    this.#store = input.store
    this.#chat = input.chat
    this.#media = input.media
    this.#options = input.options
    this.#sessionsDir = input.sessionsDir
    this.#logger = input.logger
  }

  /** Reconnect the businesses that were linked before the daemon stopped. */
  async resume(): Promise<number> {
    await mkdir(this.#sessionsDir, { recursive: true })
    const ids = await this.#store.linkedBusinessIds()
    for (const id of ids) {
      await this.start(id).catch((error: unknown) =>
        this.#logger.error({ err: error, businessId: id }, 'resume failed'),
      )
    }
    return ids.length
  }

  async start(businessId: string): Promise<SessionState> {
    const business = await this.#store.business(businessId)
    if (!business) {
      throw new NotFoundError(`business ${businessId} not found`)
    }
    const session = this.#get(businessId)
    await session.start()
    return session.state
  }

  state(businessId: string): SessionState | undefined {
    return this.#sessions.get(businessId)?.state
  }

  async pairingCode(businessId: string, phone: string): Promise<string> {
    await this.start(businessId)
    return this.#get(businessId).requestPairingCode(phone)
  }

  async logout(businessId: string): Promise<void> {
    const session = this.#sessions.get(businessId)
    if (session) {
      await session.logout()
      this.#sessions.delete(businessId)
    } else {
      await this.#store.saveSession(businessId, 'logged_out', '', '')
    }
  }

  async send(businessId: string, jid: string, text: string): Promise<string | undefined> {
    const session = this.#sessions.get(businessId)
    if (!session) {
      throw new NotFoundError('session not started')
    }
    return session.sendText(jid, text)
  }

  /** One assistant turn with the real prompt and model, but no WhatsApp and no writes. */
  async simulate(businessId: string, request: SimulateRequest, now = Date.now()): Promise<SimulateResponse> {
    const business = await this.#store.business(businessId)
    if (!business) {
      throw new NotFoundError(`business ${businessId} not found`)
    }
    const notes: string[] = []
    const result = await runTurn(
      { chat: this.#chat, store: this.#store, publicAppUrl: this.#options.publicAppUrl },
      {
        business,
        customer: { id: 'simulator', phone: '', name: request.customerName ?? '' },
        history: request.history.slice(-this.#options.historyLimit),
        incoming: request.text,
        now,
      },
      {
        book: async ({ startsAt, name }) => {
          if (!(await this.#store.checkSlot(business, startsAt, now))) {
            return { ok: false }
          }
          notes.push(
            `En WhatsApp, esta cita quedaría en tu agenda a nombre de ${name} y te avisaríamos. En la prueba no se guarda.`,
          )
          return { ok: true, id: 'simulated' }
        },
        cancel: async () => {
          notes.push('En WhatsApp, aquí se cancelaría la próxima cita de este cliente.')
          return null
        },
        handoff: async () => {
          notes.push(
            business.ownerPhone
              ? 'En WhatsApp, aquí te avisaríamos a tu número personal y el asistente dejaría de responder en ese chat.'
              : 'En WhatsApp, el asistente dejaría de responder en ese chat. Agrega tu número personal en Asistente para recibir el aviso.',
          )
        },
      },
    )
    return { reply: result.text, model: result.model, notes }
  }

  subscribe(businessId: string, listener: Listener): () => void {
    let set = this.#listeners.get(businessId)
    if (!set) {
      set = new Set()
      this.#listeners.set(businessId, set)
    }
    set.add(listener)
    return () => set.delete(listener)
  }

  stats(): { sessions: number; open: number } {
    let open = 0
    for (const session of this.#sessions.values()) {
      if (session.state.status === 'open') {
        open += 1
      }
    }
    return { sessions: this.#sessions.size, open }
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.#sessions.values()].map((session) => session.stop()))
    this.#sessions.clear()
  }

  #get(businessId: string): WaSession {
    const existing = this.#sessions.get(businessId)
    if (existing) {
      return existing
    }
    const session = new WaSession({
      businessId,
      sessionsDir: this.#sessionsDir,
      logger: this.#logger,
      events: { onState: (state) => this.#onState(state) },
    })
    session.attachAgent(
      new Agent({
        businessId,
        store: this.#store,
        chat: this.#chat,
        media: this.#media,
        outbox: session,
        options: this.#options,
        logger: this.#logger.child({ businessId }),
      }),
    )
    this.#sessions.set(businessId, session)
    return session
  }

  #onState(state: SessionState): void {
    // QR codes rotate every ~20 s; only durable states go to the database.
    if (state.status !== 'qr') {
      void this.#store
        .saveSession(state.businessId, state.status, state.phone, state.lastError)
        .catch((error: unknown) => this.#logger.error({ err: error }, 'could not save session state'))
    }
    for (const listener of this.#listeners.get(state.businessId) ?? []) {
      listener(state)
    }
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NotFoundError'
  }
}
