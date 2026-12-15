import { describe, expect, it } from 'vitest'
import {
  addDays,
  defaultWindows,
  describeInstant,
  isBookable,
  listSlots,
  localDate,
  weekdayOf,
  zonedToUtc,
} from '../src/booking.ts'

const BOGOTA = 'America/Bogota'
const NEW_YORK = 'America/New_York'

describe('zonedToUtc', () => {
  it('converts Bogotá wall time (UTC-5, no DST)', () => {
    expect(new Date(zonedToUtc('2026-12-16', 9 * 60, BOGOTA)).toISOString()).toBe('2026-12-16T14:00:00.000Z')
  })

  it('follows DST in New York', () => {
    expect(new Date(zonedToUtc('2026-01-15', 9 * 60, NEW_YORK)).toISOString()).toBe('2026-01-15T14:00:00.000Z')
    expect(new Date(zonedToUtc('2026-07-15', 9 * 60, NEW_YORK)).toISOString()).toBe('2026-07-15T13:00:00.000Z')
  })

  it('crosses midnight into the next UTC day', () => {
    expect(new Date(zonedToUtc('2026-12-16', 22 * 60, BOGOTA)).toISOString()).toBe('2026-12-17T03:00:00.000Z')
  })
})

describe('date helpers', () => {
  it('adds days across months and years', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02')
  })

  it('knows the weekday', () => {
    expect(weekdayOf('2026-12-15')).toBe(2)
  })

  it('reads the local date of an instant', () => {
    expect(localDate(Date.parse('2026-12-17T03:30:00Z'), BOGOTA)).toBe('2026-12-16')
  })

  it('describes an instant in Spanish', () => {
    expect(describeInstant(Date.parse('2026-12-16T15:30:00Z'), BOGOTA)).toBe('miércoles 16 de diciembre, 10:30')
  })
})

describe('listSlots', () => {
  const base = {
    windows: [{ weekday: 3, startMinute: 9 * 60, endMinute: 11 * 60 }],
    slotMinutes: 30,
    timeZone: BOGOTA,
    fromDate: '2026-12-16',
    days: 1,
    busy: [],
    now: Date.parse('2026-12-01T00:00:00Z'),
  }

  it('splits a window into slots', () => {
    const [day] = listSlots(base)
    expect(day?.slots.map((slot) => slot.label)).toEqual(['09:00', '09:30', '10:00', '10:30'])
  })

  it('removes busy slots, including partial overlaps', () => {
    const busy = [
      {
        startsAt: zonedToUtc('2026-12-16', 9 * 60 + 45, BOGOTA),
        endsAt: zonedToUtc('2026-12-16', 10 * 60 + 15, BOGOTA),
      },
    ]
    const [day] = listSlots({ ...base, busy })
    expect(day?.slots.map((slot) => slot.label)).toEqual(['09:00', '10:30'])
  })

  it('hides past slots and honours the lead time', () => {
    const now = zonedToUtc('2026-12-16', 9 * 60 + 10, BOGOTA)
    const [day] = listSlots({ ...base, now, minLeadMinutes: 30 })
    expect(day?.slots.map((slot) => slot.label)).toEqual(['10:00', '10:30'])
  })

  it('returns empty days on closed weekdays', () => {
    const days = listSlots({ ...base, days: 2 })
    expect(days[1]?.date).toBe('2026-12-17')
    expect(days[1]?.slots).toEqual([])
  })

  it('drops wall times skipped by a DST jump', () => {
    // 2026-03-08 New York jumps from 02:00 to 03:00.
    const [day] = listSlots({
      ...base,
      windows: [{ weekday: 0, startMinute: 60, endMinute: 4 * 60 }],
      slotMinutes: 60,
      timeZone: NEW_YORK,
      fromDate: '2026-03-08',
      now: Date.parse('2026-03-01T00:00:00Z'),
    })
    expect(day?.slots.map((slot) => slot.label)).toEqual(['01:00', '03:00'])
  })

  it('does not list a slot that does not fit before the window ends', () => {
    const [day] = listSlots({ ...base, slotMinutes: 45 })
    expect(day?.slots.map((slot) => slot.label)).toEqual(['09:00', '09:45'])
  })

  it('rejects absurd slot lengths', () => {
    expect(() => listSlots({ ...base, slotMinutes: 1 })).toThrow(/slotMinutes out of range/)
  })
})

describe('isBookable', () => {
  const query = {
    windows: defaultWindows(),
    slotMinutes: 30,
    timeZone: BOGOTA,
    busy: [],
    now: Date.parse('2026-12-01T00:00:00Z'),
  }

  it('accepts a listed slot', () => {
    expect(isBookable(query, zonedToUtc('2026-12-16', 9 * 60, BOGOTA))?.label).toBe('09:00')
  })

  it('rejects lunch time, misaligned times and Sundays', () => {
    expect(isBookable(query, zonedToUtc('2026-12-16', 13 * 60, BOGOTA))).toBeNull()
    expect(isBookable(query, zonedToUtc('2026-12-16', 9 * 60 + 10, BOGOTA))).toBeNull()
    expect(isBookable(query, zonedToUtc('2026-12-20', 9 * 60, BOGOTA))).toBeNull()
  })

  it('rejects a taken slot', () => {
    const startsAt = zonedToUtc('2026-12-16', 9 * 60, BOGOTA)
    expect(isBookable({ ...query, busy: [{ startsAt, endsAt: startsAt + 30 * 60_000 }] }, startsAt)).toBeNull()
  })
})
