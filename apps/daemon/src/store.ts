import type { Day } from '@ws-agents/core/booking'
import { listSlots, localDate } from '@ws-agents/core/booking'
import type { Db } from '@ws-agents/core/db'
import { newId } from '@ws-agents/core/db'
import type { Business, Contact, WaStatus } from '@ws-agents/core/schema'
import { appointments, availability, businesses, contacts, messages, waSessions } from '@ws-agents/core/schema'
import { and, desc, eq, gte } from 'drizzle-orm'
import type { HistoryItem } from './agent/prompt.ts'

/** Everything the daemon reads or writes in Turso. */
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
      lastMessageAt: now,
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
  }

  /** The last `limit` messages of a chat, oldest first. */
  async history(contactId: string, limit: number): Promise<HistoryItem[]> {
    const rows = await this.#db
      .select({ author: messages.author, body: messages.body })
      .from(messages)
      .where(eq(messages.contactId, contactId))
      .orderBy(desc(messages.createdAt))
      .limit(limit)
    return rows.toReversed()
  }

  /** Free booking slots for the next `days` days, for the assistant's prompt. */
  async upcomingSlots(business: Business, now: number, days = 7): Promise<Day[]> {
    const windows = await this.#db.select().from(availability).where(eq(availability.businessId, business.id))
    const busy = await this.#db
      .select({ startsAt: appointments.startsAt, endsAt: appointments.endsAt })
      .from(appointments)
      .where(
        and(eq(appointments.businessId, business.id), eq(appointments.status, 'booked'), gte(appointments.endsAt, now)),
      )
    return listSlots({
      windows,
      slotMinutes: business.slotMinutes,
      timeZone: business.timezone,
      fromDate: localDate(now, business.timezone),
      days,
      busy,
      now,
      minLeadMinutes: 60,
    })
  }
}
