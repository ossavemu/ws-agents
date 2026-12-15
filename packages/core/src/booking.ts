/**
 * Booking slots for the Calendly-style agenda.
 *
 * Rules are weekly windows in the business's local time; slots are returned as UTC epoch
 * milliseconds so storage and comparisons never depend on the server's time zone.
 */

export type WeeklyWindow = {
  /** 0 = Sunday ... 6 = Saturday. */
  weekday: number
  startMinute: number
  endMinute: number
}

export type BusyRange = { startsAt: number; endsAt: number }

export type Slot = { startsAt: number; endsAt: number; label: string }

export type Day = { date: string; weekday: number; slots: Slot[] }

export type SlotQuery = {
  windows: WeeklyWindow[]
  slotMinutes: number
  timeZone: string
  /** First local date to list, `YYYY-MM-DD`. */
  fromDate: string
  days: number
  busy: BusyRange[]
  now: number
  /** Slots that start sooner than this are hidden. */
  minLeadMinutes?: number
}

const MINUTE = 60_000

type LocalParts = { year: number; month: number; day: number; hour: number; minute: number; weekday: number }

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone)
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
    })
    formatters.set(timeZone, found)
  }
  return found
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

/** Wall-clock parts of an instant in a time zone. */
export function localParts(epochMs: number, timeZone: string): LocalParts {
  const parts: Record<string, string> = {}
  for (const part of formatter(timeZone).formatToParts(new Date(epochMs))) {
    parts[part.type] = part.value
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS[parts.weekday ?? ''] ?? 0,
  }
}

/** Offset of the zone from UTC at an instant, in minutes (Bogotá is -300). */
function offsetMinutes(epochMs: number, timeZone: string): number {
  const p = localParts(epochMs, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
  const truncated = Math.floor(epochMs / MINUTE) * MINUTE
  return Math.round((asUtc - truncated) / MINUTE)
}

/**
 * The instant at which a zone's wall clock reads `date` + `minuteOfDay`.
 * In a spring-forward gap the wall time does not exist and the result reads a different
 * wall time; callers that need an exact match (like `listSlots`) check it with `localParts`.
 */
export function zonedToUtc(date: string, minuteOfDay: number, timeZone: string): number {
  const [year, month, day] = parseDate(date)
  const wall = Date.UTC(year, month - 1, day) + minuteOfDay * MINUTE
  const first = wall - offsetMinutes(wall, timeZone) * MINUTE
  const second = wall - offsetMinutes(first, timeZone) * MINUTE
  return second
}

export function parseDate(date: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) {
    throw new Error(`Invalid date "${date}", expected YYYY-MM-DD`)
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** `YYYY-MM-DD` of an instant in a zone. */
export function localDate(epochMs: number, timeZone: string): string {
  const p = localParts(epochMs, timeZone)
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`
}

export function addDays(date: string, days: number): string {
  const [year, month, day] = parseDate(date)
  const next = new Date(Date.UTC(year, month - 1, day + days))
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`
}

export function weekdayOf(date: string): number {
  const [year, month, day] = parseDate(date)
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function minuteLabel(minuteOfDay: number): string {
  return `${pad(Math.floor(minuteOfDay / 60))}:${pad(minuteOfDay % 60)}`
}

function overlaps(a: BusyRange, b: BusyRange): boolean {
  return a.startsAt < b.endsAt && b.startsAt < a.endsAt
}

/** Free slots per local day, in order. Days without free slots are kept with an empty list. */
export function listSlots(query: SlotQuery): Day[] {
  if (query.slotMinutes < 5 || query.slotMinutes > 480) {
    throw new Error(`slotMinutes out of range: ${query.slotMinutes}`)
  }
  const earliest = query.now + (query.minLeadMinutes ?? 0) * MINUTE
  const result: Day[] = []
  for (let offset = 0; offset < query.days; offset += 1) {
    const date = addDays(query.fromDate, offset)
    const weekday = weekdayOf(date)
    const windows = query.windows
      .filter((window) => window.weekday === weekday && window.endMinute > window.startMinute)
      .toSorted((a, b) => a.startMinute - b.startMinute)
    const slots: Slot[] = []
    const seen = new Set<number>()
    for (const window of windows) {
      for (
        let minute = window.startMinute;
        minute + query.slotMinutes <= window.endMinute;
        minute += query.slotMinutes
      ) {
        const startsAt = zonedToUtc(date, minute, query.timeZone)
        const endsAt = startsAt + query.slotMinutes * MINUTE
        const range = { startsAt, endsAt }
        if (startsAt < earliest || seen.has(startsAt)) {
          continue
        }
        // A wall time skipped by a DST jump maps to a different local minute: drop it.
        const local = localParts(startsAt, query.timeZone)
        if (local.hour * 60 + local.minute !== minute) {
          continue
        }
        if (query.busy.some((busy) => overlaps(busy, range))) {
          continue
        }
        seen.add(startsAt)
        slots.push({ startsAt, endsAt, label: minuteLabel(minute) })
      }
    }
    result.push({ date, weekday, slots })
  }
  return result
}

/** Server-side check before inserting a booking: the slot must still be listed as free. */
export function isBookable(query: Omit<SlotQuery, 'fromDate' | 'days'>, startsAt: number): Slot | null {
  const date = localDate(startsAt, query.timeZone)
  const [day] = listSlots({ ...query, fromDate: date, days: 1 })
  return day?.slots.find((slot) => slot.startsAt === startsAt) ?? null
}

/** Default hours for a new business: Monday to Saturday, 9:00 to 18:00 with lunch 13:00 to 14:00. */
export function defaultWindows(): WeeklyWindow[] {
  const windows: WeeklyWindow[] = []
  for (const weekday of [1, 2, 3, 4, 5, 6]) {
    windows.push({ weekday, startMinute: 9 * 60, endMinute: 13 * 60 })
    windows.push({ weekday, startMinute: 14 * 60, endMinute: 18 * 60 })
  }
  return windows
}

const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const MONTH_NAMES = [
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

/** "martes 16 de diciembre, 10:30" in the business's zone. */
export function describeInstant(epochMs: number, timeZone: string): string {
  const p = localParts(epochMs, timeZone)
  return `${DAY_NAMES[p.weekday]} ${p.day} de ${MONTH_NAMES[p.month - 1]}, ${minuteLabel(p.hour * 60 + p.minute)}`
}

export function weekdayName(weekday: number): string {
  return DAY_NAMES[weekday] ?? ''
}
