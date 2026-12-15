import type { Day } from '@ws-agents/core/booking'
import { zonedToUtc } from '@ws-agents/core/booking'
import { describe, expect, it } from 'vitest'
import { readDate, readName, readSlotRequest, readTime } from '../src/agent/request.ts'

const TZ = 'America/Mexico_City'
// Tuesday 15 December 2026, 11:00 in Mexico City.
const NOW = zonedToUtc('2026-12-15', 11 * 60, TZ)

function day(date: string, labels: string[]): Day {
  return {
    date,
    weekday: 0,
    slots: labels.map((label) => {
      const [hour, minute] = label.split(':').map(Number)
      const startsAt = zonedToUtc(date, hour! * 60 + minute!, TZ)
      return { startsAt, endsAt: startsAt + 3_600_000, label }
    }),
  }
}

const DAYS = [day('2026-12-15', ['16:00', '17:00']), day('2026-12-16', ['10:00', '11:00', '14:00', '16:00'])]

describe('readDate', () => {
  it('reads relative days, weekdays and dates, not "de la mañana"', () => {
    expect(readDate('hoy', NOW, TZ)).toBe('2026-12-15')
    expect(readDate('mañana temprano', NOW, TZ)).toBe('2026-12-16')
    expect(readDate('pasado mañana', NOW, TZ)).toBe('2026-12-17')
    expect(readDate('el jueves', NOW, TZ)).toBe('2026-12-17')
    expect(readDate('el miércoles 16 de diciembre', NOW, TZ)).toBe('2026-12-16')
    expect(readDate('el 3 de enero', NOW, TZ)).toBe('2027-01-03')
    expect(readDate('a las 10 de la mañana', NOW, TZ)).toBeNull()
  })
})

describe('readTime', () => {
  it('reads the hour a customer names, not dates or prices', () => {
    expect(readTime('a las 4 de la tarde')).toEqual({ hour: 4, minute: 0, meridiem: 'pm' })
    expect(readTime('mejor 10:30')).toEqual({ hour: 10, minute: 30, meridiem: null })
    expect(readTime('tipo 5pm')).toEqual({ hour: 5, minute: 0, meridiem: 'pm' })
    expect(readTime('al mediodía')).toEqual({ hour: 12, minute: 0, meridiem: 'pm' })
    expect(readTime('el 16 de diciembre')).toBeNull()
    expect(readTime('cuesta $250')).toBeNull()
  })
})

describe('readSlotRequest', () => {
  it('finds a free slot, taking the day from the chat before', () => {
    const request = readSlotRequest('a las 10 de la mañana', ['quiero un corte mañana'], DAYS, NOW, TZ)
    expect(request?.free?.label).toBe('10:00')
  })

  it('reads "a las 4" as 16:00 and offers the nearest free times for a taken hour', () => {
    expect(readSlotRequest('mañana a las 4', [], DAYS, NOW, TZ)?.free?.label).toBe('16:00')
    const taken = readSlotRequest('¿me agendas mañana a las 12?', [], DAYS, NOW, TZ)
    expect(taken).toMatchObject({ date: '2026-12-16', label: '12:00', free: null })
    expect(taken?.alternatives.map((slot) => slot.label)).toEqual(['11:00', '14:00'])
  })

  it('says nothing without a time or a day', () => {
    expect(readSlotRequest('quiero una cita', [], DAYS, NOW, TZ)).toBeNull()
    expect(readSlotRequest('a las 10', [], DAYS, NOW, TZ)).toBeNull()
  })
})

describe('readName', () => {
  it('reads a message that is only a name', () => {
    expect(readName('Me llamo rosa medina')).toBe('Rosa Medina')
    expect(readName('Rosa Medina.')).toBe('Rosa Medina')
    expect(readName('sí')).toBeNull()
    expect(readName('mejor a las 11')).toBeNull()
    expect(readName('Rosa, ¿y hay estacionamiento?')).toBeNull()
  })
})
