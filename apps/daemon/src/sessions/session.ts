import { rm } from 'node:fs/promises'
import path from 'node:path'
import type { SessionState } from '@ws-agents/core/daemon-api'
import { digitsOnly, jidToPhone } from '@ws-agents/core/phone'
import type { WaStatus } from '@ws-agents/core/schema'
import {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  generateMessageIDV2,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  makeCacheableSignalKeyStore,
  makeWASocket,
  useSqliteAuthState,
} from 'baileys'
import type { WAMessage, WASocket } from 'baileys'
import type { Logger } from 'pino'
import type { Agent, Outbox } from '../agent/agent.ts'
import { readInbound } from '../agent/text.ts'

export type SessionEvents = {
  onState(state: SessionState): void
}

const FATAL = new Set<number>([
  DisconnectReason.loggedOut,
  DisconnectReason.forbidden,
  DisconnectReason.multideviceMismatch,
])
/** Messages older than this when they arrive are history, not something to answer. */
const LIVE_WINDOW_MS = 2 * 60_000
const OWN_IDS_LIMIT = 1_000

/** One business's WhatsApp connection. The manager keeps at most one per business. */
export class WaSession implements Outbox {
  readonly businessId: string
  readonly #sessionsDir: string
  readonly #logger: Logger
  readonly #events: SessionEvents
  #agent: Agent | undefined
  #sock: WASocket | undefined
  #closeAuth: (() => void) | undefined
  #state: SessionState

  constructor(input: { businessId: string; sessionsDir: string; logger: Logger; events: SessionEvents }) {
    this.businessId = input.businessId
    this.#sessionsDir = input.sessionsDir
    this.#logger = input.logger.child({ businessId: input.businessId })
    this.#events = input.events
    this.#state = {
      businessId: input.businessId,
      status: 'idle',
      qr: null,
      phone: '',
      lastError: '',
      updatedAt: Date.now(),
    }
  }

  get state(): SessionState {
    return this.#state
  }

  get dbPath(): string {
    return path.join(this.#sessionsDir, `${this.businessId}.db`)
  }

  attachAgent(agent: Agent): void {
    this.#agent = agent
  }

  /** Open the socket. Paired sessions reconnect; new ones start emitting QR codes. Idempotent. */
  async start(): Promise<void> {
    if (this.#sock && this.#sock.getStatus() !== 'destroyed') {
      if (this.#sock.getStatus() === 'closed') {
        this.#set('connecting', { lastError: '' })
        this.#sock.connect().catch((error: unknown) => this.#onConnectError(error))
      }
      return
    }
    const { state, saveCreds, close } = await useSqliteAuthState({ dbPath: this.dbPath })
    this.#closeAuth = close
    const baileysLogger = this.#logger.child({ module: 'baileys' })
    baileysLogger.level = 'warn'
    const sock = makeWASocket({
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, baileysLogger) },
      logger: baileysLogger,
      browser: Browsers.macOS('Clientfy'),
      autoConnect: false,
      markOnlineOnConnect: false,
      // Keep Baileys' default history policy (everything but FULL): it carries the LID-to-phone
      // mappings sessions need. History arrives as messaging-history.set, which we ignore.
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
    })
    this.#sock = sock
    sock.ev.on('creds.update', saveCreds)
    sock.ev.on('connection.update', (update) => {
      if (update.qr) {
        this.#set('qr', { qr: update.qr, lastError: '' })
      }
      if (update.connection === 'connecting' && this.#state.status !== 'qr') {
        this.#set('connecting', {})
      }
      if (update.connection === 'open') {
        this.#set('open', { qr: null, phone: jidToPhone(sock.user?.id ?? ''), lastError: '' })
      }
      if (update.connection === 'close') {
        void this.#onClose(update.lastDisconnect?.error)
      }
    })
    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') {
        return
      }
      for (const message of messages) {
        void this.#route(message).catch((error: unknown) =>
          this.#logger.error({ err: error }, 'failed to handle message'),
        )
      }
    })
    this.#set('connecting', { lastError: '' })
    sock.connect().catch((error: unknown) => this.#onConnectError(error))
  }

  async #route(message: WAMessage): Promise<void> {
    const jid = message.key.remoteJid
    if (!jid || !this.#agent || isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)) {
      return
    }
    const sentAt = Number(message.messageTimestamp ?? 0) * 1000
    if (sentAt && Date.now() - sentAt > LIVE_WINDOW_MS) {
      return
    }
    const phone = jidToPhone(jid) || jidToPhone(message.key.remoteJidAlt ?? '')
    const inbound = readInbound(message.message)
    const waId = message.key.id ?? null
    if (message.key.fromMe) {
      // Our own sends, and notes the owner writes to themselves, are not owner replies.
      if ((waId && this.#ownIds.has(waId)) || (phone && phone === this.#state.phone)) {
        return
      }
      if (inbound.kind === 'text') {
        await this.#agent.onOwnerMessage({ jid, phone, text: inbound.text, waId })
      }
      return
    }
    const sock = this.#sock
    await this.#agent.onInbound({
      jid,
      phone,
      pushName: message.pushName ?? '',
      inbound,
      waId,
      download:
        inbound.kind === 'media' && sock
          ? () =>
              downloadMediaMessage(
                message,
                'buffer',
                {},
                { logger: this.#logger, reuploadRequest: sock.updateMediaMessage },
              )
          : undefined,
    })
  }

  async #onClose(error: Error | undefined): Promise<void> {
    const code = (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode
    // Baileys emits `close` first and decides to reconnect right after: wait for that decision.
    await new Promise((resolve) => setImmediate(resolve))
    const outcome = closeOutcome({
      code,
      socket: this.#sock?.getStatus(),
      showingQr: this.#state.status === 'qr',
      paired: Boolean(this.#sock?.authState.creds.me?.id),
    })
    if (outcome === 'logged_out') {
      this.#logger.warn({ code }, 'session ended by WhatsApp; pairing again is required')
      await this.#wipe()
      this.#set('logged_out', { qr: null, phone: '', lastError: `closed with status ${code}` })
    } else if (outcome === 'replaced') {
      this.#set('error', { qr: null, lastError: 'Another process opened this session (440).' })
    } else if (outcome === 'connecting') {
      this.#set('connecting', { qr: null })
    } else if (outcome === 'qr_expired') {
      this.#set('idle', { qr: null, lastError: 'qr_expired' })
    } else {
      this.#set('error', { lastError: `closed with status ${code ?? 'unknown'}` })
    }
  }

  #onConnectError(error: unknown): void {
    this.#logger.debug({ err: error }, 'connect() settled with an error')
  }

  /** An 8-character code the owner types in WhatsApp > Linked devices > Link with phone number. */
  async requestPairingCode(phone: string): Promise<string> {
    await this.start()
    const sock = this.#sock
    if (!sock) {
      throw new Error('socket not started')
    }
    if (sock.authState.creds.registered) {
      throw new Error('already linked')
    }
    // WhatsApp accepts the request only once the socket is waiting for a QR scan.
    await this.#waitFor((state) => state.status === 'qr', 20_000)
    return sock.requestPairingCode(digitsOnly(phone))
  }

  #waitFor(predicate: (state: SessionState) => boolean, timeoutMs: number): Promise<void> {
    if (predicate(this.#state)) {
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiters.delete(check)
        reject(new Error('timed out waiting for WhatsApp'))
      }, timeoutMs)
      const check = (state: SessionState) => {
        if (predicate(state)) {
          clearTimeout(timer)
          this.#waiters.delete(check)
          resolve()
        }
      }
      this.#waiters.add(check)
    })
  }

  readonly #waiters = new Set<(state: SessionState) => void>()

  /** Unlink this device from the owner's WhatsApp and delete the local keys. */
  async logout(): Promise<void> {
    const sock = this.#sock
    if (sock && sock.getStatus() === 'open') {
      await sock.logout().catch((error: unknown) => this.#logger.warn({ err: error }, 'logout request failed'))
    }
    await this.#wipe()
    this.#set('logged_out', { qr: null, phone: '', lastError: '' })
  }

  /** Close the connection but keep the keys, for shutdown. */
  async stop(): Promise<void> {
    const sock = this.#sock
    this.#sock = undefined
    if (sock) {
      await sock.destroy().catch(() => undefined)
    }
    this.#closeAuth?.()
    this.#closeAuth = undefined
  }

  async #wipe(): Promise<void> {
    await this.stop()
    for (const suffix of ['', '-wal', '-shm']) {
      await rm(`${this.dbPath}${suffix}`, { force: true })
    }
  }

  async sendText(jid: string, text: string): Promise<string | undefined> {
    const sock = this.#requireOpen()
    // Baileys echoes our own messages back through messages.upsert, sometimes before
    // sendMessage resolves. Choosing the ID up front lets #route recognise the echo, so
    // the daemon's sends are never mistaken for the owner typing (which pauses the bot).
    const messageId = generateMessageIDV2(sock.user?.id)
    this.#rememberOwn(messageId)
    const sent = await sock.sendMessage(jid, { text }, { messageId })
    return sent?.key.id ?? messageId
  }

  #rememberOwn(id: string): void {
    this.#ownIds.add(id)
    if (this.#ownIds.size > OWN_IDS_LIMIT) {
      const oldest = this.#ownIds.values().next().value
      if (oldest !== undefined) {
        this.#ownIds.delete(oldest)
      }
    }
  }

  /** IDs of messages this daemon sent, oldest first. */
  readonly #ownIds = new Set<string>()

  selfPhone(): string {
    return this.#state.status === 'open' ? (this.#state.phone ?? '') : ''
  }

  async setTyping(jid: string, typing: boolean): Promise<void> {
    const sock = this.#requireOpen()
    await sock.sendPresenceUpdate(typing ? 'composing' : 'paused', jid)
  }

  #requireOpen(): WASocket {
    if (!this.#sock || this.#state.status !== 'open') {
      throw new Error('WhatsApp is not connected for this business')
    }
    return this.#sock
  }

  #set(status: WaStatus, patch: Partial<Omit<SessionState, 'businessId' | 'status' | 'updatedAt'>>): void {
    this.#state = { ...this.#state, ...patch, status, updatedAt: Date.now() }
    if (status !== 'qr') {
      this.#state.qr = null
    }
    for (const waiter of this.#waiters) {
      waiter(this.#state)
    }
    this.#events.onState(this.#state)
  }
}

export type CloseOutcome = 'logged_out' | 'replaced' | 'connecting' | 'qr_expired' | 'error'

/**
 * What a closed connection means for the owner. Right after a QR is scanned WhatsApp closes
 * the connection with 515 (restart required) and the socket connects again on its own: that
 * is "linking", never an expired QR.
 */
export function closeOutcome(input: {
  code: number | undefined
  socket: string | undefined
  showingQr: boolean
  paired: boolean
}): CloseOutcome {
  if (input.code !== undefined && FATAL.has(input.code)) return 'logged_out'
  if (input.code === DisconnectReason.connectionReplaced) return 'replaced'
  if (input.code === DisconnectReason.restartRequired) return 'connecting'
  if (input.socket === 'reconnecting' || input.socket === 'connecting') return 'connecting'
  // Not paired and the QR codes ran out, or closed locally.
  if (input.showingQr || !input.paired) return 'qr_expired'
  return 'error'
}
