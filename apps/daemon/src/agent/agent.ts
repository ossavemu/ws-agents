import { describeInstant } from '@ws-agents/core/booking'
import { formatPhone, phoneToJid } from '@ws-agents/core/phone'
import type { Access } from '@ws-agents/core/access'
import { accessOf } from '@ws-agents/core/access'
import { reminderDue, reminderText, stageAfter } from '@ws-agents/core/reminders'
import type { Business, Contact } from '@ws-agents/core/schema'
import type { Logger } from 'pino'
import { decide } from '../guard/guard.ts'
import type { Store } from '../store.ts'
import { ChatDebouncer } from './debounce.ts'
import type { FollowUpStage } from './followup.ts'
import { followUpDue, followUpFallback, followUpInstruction } from './followup.ts'
import type { ChatFn } from './llm.ts'
import type { MediaReader } from './media.ts'
import type { Inbound } from './text.ts'
import { toWhatsApp } from './text.ts'
import { buildMessages } from './prompt.ts'
import type { Effects } from './turn.ts'
import { AGENDA_DAYS, runTurn, withoutInventedPrices } from './turn.ts'

/** The WhatsApp side the agent talks through; the session implements it. */
export type Outbox = {
  sendText(jid: string, text: string): Promise<string | undefined>
  setTyping(jid: string, typing: boolean): Promise<void>
  /** The linked WhatsApp's own number, or '' while it is not connected. */
  selfPhone(): string
}

export type AgentStore = Pick<
  Store,
  | 'business'
  | 'contact'
  | 'upsertContact'
  | 'pauseContact'
  | 'addMessage'
  | 'history'
  | 'freeSlots'
  | 'upcomingFor'
  | 'bookSlot'
  | 'cancelAppointment'
  | 'confirmAppointment'
  | 'remindable'
  | 'claimReminder'
  | 'nameContact'
  | 'recordGap'
  | 'followUpCandidates'
  | 'claimFollowUp'
  | 'activity'
  | 'cancellations'
  | 'franchise'
  | 'flagContact'
>

export type AgentOptions = {
  publicAppUrl: string
  historyLimit: number
  ownerPauseMinutes: number
  debounceMs: number
  /** Pause between two reminders of one business, so a busy morning does not look like a blast. */
  reminderGapMs?: number
}

export type InboundEvent = {
  jid: string
  phone: string
  pushName: string
  inbound: Inbound
  waId: string | null
  /** Fetches the file of a media message; the session provides it. */
  download?: () => Promise<Buffer>
}

export type OwnerEvent = { jid: string; phone: string; text: string; waId: string | null }

export const FALLBACK_REPLY = 'Gracias por escribirnos. En un momento te respondemos.'
const DAY = 86_400_000
const MEDIA_LABELS: Record<string, string> = {
  audio: '[El cliente envió una nota de voz]',
  image: '[El cliente envió una imagen]',
  video: '[El cliente envió un video]',
  document: '[El cliente envió un documento]',
  sticker: '[El cliente envió un sticker]',
}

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
  readonly #chats = new Map<string, { jid: string }>()
  readonly #lastFallback = new Map<string, number>()
  readonly #accessWarned = new Set<string>()
  readonly #media: MediaReader | undefined

  constructor(input: {
    businessId: string
    store: AgentStore
    chat: ChatFn
    outbox: Outbox
    options: AgentOptions
    logger: Logger
    media?: MediaReader
    now?: () => number
  }) {
    this.#businessId = input.businessId
    this.#store = input.store
    this.#chat = input.chat
    this.#outbox = input.outbox
    this.#options = input.options
    this.#logger = input.logger
    this.#now = input.now ?? Date.now
    this.#media = input.media
    this.#debouncer = new ChatDebouncer(input.options.debounceMs, (contactId, items) => this.#reply(contactId, items))
  }

  async onInbound(event: InboundEvent): Promise<void> {
    if (event.inbound.kind === 'ignored') {
      return
    }
    // The owner's personal number receives the shop's notices; their replies are not customer chats.
    const business = await this.#store.business(this.#businessId)
    if (business?.ownerPhone && event.phone === business.ownerPhone) {
      return
    }
    const contact = await this.#store.upsertContact(this.#businessId, event.jid, event.phone, event.pushName)
    // A blocked contact's messages are kept for the owner but cost nothing: no reading, no reply.
    const blocked = isBlocked(contact, this.#now())
    const body =
      event.inbound.kind === 'text'
        ? event.inbound.text
        : blocked
          ? labelFor(event.inbound)
          : await this.#readMedia(event.inbound, event.download)
    await this.#store.addMessage({
      businessId: this.#businessId,
      contactId: contact.id,
      direction: 'in',
      author: 'customer',
      body,
      waId: event.waId,
    })
    if (blocked) {
      return
    }
    this.#chats.set(contact.id, { jid: event.jid })
    this.#debouncer.push(contact.id, body)
  }

  /** Transcribe or describe a file when a reader is configured; otherwise a label the model understands. */
  async #readMedia(inbound: Extract<Inbound, { kind: 'media' }>, download?: () => Promise<Buffer>): Promise<string> {
    const read =
      this.#media && download
        ? await this.#media(this.#businessId, {
            kind: inbound.media,
            mimetype: inbound.mimetype,
            fileName: inbound.fileName,
            bytes: inbound.bytes,
            download,
          })
        : null
    return read ? [read, inbound.caption].filter(Boolean).join(' ') : labelFor(inbound)
  }

  /**
   * A message the owner typed on their phone (the session already filtered out the
   * daemon's own sends): record it and let the owner take over the chat.
   */
  async onOwnerMessage(event: OwnerEvent): Promise<void> {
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
    if (!contact || isPaused(contact, this.#now())) {
      return
    }
    const now = this.#now()
    if (isBlocked(contact, now)) {
      return
    }
    const franchise = business.franchiseId ? await this.#store.franchise(business.franchiseId) : null
    const access = accessOf(business, franchise, now)
    if (!access.canReply) {
      await this.#warnAccess(business, access)
      return
    }
    const decision = decide(
      {
        now,
        incoming: items,
        recent: await this.#store.activity(contactId, now - DAY),
        cancels: await this.#store.cancellations(contactId, now - 30 * DAY),
      },
      { shopName: business.name, previousFlag: contact.flag },
    )
    if (decision.action !== 'reply') {
      this.#logger.info(
        {
          businessId: this.#businessId,
          label: decision.label,
          action: decision.action,
          confidence: Number(decision.confidence.toFixed(3)),
          reasons: decision.reasons.map((reason) => reason.feature),
        },
        'decision model stepped in',
      )
      await this.#store.flagContact(contactId, decision.flag ?? '', decision.blockMs ? now + decision.blockMs : null)
      if (decision.reply) {
        await this.#deliver(chat.jid, contactId, decision.reply)
      }
      if (decision.action === 'handoff') {
        await this.#liveEffects(business, contact, items.join('\n'), now).handoff()
      }
      return
    }
    await this.#outbox.setTyping(chat.jid, true).catch(() => undefined)
    try {
      const recent = await this.#store.history(contactId, this.#options.historyLimit + items.length)
      const incoming = items.join('\n')
      let text: string
      try {
        const result = await runTurn(
          { chat: this.#chat, store: this.#store, publicAppUrl: this.#options.publicAppUrl },
          {
            business,
            customer: { id: contact.id, phone: contact.phone, name: contact.name || contact.pushName },
            history: dropTrailingCustomer(recent, items.length),
            incoming,
            now,
          },
          this.#liveEffects(business, contact, incoming, now),
        )
        text = result.text
        this.#logger.info(
          { businessId: this.#businessId, model: result.model, actions: result.actions.map((action) => action.kind) },
          'assistant replied',
        )
      } catch (error) {
        this.#logger.warn({ businessId: this.#businessId, err: error }, 'no model answered')
        const last = this.#lastFallback.get(contactId) ?? 0
        if (now - last < 30 * 60_000) {
          return
        }
        this.#lastFallback.set(contactId, now)
        text = FALLBACK_REPLY
      }
      if (text) {
        await this.#deliver(chat.jid, contactId, text)
      }
    } finally {
      await this.#outbox.setTyping(chat.jid, false).catch(() => undefined)
    }
  }

  /**
   * Send the appointment reminders that are due now. Each one is claimed in the database
   * before it goes out, so it is sent at most once. Returns how many were sent.
   */
  async remindDue(now: number): Promise<number> {
    const business = await this.#store.business(this.#businessId)
    if (!business || !business.botEnabled) {
      return 0
    }
    const franchise = business.franchiseId ? await this.#store.franchise(business.franchiseId) : null
    if (!accessOf(business, franchise, now).canReply) {
      return 0
    }
    let sent = 0
    for (const appointment of await this.#store.remindable(business.id, now)) {
      const kind = reminderDue(appointment, now)
      if (!kind || !appointment.customerPhone) {
        continue
      }
      if (!(await this.#store.claimReminder(appointment.id, appointment.reminderStage, stageAfter(kind)))) {
        continue
      }
      const known = appointment.contactId ? await this.#store.contact(appointment.contactId) : undefined
      const contact =
        known ??
        (await this.#store.upsertContact(
          business.id,
          phoneToJid(appointment.customerPhone),
          appointment.customerPhone,
          '',
        ))
      if (isBlocked(contact, now)) {
        continue
      }
      if (sent > 0 && this.#options.reminderGapMs) {
        await new Promise((resolve) => setTimeout(resolve, this.#options.reminderGapMs))
      }
      try {
        await this.#deliver(contact.jid, contact.id, reminderText(kind, appointment, business))
        sent += 1
      } catch (error) {
        this.#logger.warn({ businessId: business.id, err: error }, 'could not send a reminder')
      }
    }
    if (sent > 0) {
      this.#logger.info({ businessId: business.id, sent }, 'appointment reminders sent')
    }
    return sent
  }

  /**
   * Write again to customers who went quiet after the assistant asked for the next step:
   * at 5 minutes and at 2 hours. Each follow-up is claimed before it goes out, so it is sent
   * at most once. Returns how many were sent.
   */
  async followUpDue(now: number): Promise<number> {
    const business = await this.#store.business(this.#businessId)
    if (!business || !business.botEnabled) {
      return 0
    }
    const franchise = business.franchiseId ? await this.#store.franchise(business.franchiseId) : null
    if (!accessOf(business, franchise, now).canReply) {
      return 0
    }
    let sent = 0
    for (const candidate of await this.#store.followUpCandidates(business.id, now)) {
      const { contact } = candidate
      const stage = followUpDue({
        stage: contact.followUpStage,
        lastAuthor: candidate.lastAuthor,
        lastBody: candidate.lastBody,
        customerAt: candidate.customerAt,
        now,
        timeZone: business.timezone,
      })
      if (!stage || contact.phone === business.ownerPhone) {
        continue
      }
      // Booked during this chat: that is the close, nothing to follow up.
      const bookings = await this.#store.upcomingFor(business.id, contact, now)
      if (bookings.some((item) => item.createdAt >= candidate.customerAt - 60 * 60_000)) {
        continue
      }
      if (!(await this.#store.claimFollowUp(contact.id, contact.followUpStage, stage))) {
        continue
      }
      if (sent > 0 && this.#options.reminderGapMs) {
        await new Promise((resolve) => setTimeout(resolve, this.#options.reminderGapMs))
      }
      try {
        await this.#deliver(contact.jid, contact.id, await this.#followUpText(business, contact, stage, now))
        sent += 1
      } catch (error) {
        this.#logger.warn({ businessId: business.id, err: error }, 'could not send a follow-up')
      }
    }
    if (sent > 0) {
      this.#logger.info({ businessId: business.id, sent }, 'follow-ups sent')
    }
    return sent
  }

  async #followUpText(business: Business, contact: Contact, stage: FollowUpStage, now: number): Promise<string> {
    try {
      const messages = buildMessages({
        business,
        customerName: contact.name || contact.pushName,
        history: await this.#store.history(contact.id, this.#options.historyLimit),
        incoming: followUpInstruction(stage),
        now,
        bookingUrl: business.bookingEnabled ? `${this.#options.publicAppUrl}/r/${business.slug}` : null,
        upcoming: business.bookingEnabled ? await this.#store.freeSlots(business, now, AGENDA_DAYS) : [],
      })
      const { parsed } = await withoutInventedPrices(this.#chat, messages)
      const text = toWhatsApp(parsed.text)
      return parsed.actions.length === 0 && text ? text : followUpFallback(stage)
    } catch {
      return followUpFallback(stage)
    }
  }

  async #deliver(jid: string, contactId: string, text: string): Promise<void> {
    const waId = await this.#outbox.sendText(jid, text)
    await this.#store.addMessage({
      businessId: this.#businessId,
      contactId,
      direction: 'out',
      author: 'assistant',
      body: text,
      waId: waId ?? null,
    })
  }

  /** Tell the owner once why the assistant went quiet: the trial ended or the account is off. */
  async #warnAccess(business: Business, access: Access): Promise<void> {
    const key = `${business.id}:${access.state}:${business.trialEndsAt ?? ''}`
    if (this.#accessWarned.has(key)) {
      return
    }
    this.#accessWarned.add(key)
    this.#logger.warn({ businessId: business.id, state: access.state, source: access.source }, 'assistant is off')
    await this.#notifyOwner(
      business,
      access.state === 'expired'
        ? `⏳ Terminó tu prueba gratis de Clientfy. ${business.assistantName} ya no está respondiendo a tus clientes. Escríbenos para activar tu plan y que siga atendiendo.`
        : `⏸️ Tu cuenta de Clientfy está pausada, así que ${business.assistantName} no está respondiendo a tus clientes. ${access.source === 'franchise' ? 'Habla con quien te dio el servicio.' : 'Escríbenos para reactivarla.'}`,
    )
  }

  #liveEffects(business: Business, contact: Contact, incoming: string, now: number): Effects {
    const who = (name: string) => `${name}${contact.phone ? ` (${formatPhone(contact.phone)})` : ''}`
    return {
      book: async ({ startsAt, name }) => {
        const result = await this.#store.bookSlot({
          business,
          startsAt,
          customerName: name,
          customerPhone: contact.phone,
          contactId: contact.id,
          note: '',
          source: 'assistant',
          now,
        })
        if (!result.ok) {
          return { ok: false }
        }
        await this.#store.nameContact(contact.id, name)
        await this.#notifyOwner(
          business,
          `📅 Nueva cita por WhatsApp: ${who(name)}, ${describeInstant(startsAt, business.timezone)}.`,
        )
        return { ok: true, id: result.appointment.id }
      },
      cancel: async (exceptId) => {
        const mine = await this.#store.upcomingFor(business.id, contact, now)
        const target = mine.find((item) => item.id !== exceptId)
        if (!target || !(await this.#store.cancelAppointment(business.id, target.id))) {
          return null
        }
        const verb = exceptId ? 'cambió su cita: ya no va' : 'canceló su cita'
        await this.#notifyOwner(
          business,
          `❌ ${who(target.customerName)} ${verb} el ${describeInstant(target.startsAt, business.timezone)}.`,
        )
        return target.startsAt
      },
      confirm: async () => {
        const [next] = await this.#store.upcomingFor(business.id, contact, now)
        if (!next || !(await this.#store.confirmAppointment(business.id, next.id, now))) {
          return null
        }
        return next.startsAt
      },
      handoff: async () => {
        await this.#store.pauseContact(contact.id, now + this.#options.ownerPauseMinutes * 60_000)
        const name = contact.name || contact.pushName || 'Un cliente'
        await this.#notifyOwner(
          business,
          `🙋 ${who(name)} necesita hablar contigo. Su mensaje: «${incoming.slice(0, 300)}». El asistente no le responderá por ${Math.round(this.#options.ownerPauseMinutes / 60)} horas o hasta que lo reactives en Clientes.`,
        )
      },
      gap: async (topic) => {
        await this.#store.recordGap(business.id, topic, incoming, now)
      },
    }
  }

  async #notifyOwner(business: Business, text: string): Promise<void> {
    // Without a personal number the notice goes to the business's own chat ("Mensajes para
    // mí"), so the owner never misses a booking or a customer asking for them.
    const target = business.ownerPhone || this.#outbox.selfPhone()
    if (!target) {
      return
    }
    await this.#outbox
      .sendText(phoneToJid(target), text)
      .catch((error: unknown) => this.#logger.warn({ err: error }, 'could not notify the owner'))
  }

  stop(): void {
    this.#debouncer.clear()
  }
}

export function isBlocked(contact: Pick<Contact, 'blockedUntil'>, now: number): boolean {
  return contact.blockedUntil !== null && contact.blockedUntil > now
}

function labelFor(inbound: Extract<Inbound, { kind: 'media' }>): string {
  return [MEDIA_LABELS[inbound.media], inbound.caption].filter(Boolean).join(' ')
}

export function isPaused(contact: Pick<Contact, 'botPausedUntil'>, now: number): boolean {
  return contact.botPausedUntil !== null && contact.botPausedUntil > now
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
