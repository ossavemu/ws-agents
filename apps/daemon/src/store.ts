import type { BookingInput, BookingResult } from '@ws-agents/core/appointments'
import {
  bookSlot,
  cancelAppointment,
  confirmAppointment,
  freeSlots,
  slotQuery,
  upcomingFor,
} from '@ws-agents/core/appointments'
import type { Day } from '@ws-agents/core/booking'
import { isBookable } from '@ws-agents/core/booking'
import type { Db } from '@ws-agents/core/db'
import { newId } from '@ws-agents/core/db'
import { gapKey } from '@ws-agents/core/coach'
import type { Appointment, Business, Contact, Franchise, KnowledgeGap, WaStatus } from '@ws-agents/core/schema'
import {
  appointments,
  businesses,
  contacts,
  franchises,
  knowledgeGaps,
  messages,
  waSessions,
} from '@ws-agents/core/schema'
import { DAY_BEFORE, TOO_LATE } from '@ws-agents/core/reminders'
import { and, asc, count, desc, eq, gte, lt, lte, sql } from 'drizzle-orm'
import type { HistoryItem } from './agent/prompt.ts'
import type { Activity } from './guard/features.ts'

/** Everything the daemon reads or writes in Turso. */
export type FollowUpCandidate = {
  contact: Contact
  lastAuthor: 'customer' | 'assistant' | 'owner'
  lastBody: string
  /** When the customer last wrote. */
  customerAt: number
}

export class Store {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async business(id: string): Promise<Business | undefined> {
    return this.#db.query.businesses.findFirst({ where: eq(businesses.id, id) })
  }

  /** Businesses whose WhatsApp was linked last time; the daemon reconnects them on boot. */
  async linkedBusinessIds(): Promise<string[]> {
    const rows = await this.#db
      .select({ id: waSessions.businessId, status: waSessions.status, phone: waSessions.phone })
      .from(waSessions)
    // A phone is recorded only once a session opened, so unpaired QR attempts are skipped.
    return rows.filter((row) => row.status !== 'logged_out' && row.phone !== '').map((row) => row.id)
  }

  async saveSession(businessId: string, status: WaStatus, phone: string, lastError: string): Promise<void> {
    const updatedAt = Date.now()
    await this.#db
      .insert(waSessions)
      .values({ businessId, status, phone, lastError, updatedAt })
      .onConflictDoUpdate({ target: waSessions.businessId, set: { status, phone, lastError, updatedAt } })
  }

  /**
   * Find or create the contact for a chat. WhatsApp may address the same person by phone
   * (`…@s.whatsapp.net`) or by LID (`…@lid`); when the phone is known we match on it too.
   */
  async upsertContact(businessId: string, jid: string, phone: string, pushName: string): Promise<Contact> {
    const now = Date.now()
    let found = await this.#db.query.contacts.findFirst({
      where: and(eq(contacts.businessId, businessId), eq(contacts.jid, jid)),
    })
    if (!found && phone) {
      found = await this.#db.query.contacts.findFirst({
        where: and(eq(contacts.businessId, businessId), eq(contacts.phone, phone)),
      })
    }
    if (found) {
      const patch = {
        jid,
        phone: found.phone || phone,
        pushName: pushName || found.pushName,
        lastMessageAt: now,
        updatedAt: now,
      }
      await this.#db.update(contacts).set(patch).where(eq(contacts.id, found.id))
      return { ...found, ...patch }
    }
    const created = {
      id: newId(),
      businessId,
      jid,
      phone,
      name: '',
      pushName,
      notes: '',
      botPausedUntil: null,
      blockedUntil: null,
      flag: '',
      lastMessageAt: now,
      followUpStage: 0,
      createdAt: now,
      updatedAt: now,
    }
    await this.#db.insert(contacts).values(created)
    return created
  }

  async contact(id: string): Promise<Contact | undefined> {
    return this.#db.query.contacts.findFirst({ where: eq(contacts.id, id) })
  }

  async pauseContact(contactId: string, until: number): Promise<void> {
    await this.#db
      .update(contacts)
      .set({ botPausedUntil: until, updatedAt: Date.now() })
      .where(eq(contacts.id, contactId))
  }

  async addMessage(input: {
    businessId: string
    contactId: string
    direction: 'in' | 'out'
    author: 'customer' | 'assistant' | 'owner'
    body: string
    waId: string | null
  }): Promise<void> {
    await this.#db.insert(messages).values({ id: newId(), createdAt: Date.now(), ...input })
    if (input.author === 'customer') {
      // The customer answered: follow-ups start over from the next silence.
      await this.#db
        .update(contacts)
        .set({ followUpStage: 0 })
        .where(and(eq(contacts.id, input.contactId), sql`${contacts.followUpStage} > 0`))
    }
  }

  /**
   * Chats that may need a follow-up: the customer wrote in the last day, fewer than two
   * follow-ups went out, and the chat is not paused or blocked. Each comes with its last
   * message and when the customer last wrote, for the agent to decide.
   */
  async followUpCandidates(businessId: string, now: number): Promise<FollowUpCandidate[]> {
    const rows = await this.#db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.businessId, businessId),
          lt(contacts.followUpStage, 2),
          sql`${contacts.jid} <> ''`,
          gte(contacts.lastMessageAt, now - 24 * 60 * 60_000),
          sql`(${contacts.botPausedUntil} is null or ${contacts.botPausedUntil} <= ${now})`,
          sql`(${contacts.blockedUntil} is null or ${contacts.blockedUntil} <= ${now})`,
        ),
      )
      .limit(100)
    const out: FollowUpCandidate[] = []
    for (const contact of rows) {
      const [last] = await this.#db
        .select({ author: messages.author, body: messages.body })
        .from(messages)
        .where(eq(messages.contactId, contact.id))
        .orderBy(desc(messages.createdAt), sql`rowid desc`)
        .limit(1)
      const [customer] = await this.#db
        .select({ at: messages.createdAt })
        .from(messages)
        .where(and(eq(messages.contactId, contact.id), eq(messages.author, 'customer')))
        .orderBy(desc(messages.createdAt))
        .limit(1)
      if (last && customer) {
        out.push({ contact, lastAuthor: last.author, lastBody: last.body, customerAt: customer.at })
      }
    }
    return out
  }

  /** Move a chat to the next follow-up stage; false if another round already did. */
  async claimFollowUp(contactId: string, from: number, to: number): Promise<boolean> {
    const claimed = await this.#db
      .update(contacts)
      .set({ followUpStage: to })
      .where(and(eq(contacts.id, contactId), eq(contacts.followUpStage, from)))
      .returning({ id: contacts.id })
    return claimed.length > 0
  }

  /** The last `limit` messages of a chat, oldest first. Insert order breaks ties within a millisecond. */
  async history(contactId: string, limit: number): Promise<HistoryItem[]> {
    const rows = await this.#db
      .select({ author: messages.author, body: messages.body })
      .from(messages)
      .where(eq(messages.contactId, contactId))
      .orderBy(desc(messages.createdAt), desc(sql`rowid`))
      .limit(limit)
    return rows.toReversed()
  }

  async freeSlots(business: Business, now: number, days: number): Promise<Day[]> {
    return freeSlots(this.#db, business, now, days)
  }

  async upcomingFor(businessId: string, customer: { id: string; phone: string }, now: number): Promise<Appointment[]> {
    return upcomingFor(this.#db, businessId, customer, now)
  }

  async bookSlot(input: BookingInput): Promise<BookingResult> {
    return bookSlot(this.#db, input)
  }

  async cancelAppointment(businessId: string, id: string): Promise<boolean> {
    return cancelAppointment(this.#db, businessId, id)
  }

  async confirmAppointment(businessId: string, id: string, now: number): Promise<boolean> {
    return confirmAppointment(this.#db, businessId, id, now)
  }

  /** Booked appointments that may need a reminder soon: within the next day, not all sent. */
  async remindable(businessId: string, now: number): Promise<Appointment[]> {
    return this.#db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.businessId, businessId),
          eq(appointments.status, 'booked'),
          gte(appointments.startsAt, now + TOO_LATE),
          lte(appointments.startsAt, now + DAY_BEFORE),
          lt(appointments.reminderStage, 2),
        ),
      )
      .orderBy(asc(appointments.startsAt))
  }

  /**
   * Claim a reminder before sending it: moves the stage only if nobody did yet, so a
   * restart or a second tick cannot send the same reminder twice.
   */
  async claimReminder(id: string, from: number, to: number): Promise<boolean> {
    const rows = await this.#db
      .update(appointments)
      .set({ reminderStage: to })
      .where(and(eq(appointments.id, id), eq(appointments.reminderStage, from), eq(appointments.status, 'booked')))
      .returning({ id: appointments.id })
    return rows.length > 0
  }

  /** Whether a slot could be booked right now, without booking it (for the simulator). */
  async checkSlot(business: Business, startsAt: number, now: number): Promise<boolean> {
    return business.bookingEnabled && isBookable(await slotQuery(this.#db, business, now), startsAt) !== null
  }

  /** This contact's messages since `since`, oldest first, for the decision model. */
  async activity(contactId: string, since: number): Promise<Activity[]> {
    return this.#db
      .select({ at: messages.createdAt, author: messages.author, body: messages.body })
      .from(messages)
      .where(and(eq(messages.contactId, contactId), gte(messages.createdAt, since)))
      .orderBy(asc(messages.createdAt), asc(sql`rowid`))
  }

  async cancellations(contactId: string, since: number): Promise<number> {
    const [row] = await this.#db
      .select({ n: count() })
      .from(appointments)
      .where(
        and(
          eq(appointments.contactId, contactId),
          eq(appointments.status, 'cancelled'),
          gte(appointments.startsAt, since),
        ),
      )
    return row?.n ?? 0
  }

  async franchise(id: string): Promise<Franchise | undefined> {
    return this.#db.query.franchises.findFirst({ where: eq(franchises.id, id) })
  }

  /** Replies the assistant sent for this business since `since`, for usage numbers. */
  async repliesSince(businessId: string, since: number): Promise<number> {
    const [row] = await this.#db
      .select({ n: count() })
      .from(messages)
      .where(and(eq(messages.businessId, businessId), eq(messages.author, 'assistant'), gte(messages.createdAt, since)))
    return row?.n ?? 0
  }

  /** Record what the decision model saw; a `blockedUntil` in the future silences the contact, null lifts it. */
  async flagContact(contactId: string, flag: string, blockedUntil: number | null): Promise<void> {
    await this.#db.update(contacts).set({ flag, blockedUntil, updatedAt: Date.now() }).where(eq(contacts.id, contactId))
  }

  /** Keep the name a customer gave when booking, unless the owner already set one. */
  /** Count one more customer asking about a topic; a resolved topic opens again. */
  async recordGap(businessId: string, topic: string, question: string, now: number): Promise<void> {
    const key = gapKey(topic)
    if (!key) return
    const trimmed = question.trim().slice(0, 300)
    await this.#db
      .insert(knowledgeGaps)
      .values({
        id: newId(),
        businessId,
        topic: topic.slice(0, 80),
        key,
        question: trimmed,
        count: 1,
        lastAskedAt: now,
      })
      .onConflictDoUpdate({
        target: [knowledgeGaps.businessId, knowledgeGaps.key],
        set: {
          count: sql`${knowledgeGaps.count} + 1`,
          question: trimmed,
          lastAskedAt: now,
          resolvedAt: null,
        },
      })
  }

  /** Open topics, most asked first. */
  async openGaps(businessId: string, limit = 10): Promise<KnowledgeGap[]> {
    return this.#db
      .select()
      .from(knowledgeGaps)
      .where(and(eq(knowledgeGaps.businessId, businessId), sql`${knowledgeGaps.resolvedAt} is null`))
      .orderBy(desc(knowledgeGaps.count), desc(knowledgeGaps.lastAskedAt))
      .limit(limit)
  }

  async nameContact(contactId: string, name: string): Promise<void> {
    await this.#db
      .update(contacts)
      .set({ name, updatedAt: Date.now() })
      .where(and(eq(contacts.id, contactId), eq(contacts.name, '')))
  }
}
