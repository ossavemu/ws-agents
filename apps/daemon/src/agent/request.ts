/**
 * What a customer asks of the agenda, read by code. Free models get the calendar wrong
 * ("a las 12 sí está libre" when it is taken), so the day and hour a customer names are
 * looked up here and handed to the model as a fact.
 */
import type { Day, Slot } from '@ws-agents/core/booking'
import { addDays, localDate, weekdayOf } from '@ws-agents/core/booking'

const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
]
const WEEKDAYS: Record<string, number> = {
  domingo: 0,
  lunes: 1,
  martes: 2,
  miercoles: 3,
  jueves: 4,
  viernes: 5,
  sabado: 6,
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function plain(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

/** The local date a text names: "hoy", "mañana", "el jueves", "16 de diciembre". */
export function readDate(text: string, now: number, timeZone: string): string | null {
  const t = plain(text)
  const today = localDate(now, timeZone)
  if (/\bpasado manana\b/.test(t)) return addDays(today, 2)
  // "mañana" as a day, not "de la mañana" (the morning).
  if (/\bmanana\b/.test(t.replace(/\b(de|en|por) la manana\b/g, ''))) return addDays(today, 1)
  if (/\bhoy\b/.test(t)) return today
  const dated =
    /\b(\d{1,2}) de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/.exec(
      t,
    )
  if (dated) {
    const [year] = today.split('-').map(Number)
    const month = MONTHS.indexOf(dated[2]!) + 1
    const day = Number(dated[1])
    let date = `${year}-${pad(month)}-${pad(day)}`
    if (date < today) date = `${year! + 1}-${pad(month)}-${pad(day)}`
    return date
  }
  const weekday = /\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/.exec(t)
  if (weekday) {
    const wanted = WEEKDAYS[weekday[1]!]!
    for (let offset = 0; offset < 7; offset += 1) {
      const date = addDays(today, offset)
      if (weekdayOf(date) === wanted) return date
    }
  }
  return null
}

type SaidTime = { hour: number; minute: number; meridiem: 'am' | 'pm' | null }

/** The hour a text names: "a las 4", "10:30", "4 de la tarde", "5pm", "mediodía". */
export function readTime(text: string): SaidTime | null {
  const t = plain(text)
  if (/\bmedio ?dia\b/.test(t)) return { hour: 12, minute: 0, meridiem: 'pm' }
  const pattern =
    /(?:\b(?:a las|a la|las|la de las|tipo|como a las)\s+(\d{1,2})(?::(\d{2}))?|\b(\d{1,2}):(\d{2})|\b(\d{1,2})\s*(?=am\b|pm\b|a\.\s?m|p\.\s?m|hrs?\b|de la (?:manana|tarde|noche)))\s*(am|pm|a\.\s?m\.?|p\.\s?m\.?|hrs?|de la (manana|tarde|noche))?/
  const match = pattern.exec(t)
  if (!match) return null
  const hour = Number(match[1] ?? match[3] ?? match[5])
  const minute = Number(match[2] ?? match[4] ?? 0)
  if (hour > 23 || minute > 59) return null
  const suffix = match[6] ?? ''
  const part = match[7]
  const meridiem =
    suffix.startsWith('p') || part === 'tarde' || part === 'noche'
      ? 'pm'
      : suffix.startsWith('a') || part === 'manana'
        ? 'am'
        : null
  return { hour, minute, meridiem }
}

function label(minuteOfDay: number): string {
  return `${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`
}

export type SlotRequest = { date: string; label: string; free: Slot | null; alternatives: Slot[] }

/**
 * The slot a customer asks for, with whether it is free. The day comes from the new
 * message, else from the chat just before it ("quiero cita mañana" ... "a las 10"). "A
 * las 4" is 16:00 when 4:00 is not a working hour.
 */
export function readSlotRequest(
  incoming: string,
  context: string[],
  days: Day[],
  now: number,
  timeZone: string,
): SlotRequest | null {
  const said = readTime(incoming)
  if (!said) return null
  const date = [incoming, ...context].map((text) => readDate(text, now, timeZone)).find(Boolean)
  if (!date) return null
  const day = days.find((item) => item.date === date)
  const candidates =
    said.meridiem === 'pm' && said.hour < 12
      ? [said.hour + 12]
      : said.meridiem === 'am' || said.hour >= 12
        ? [said.hour]
        : [said.hour, said.hour + 12]
  const minutes = candidates.map((hour) => hour * 60 + said.minute)
  const free = day?.slots.find((slot) => minutes.some((minute) => slot.label === label(minute))) ?? null
  // Without a free match, name the hour a person most likely meant: 8 or later in the day.
  const meant = free?.label ?? label(minutes.find((minute) => minute >= 8 * 60) ?? minutes[0]!)
  const wanted = toMinute(meant)
  const pool = day && day.slots.length > 0 ? day.slots : days.flatMap((item) => item.slots)
  // One free time before and one after the hour asked for, else the two nearest.
  const before = pool.filter((slot) => toMinute(slot.label) < wanted).at(-1)
  const after = pool.find((slot) => toMinute(slot.label) > wanted)
  const nearest = pool
    .toSorted((a, b) => Math.abs(toMinute(a.label) - wanted) - Math.abs(toMinute(b.label) - wanted))
    .slice(0, 2)
  const alternatives = free
    ? []
    : (before && after ? [before, after] : nearest).toSorted((a, b) => a.startsAt - b.startsAt)
  return { date, label: meant, free, alternatives }
}

function toMinute(text: string): number {
  const [hour, minute] = text.split(':').map(Number)
  return hour! * 60 + minute!
}

const NOT_NAMES = new Set([
  'si',
  'no',
  'ok',
  'okay',
  'va',
  'sale',
  'gracias',
  'mejor',
  'claro',
  'perfecto',
  'listo',
  'cancela',
  'cancelar',
  'hola',
  'bueno',
  'esa',
  'ese',
  'la primera',
  'la segunda',
])

/** The customer's name, when a message is only that: "Rosa Medina", "soy Rosa Medina". */
export function readName(text: string): string | null {
  const stripped = text
    .trim()
    .replace(/^(me llamo|soy|mi nombre es|a nombre de|es|de)\s+/i, '')
    .replace(/[.!]+$/, '')
    .trim()
  if (!/^[\p{L}][\p{L}' -]{1,48}$/u.test(stripped)) return null
  const words = stripped.split(/\s+/)
  if (words.length > 4 || NOT_NAMES.has(plain(stripped))) return null
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}
