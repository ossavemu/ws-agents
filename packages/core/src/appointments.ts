import { and, asc, eq, gte, or } from 'drizzle-orm'
import type { Day, SlotQuery } from './booking.ts'
import { isBookable, listSlots, localDate } from './booking.ts'
import type { Db } from './db.ts'
import { newId } from './db.ts'
import type { Appointment, Business } from './schema.ts'
import { appointments, availability, contacts } from './schema.ts'

/** Bookings must start at least this far in the future, so the shop has time to see them. */
export const MIN_LEAD_MINUTES = 60

/** Weekly hours and current bookings of a business, ready for the slot functions. */
export async function slotQuery(
  db: Db,
  business: Business,
  now: number,
): Promise<Omit<SlotQuery, 'fromDate' | 'days'>> {
  const [windows, busy] = await Promise.all([
    db.select().from(availability).where(eq(availability.businessId, business.id)),
    db
      .select({ startsAt: appointments.startsAt, endsAt: appointments.endsAt })
      .from(appointments)
      .where(
        and(eq(appointments.businessId, business.id), eq(appointments.status, 'booked'), gte(appointments.endsAt, now)),
      ),
  ])
  return {
    windows,
    busy,
    slotMinutes: business.slotMinutes,
    timeZone: business.timezone,
    now,
    minLeadMinutes: MIN_LEAD_MINUTES,
  }
}

/** Free slots for the next `days` days, starting today in the business's time zone. */
export async function freeSlots(db: Db, business: Business, now: number, days: number): Promise<Day[]> {
  const query = await slotQuery(db, business, now)
  return listSlots({ ...query, fromDate: localDate(now, business.timezone), days })
}

export type BookingInput = {
  business: Business
  startsAt: number
  customerName: string
  customerPhone: string
  contactId: string | null
  note: string
  source: Appointment['source']
  now: number
}

export type BookingResult = { ok: true; appointment: Appointment } | { ok: false; reason: 'unavailable' | 'disabled' }

/**
 * Book a slot after checking it against the weekly hours and current bookings. The partial
 * unique index on (business, start) settles races between two customers at the same moment.
 */
export async function bookSlot(db: Db, input: BookingInput): Promise<BookingResult> {
  if (!input.business.bookingEnabled) {
    return { ok: false, reason: 'disabled' }
  }
  const slot = isBookable(await slotQuery(db, input.business, input.now), input.startsAt)
  if (!slot) {
    return { ok: false, reason: 'unavailable' }
  }
  const appointment: Appointment = {
    id: newId(),
    businessId: input.business.id,
    contactId: input.contactId,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    startsAt: slot.startsAt,
    endsAt: slot.endsAt,
    status: 'booked',
    note: input.note,
    source: input.source,
    reminderStage: 0,
    confirmedAt: null,
    createdAt: input.now,
  }
  try {
    await db.insert(appointments).values(appointment)
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, reason: 'unavailable' }
    }
    throw error
  }
  return { ok: true, appointment }
}

/** The contact's future bookings, soonest first. Matches by contact or by phone. */
export async function upcomingFor(
  db: Db,
  businessId: string,
  contact: { id: string; phone: string },
  now: number,
): Promise<Appointment[]> {
  const who = contact.phone
    ? or(eq(appointments.contactId, contact.id), eq(appointments.customerPhone, contact.phone))
    : eq(appointments.contactId, contact.id)
  return db
    .select()
    .from(appointments)
    .where(
      and(
        eq(appointments.businessId, businessId),
        eq(appointments.status, 'booked'),
        gte(appointments.startsAt, now),
        who,
      ),
    )
    .orderBy(asc(appointments.startsAt))
}

export async function cancelAppointment(db: Db, businessId: string, id: string): Promise<boolean> {
  const rows = await db
    .update(appointments)
    .set({ status: 'cancelled' })
    .where(and(eq(appointments.id, id), eq(appointments.businessId, businessId), eq(appointments.status, 'booked')))
    .returning({ id: appointments.id })
  return rows.length > 0
}

/** Mark a booked appointment as confirmed by the customer; false if it is gone or cancelled. */
export async function confirmAppointment(db: Db, businessId: string, id: string, now: number): Promise<boolean> {
  const rows = await db
    .update(appointments)
    .set({ confirmedAt: now })
    .where(and(eq(appointments.id, id), eq(appointments.businessId, businessId), eq(appointments.status, 'booked')))
    .returning({ id: appointments.id })
  return rows.length > 0
}

/** Find the contact with this phone, or create one; the booking page and the agenda use it. */
export async function contactForPhone(
  db: Db,
  businessId: string,
  phone: string,
  name: string,
  jid: string,
  now: number,
): Promise<string> {
  const found = await db.query.contacts.findFirst({
    where: and(eq(contacts.businessId, businessId), eq(contacts.phone, phone)),
  })
  if (found) {
    if (!found.name && name) {
      await db.update(contacts).set({ name, updatedAt: now }).where(eq(contacts.id, found.id))
    }
    return found.id
  }
  const id = newId()
  await db.insert(contacts).values({ id, businessId, jid, phone, name, createdAt: now, updatedAt: now })
  return id
}

function isUniqueViolation(error: unknown): boolean {
  for (let current: unknown = error; current; current = (current as { cause?: unknown }).cause) {
    const text = `${(current as { code?: string }).code ?? ''} ${(current as { message?: string }).message ?? ''}`
    if (/UNIQUE constraint failed|SQLITE_CONSTRAINT/.test(text)) {
      return true
    }
  }
  return false
}
