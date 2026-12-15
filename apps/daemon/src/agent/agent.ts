import type { Logger } from 'pino'
import type { Store } from '../store.ts'
import { ChatDebouncer } from './debounce.ts'
import type { ChatFn } from './llm.ts'
import { buildMessages } from './prompt.ts'
import type { Inbound } from './text.ts'
import { toWhatsApp } from './text.ts'

/** The WhatsApp side the agent talks through; the session implements it. */
export type Outbox = {
  sendText(jid: string, text: string): Promise<string | undefined>
  setTyping(jid: string, typing: boolean): Promise<void>
}

export type AgentStore = Pick<
  Store,
  'business' | 'contact' | 'upsertContact' | 'pauseContact' | 'addMessage' | 'history' | 'upcomingSlots'
>

export type AgentOptions = {
  publicAppUrl: string
  historyLimit: number
  ownerPauseMinutes: number
  debounceMs: number
}

export type InboundEvent = { jid: string; phone: string; pushName: string; inbound: Inbound; waId: string | null }

export type OwnerEvent = { jid: string; phone: string; text: string; waId: string | null }

const FALLBACK_REPLY = 'Gracias por escribirnos. En un momento te respondemos.'
const MEDIA_LABELS: Record<string, string> = {
  audio: '[El cliente envió una nota de voz]',
  image: '[El cliente envió una imagen]',
  video: '[El cliente envió un video]',
  document: '[El cliente envió un documento]',
  sticker: '[El cliente envió un sticker]',
}
const SENT_IDS_LIMIT = 500

/** One business's assistant: stores the conversation and answers customers. */
export class Agent {
  readonly #businessId: string
  readonly #store: AgentStore
  readonly #chat: ChatFn
  readonly #outbox: Outbox
  readonly #options: AgentOptions
  readonly #logger: Logger
  readonly #now: () => number
  readonly #debouncer: ChatDebouncer
  readonly #chats = new Map<string, { jid: string; name: string }>()
  /** IDs of messages this agent sent, to tell them apart from messages the owner types. */
  readonly #sentIds = new Set<string>()
  readonly #lastFallback = new Map<string, number>()

  constructor(input: {
    businessId: string
    store: AgentStore
    chat: ChatFn
    outbox: Outbox
    options: AgentOptions
    logger: Logger
    now?: () => number
  }) {
    this.#businessId = input.businessId
    this.#store = input.store
    this.#chat = input.chat
    this.#outbox = input.outbox
    this.#options = input.options
    this.#logger = input.logger
    this.#now = input.now ?? Date.now
    this.#debouncer = new ChatDebouncer(input.options.debounceMs, (contactId, items) => this.#reply(contactId, items))
  }

  async onInbound(event: InboundEvent): Promise<void> {
    if (event.inbound.kind === 'ignored') {
      return
    }
    const body =
      event.inbound.kind === 'text'
        ? event.inbound.text
        : [MEDIA_LABELS[event.inbound.media], event.inbound.caption].filter(Boolean).join(' ')
    const contact = await this.#store.upsertContact(this.#businessId, event.jid, event.phone, event.pushName)
    await this.#store.addMessage({
      businessId: this.#businessId,
      contactId: contact.id,
      direction: 'in',
      author: 'customer',
      body,
      waId: event.waId,
    })
    this.#chats.set(contact.id, { jid: event.jid, name: contact.name || contact.pushName })
    this.#debouncer.push(contact.id, body)
  }

  /** A message typed by the owner on their phone: record it and let the owner take over the chat. */
  async onOwnerMessage(event: OwnerEvent): Promise<void> {
    if (event.waId && this.#sentIds.has(event.waId)) {
      return
    }
    const contact = await this.#store.upsertContact(this.#businessId, event.jid, event.phone, '')
    await this.#store.addMessage({
      businessId: this.#businessId,
      contactId: contact.id,
      direction: 'out',
      author: 'owner',
      body: event.text,
      waId: event.waId,
    })
    await this.#store.pauseContact(contact.id, this.#now() + this.#options.ownerPauseMinutes * 60_000)
  }

  async #reply(contactId: string, items: string[]): Promise<void> {
    const chat = this.#chats.get(contactId)
    const business = await this.#store.business(this.#businessId)
    if (!chat || !business || !business.botEnabled) {
      return
    }
    // Re-read the contact: the owner may have taken over while we waited.
    const contact = await this.#store.contact(contactId)
    if (!contact || (contact.botPausedUntil && contact.botPausedUntil > this.#now())) {
      return
    }
    await this.#outbox.setTyping(chat.jid, true).catch(() => undefined)
    try {
      const recent = await this.#store.history(contactId, this.#options.historyLimit + items.length)
      const history = dropTrailingCustomer(recent, items.length)
      const now = this.#now()
      const upcoming = business.bookingEnabled ? await this.#store.upcomingSlots(business, now) : []
      const bookingUrl = business.bookingEnabled ? `${this.#options.publicAppUrl}/r/${business.slug}` : null
      let text: string
      try {
        const completion = await this.#chat(
          buildMessages({
            business,
            customerName: chat.name,
            history,
            incoming: items.join('\n'),
            now,
            bookingUrl,
            upcoming,
          }),
        )
        text = toWhatsApp(completion.text)
        this.#logger.info({ businessId: this.#businessId, model: completion.model }, 'assistant replied')
      } catch (error) {
        this.#logger.warn({ businessId: this.#businessId, err: error }, 'no model answered')
        const last = this.#lastFallback.get(contactId) ?? 0
        if (now - last < 30 * 60_000) {
          return
        }
        this.#lastFallback.set(contactId, now)
        text = FALLBACK_REPLY
      }
      const waId = await this.#outbox.sendText(chat.jid, text)
      this.#rememberSent(waId)
      await this.#store.addMessage({
        businessId: this.#businessId,
        contactId,
        direction: 'out',
        author: 'assistant',
        body: text,
        waId: waId ?? null,
      })
    } finally {
      await this.#outbox.setTyping(chat.jid, false).catch(() => undefined)
    }
  }

  /** Record an ID the daemon sent on the owner's behalf (booking notices), so it does not pause the chat. */
  rememberSent(waId: string | undefined): void {
    this.#rememberSent(waId)
  }

  #rememberSent(waId: string | undefined): void {
    if (!waId) {
      return
    }
    this.#sentIds.add(waId)
    if (this.#sentIds.size > SENT_IDS_LIMIT) {
      const oldest = this.#sentIds.values().next().value
      if (oldest) {
        this.#sentIds.delete(oldest)
      }
    }
  }

  stop(): void {
    this.#debouncer.clear()
  }
}

/** History ends with the messages being answered; remove them so they go in as one turn. */
export function dropTrailingCustomer<T extends { author: string }>(items: T[], count: number): T[] {
  const result = [...items]
  let removed = 0
  while (removed < count && result.at(-1)?.author === 'customer') {
    result.pop()
    removed += 1
  }
  return result
}
