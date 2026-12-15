import type { Day } from '@ws-agents/core/booking'
import { zonedToUtc } from '@ws-agents/core/booking'
import { describe, expect, it } from 'vitest'
import {
  lastClause,
  nameIn,
  offeredSlots,
  readChoice,
  readDate,
  readDayRequest,
  readName,
  readSlotRequest,
  readTime,
} from '../src/agent/request.ts'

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

/** The hour a person means: "4" with no "de la mañana" is 16:00 (nobody books at 4 a.m.). */
function spoken(text: string): string | null {
  const said = readTime(text)
  if (!said) return null
  let hour = said.hour
  if (said.meridiem === 'pm' && hour < 12) hour += 12
  if (said.meridiem === null && hour < 8) hour += 12
  return `${String(hour).padStart(2, '0')}:${String(said.minute).padStart(2, '0')}`
}

// How customers in Mexico write days. Tuesday 15 December 2026.
const DATES: [string, string | null][] = [
  ['hoy', '2026-12-15'],
  ['ahorita', '2026-12-15'],
  ['al rato', '2026-12-15'],
  ['hoy en la tarde', '2026-12-15'],
  ['mañana', '2026-12-16'],
  ['manana', '2026-12-16'],
  ['mañana temprano', '2026-12-16'],
  ['mañana en la mañana', '2026-12-16'],
  ['pasado mañana', '2026-12-17'],
  ['pasado manana', '2026-12-17'],
  ['el miércoles', '2026-12-16'],
  ['el miercoles', '2026-12-16'],
  ['este viernes', '2026-12-18'],
  ['el viernes', '2026-12-18'],
  ['el sábado', '2026-12-19'],
  ['el sabado', '2026-12-19'],
  ['el domingo', '2026-12-20'],
  // Said on a Tuesday, "el martes" is next week's.
  ['el martes', '2026-12-22'],
  ['el próximo martes', '2026-12-22'],
  ['el lunes que viene', '2026-12-21'],
  ['el próximo lunes', '2026-12-21'],
  ['el 18', '2026-12-18'],
  ['el día 18', '2026-12-18'],
  ['18 de diciembre', '2026-12-18'],
  ['el 3 de enero', '2027-01-03'],
  ['18/12', '2026-12-18'],
  ['3/1/2027', '2027-01-03'],
  ['la próxima semana', null],
  ['a las 10 de la mañana', null],
  ['en la mañana', null],
  ['por la mañana', null],
  ['son 18 pesos', null],
  ['cuesta 250', null],
]

// How customers in Mexico write times.
const TIMES: [string, string | null][] = [
  ['a las 4', '16:00'],
  ['a las 4 de la tarde', '16:00'],
  ['4pm', '16:00'],
  ['4 pm', '16:00'],
  ['4:30', '16:30'],
  ['4:30pm', '16:30'],
  ['16:00', '16:00'],
  ['16 hrs', '16:00'],
  ['a las 16 hrs', '16:00'],
  ['4 y media', '16:30'],
  ['a las 4 y media', '16:30'],
  ['4 y cuarto', '16:15'],
  ['cuarto para las 5', '16:45'],
  ['como a las 5', '17:00'],
  ['tipo 5', '17:00'],
  ['a las 10', '10:00'],
  ['10 de la mañana', '10:00'],
  ['10am', '10:00'],
  ['10 a.m.', '10:00'],
  ['a las 9 y media', '09:30'],
  ['mediodía', '12:00'],
  ['a medio día', '12:00'],
  ['a las 12', '12:00'],
  ['a la 1', '13:00'],
  ['a la 1 de la tarde', '13:00'],
  ['7 de la noche', '19:00'],
  ['a las 8 de la noche', '20:00'],
  ['las 11:45', '11:45'],
  ['cuesta $250', null],
  ['son 10 conchas', null],
  ['el 16 de diciembre', null],
  ['quiero 3', null],
  ['18/12', null],
  ['tengo 2 hijos', null],
]

describe('Mexican dates and times', () => {
  it.each(DATES)('reads the day in "%s"', (text, date) => {
    expect(readDate(text, NOW, TZ)).toBe(date)
  })

  it.each(TIMES)('reads the time in "%s"', (text, time) => {
    expect(spoken(text)).toBe(time)
  })

  it('reads both from one message', () => {
    expect(readDate('mañana a las 4 y media', NOW, TZ)).toBe('2026-12-16')
    expect(spoken('mañana a las 4 y media')).toBe('16:30')
    expect(readDate('el viernes como a las 5 de la tarde', NOW, TZ)).toBe('2026-12-18')
    expect(spoken('el viernes como a las 5 de la tarde')).toBe('17:00')
  })
})

describe('nameIn', () => {
  it.each([
    ['Soy Daniela Ochoa, quiero baño para mi perrito', 'Daniela Ochoa'],
    ['soy daniela ochoa y quiero cita', 'Daniela Ochoa'],
    ['Me llamo Luis Pardo. ¿Hay lugar el viernes?', 'Luis Pardo'],
    ['a nombre de Rosa María Medina por favor', 'Rosa María Medina'],
    ['soy nueva, ¿cómo funciona?', null],
    ['soy de Puebla', null],
    ['quiero cita mañana a las 10', null],
  ])('reads the name in "%s"', (text, name) => {
    expect(nameIn(text)).toBe(name)
  })
})

describe('choices, moves and days without an hour', () => {
  it('reads "el primero" and "la segunda" against the times just offered', () => {
    const offer = '¿Te aparto el martes 15 de diciembre, 16:00 o el miércoles 16 de diciembre, 10:00?'
    const offered = offeredSlots(offer, DAYS, NOW, TZ)
    expect(offered.map((slot) => slot.label)).toEqual(['16:00', '10:00'])
    expect(readChoice('El primero que me dijo está bien', offered)?.label).toBe('16:00')
    expect(readChoice('mejor la segunda opción', offered)?.label).toBe('10:00')
    expect(readChoice('¿y cuánto cuesta?', offered)).toBeNull()
  })

  it('reads plain offers where each time follows its day', () => {
    const offered = offeredSlots('¿Te aparto hoy a las 16:00 o mañana a las 10:00?', DAYS, NOW, TZ)
    expect(offered.map((slot) => slot.label)).toEqual(['16:00', '10:00'])
  })

  it('takes the new time when the customer moves a booking', () => {
    expect(lastClause('tengo cita mañana a las 10 pero no voy a poder, ¿me la cambias al jueves a las 11?')).toContain(
      'jueves a las 11',
    )
    const request = readSlotRequest(
      'tengo cita mañana a las 10 pero ¿me la cambias a mañana a las 11?',
      [],
      DAYS,
      NOW,
      TZ,
    )
    expect(request?.free?.label).toBe('11:00')
  })

  it('reads a day without an hour, with the part of the day', () => {
    expect(readDayRequest('quiero cita mañana', [], DAYS, NOW, TZ)?.slots.map((slot) => slot.label)).toEqual([
      '10:00',
      '11:00',
      '14:00',
      '16:00',
    ])
    const afternoon = readDayRequest('en la tarde mejor', ['hola quiero cita mañana'], DAYS, NOW, TZ)
    expect(afternoon).toMatchObject({ date: '2026-12-16', part: 'tarde' })
    expect(afternoon?.slots.map((slot) => slot.label)).toEqual(['14:00', '16:00'])
    expect(readDayRequest('mañana a las 4', [], DAYS, NOW, TZ)).toBeNull()
  })
})
