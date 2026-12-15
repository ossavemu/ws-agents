/**
 * What a customer asks of the agenda, read by code. Free models get the calendar wrong
 * ("a las 12 sí está libre" when it is taken), so the day and hour a customer names are
 * looked up here and handed to the model as a fact.
 */
import type { Day, Slot } from '@ws-agents/core/booking'
import { addDays, describeInstant, localDate, weekdayOf } from '@ws-agents/core/booking'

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
  if (/\b(hoy|ahorita|al rato)\b/.test(t)) return today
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
  const numeric = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/.exec(t)
  if (numeric) {
    // Day first, as written in Mexico: 18/12 is 18 December.
    const [year] = today.split('-').map(Number)
    const day = Number(numeric[1])
    const month = Number(numeric[2])
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      const given = numeric[3] ? Number(numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3]) : year!
      let date = `${given}-${pad(month)}-${pad(day)}`
      if (!numeric[3] && date < today) date = `${given + 1}-${pad(month)}-${pad(day)}`
      return date
    }
  }
  const weekday = /\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/.exec(t)
  if (weekday) {
    const wanted = WEEKDAYS[weekday[1]!]!
    // "El martes" said on a Tuesday is next week's: today is "hoy".
    for (let offset = 1; offset <= 7; offset += 1) {
      const date = addDays(today, offset)
      if (weekdayOf(date) === wanted) return date
    }
  }
  // "el 18", "el día 18": that day of this month, or of the next one if it has passed.
  const dayOnly = /\bel (?:dia )?(\d{1,2})\b(?!\s*(?::|de\b|y\b|pesos|mxn|%|am\b|pm\b|hrs?\b))/.exec(t)
  if (dayOnly) {
    const day = Number(dayOnly[1])
    const [year, month, current] = today.split('-').map(Number)
    if (day >= 1 && day <= 31) {
      if (day >= current!) return `${year}-${pad(month!)}-${pad(day)}`
      const next = month === 12 ? `${year! + 1}-01` : `${year}-${pad(month! + 1)}`
      return `${next}-${pad(day)}`
    }
  }
  return null
}

type SaidTime = { hour: number; minute: number; meridiem: 'am' | 'pm' | null }

/** The hour a text names: "a las 4", "10:30", "4 de la tarde", "5pm", "mediodía". */
export function readTime(text: string): SaidTime | null {
  // "4 y media" is 4:30, "4 y cuarto" 4:15 and "cuarto para las 5" 4:45.
  const t = plain(text)
    .replace(
      /\bcuarto para (?:las|la) (\d{1,2})\b/g,
      (_all, hour: string) => `las ${(Number(hour) + 11) % 12 || 12}:45`,
    )
    .replace(/\b(\d{1,2}) y media\b/g, '$1:30')
    .replace(/\b(\d{1,2}) y cuarto\b/g, '$1:15')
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
  // "Tengo cita mañana a las 10 pero cámbiamela al jueves a las 11": the new time is last.
  const target = lastClause(incoming)
  const said = readTime(target)
  if (!said) return null
  const date = [target, incoming, ...context].map((text) => readDate(text, now, timeZone)).find(Boolean)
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

/** Words that end a name said inside a sentence: "soy Rosa Medina y quiero...". */
const AFTER_NAME = new Set([
  'y',
  'e',
  'de',
  'del',
  'para',
  'quiero',
  'quisiera',
  'necesito',
  'ocupo',
  'tengo',
  'me',
  'mi',
  'el',
  'la',
  'una',
  'un',
  'a',
  'por',
  'con',
  'manana',
  'hoy',
])

/** A name given inside a longer message: "soy Rosa Medina, ¿me agendas…?". */
export function nameIn(text: string): string | null {
  const match = /\b(?:soy|me llamo|mi nombre es|a nombre de)\s+([^,.;:?!¿¡\d]+)/i.exec(text)
  if (!match) return null
  const words: string[] = []
  for (const word of match[1]!.trim().split(/\s+/)) {
    if (AFTER_NAME.has(plain(word)) || !/^[\p{L}']{2,}$/u.test(word) || words.length === 3) break
    words.push(word)
  }
  // One word could be anything ("soy nueva"); a first name and a surname is a name.
  if (words.length < 2) return null
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

/** The part after the last "pero", "mejor" or "cámbiala", when it names a time. */
export function lastClause(text: string): string {
  const parts = text.split(/\b(?:pero|mejor|c[aá]mbia\w*|cambiar\w*|mueve\w*|p[aá]sa(?:la|mela|r)\w*|reagend\w*)\b/i)
  const tail = parts.at(-1) ?? text
  return parts.length > 1 && readTime(tail) ? tail : text
}

/** Free slots named in a message, in the order they appear ("hoy 16:00 o mañana 9:00"). */
export function offeredSlots(message: string, days: Day[], now: number, timeZone: string): Slot[] {
  const found: { at: number; slot: Slot }[] = []
  for (const day of days) {
    for (const slot of day.slots) {
      const at = message.indexOf(describeInstant(slot.startsAt, timeZone))
      if (at !== -1) found.push({ at, slot })
    }
  }
  if (found.length > 0) return found.toSorted((a, b) => a.at - b.at).map((item) => item.slot)
  // Plain "hoy a las 16:00 o mañana a las 10:00": each time belongs to the day said before it.
  const slots: Slot[] = []
  let date: string | null = null
  for (const segment of message.split(/\s+o\s+|,|;/)) {
    date = readDate(segment, now, timeZone) ?? date
    const time = /\b(\d{1,2}):(\d{2})\b/.exec(segment)
    if (!time || !date) continue
    const clock = `${time[1]!.padStart(2, '0')}:${time[2]}`
    const slot = days.find((day) => day.date === date)?.slots.find((item) => item.label === clock)
    if (slot) slots.push(slot)
  }
  return slots
}

/** "El primero", "la segunda", "esa": a pick among the times just offered. */
export function readChoice(incoming: string, offered: Slot[]): Slot | null {
  const t = plain(incoming)
  if (/\b(el|la) (primer[oa]?|1a?)\b|\bprimer[oa] (que|opcion|horario)/.test(t)) return offered[0] ?? null
  if (/\b(el|la) (segund[oa]|2a?|ultim[oa])\b|\bsegund[oa] (que|opcion|horario)/.test(t)) return offered[1] ?? null
  if (offered.length === 1 && /\b(esa|ese|esa hora|ese horario|va|sale|si|ok|perfecto|dale)\b/.test(t))
    return offered[0]!
  return null
}

export type DayRequest = { date: string; part: 'manana' | 'tarde' | 'noche' | null; slots: Slot[] }

/**
 * A day asked for without an hour ("mañana", "el jueves en la tarde"). The day may come
 * from the chat when the message only says the part of the day ("en la tarde mejor").
 */
export function readDayRequest(
  incoming: string,
  context: string[],
  days: Day[],
  now: number,
  timeZone: string,
): DayRequest | null {
  if (readTime(incoming)) return null
  const t = plain(incoming)
  const part = /\b(en|por) la tarde\b|\btarde\b/.test(t)
    ? 'tarde'
    : /\b(en|por) la noche\b/.test(t)
      ? 'noche'
      : /\b(en|por) la manana\b|\btemprano\b/.test(t)
        ? 'manana'
        : null
  const own = readDate(incoming, now, timeZone)
  const date = own ?? (part ? context.map((text) => readDate(text, now, timeZone)).find(Boolean) : null)
  if (!date) return null
  const day = days.find((item) => item.date === date)
  const fits = (slot: Slot) => {
    const minute = toMinute(slot.label)
    return part === 'manana'
      ? minute < 12 * 60
      : part === 'tarde'
        ? minute >= 13 * 60
        : part === 'noche'
          ? minute >= 18 * 60
          : true
  }
  return { date, part, slots: (day?.slots ?? []).filter(fits) }
}
