import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bookSlot, cancelAppointment, contactForPhone, freeSlots, upcomingFor } from '../src/appointments.ts'
import { defaultWindows, zonedToUtc } from '../src/booking.ts'
import type { Db } from '../src/db.ts'
import { createDb, migrateDb } from '../src/db.ts'
import type { Business } from '../src/schema.ts'
import { availability, businesses } from '../src/schema.ts'

// Synthetic shop. Monday 2026-12-14, 08:00 in Mexico City, the default zone.
const NOW = zonedToUtc('2026-12-14', 8 * 60, 'America/Mexico_City')
const TEN = zonedToUtc('2026-12-14', 10 * 60, 'America/Mexico_City')
let dir: string
let db: Db
let business: Business

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'ws-agents-core-'))
  db = createDb(`file:${path.join(dir, 'test.db')}`)
  await migrateDb(db)
  await db.insert(businesses).values({ id: 'b1', ownerId: 'u1', name: 'Peluquería Sol', slug: 'peluqueria-sol' })
  await db
    .insert(availability)
    .values(defaultWindows().map((window, i) => ({ id: `w${i}`, businessId: 'b1', ...window })))
  business = (await db.query.businesses.findFirst())!
})

it('gives a new business the Mexico City time zone', () => {
  expect(business.timezone).toBe('America/Mexico_City')
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

const base = () => ({
  business,
  customerName: 'Ana Prueba',
  customerPhone: '570000000010',
  contactId: null,
  note: '',
  source: 'assistant' as const,
  now: NOW,
})

describe('bookSlot', () => {
  it('books a free slot and hides it from the free list', async () => {
    const result = await bookSlot(db, { ...base(), startsAt: TEN })
    expect(result.ok).toBe(true)
    const [today] = await freeSlots(db, business, NOW, 1)
    expect(today?.slots.map((slot) => slot.label)).not.toContain('10:00')
    expect(today?.slots.map((slot) => slot.label)).toContain('10:30')
  })

  it('refuses a slot that is already taken', async () => {
    await expect(bookSlot(db, { ...base(), startsAt: TEN })).resolves.toEqual({ ok: false, reason: 'unavailable' })
  })

  it('refuses a time outside the weekly hours or too soon', async () => {
    const lunch = zonedToUtc('2026-12-14', 13 * 60, 'America/Mexico_City')
    const tooSoon = zonedToUtc('2026-12-14', 8 * 60 + 30, 'America/Mexico_City')
    const offGrid = zonedToUtc('2026-12-14', 11 * 60 + 15, 'America/Mexico_City')
    for (const startsAt of [lunch, tooSoon, offGrid]) {
      await expect(bookSlot(db, { ...base(), startsAt })).resolves.toEqual({ ok: false, reason: 'unavailable' })
    }
  })

  it('refuses when the shop turned bookings off', async () => {
    const closed = { ...business, bookingEnabled: false }
    const result = await bookSlot(db, { ...base(), business: closed, startsAt: TEN + 3_600_000 })
    expect(result).toEqual({ ok: false, reason: 'disabled' })
  })
})

describe('upcomingFor and cancelAppointment', () => {
  it('finds the booking by phone and frees the slot on cancel', async () => {
    const [mine] = await upcomingFor(db, 'b1', { id: 'no-contact', phone: '570000000010' }, NOW)
    expect(mine?.startsAt).toBe(TEN)
    await expect(cancelAppointment(db, 'b1', mine!.id)).resolves.toBe(true)
    await expect(cancelAppointment(db, 'b1', mine!.id)).resolves.toBe(false)
    await expect(upcomingFor(db, 'b1', { id: 'no-contact', phone: '570000000010' }, NOW)).resolves.toEqual([])
    await expect(bookSlot(db, { ...base(), startsAt: TEN })).resolves.toMatchObject({ ok: true })
  })

  it('does not cancel another business’s booking', async () => {
    const [mine] = await upcomingFor(db, 'b1', { id: 'x', phone: '570000000010' }, NOW)
    await expect(cancelAppointment(db, 'other', mine!.id)).resolves.toBe(false)
  })
})

describe('contactForPhone', () => {
  it('reuses the contact for the same phone and fills a missing name', async () => {
    const first = await contactForPhone(db, 'b1', '570000000011', '', '570000000011@s.whatsapp.net', NOW)
    const second = await contactForPhone(db, 'b1', '570000000011', 'Luis Prueba', '570000000011@s.whatsapp.net', NOW)
    expect(second).toBe(first)
    const row = await db.query.contacts.findFirst({ where: (c, { eq }) => eq(c.id, first) })
    expect(row?.name).toBe('Luis Prueba')
  })
})
