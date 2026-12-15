import { describeInstant, localParts, minuteLabel } from './booking.ts'
import type { Appointment, Business } from './schema.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** How long before the appointment each reminder goes out. */
export const DAY_BEFORE = 24 * HOUR
export const SAME_DAY = 2 * HOUR
/** Closer than this to the start, a reminder is noise: skip it. */
export const TOO_LATE = 15 * MINUTE

/** `day` the day before, `soon` a couple of hours before. */
export type ReminderKind = 'day' | 'soon'

type Due = Pick<Appointment, 'status' | 'startsAt' | 'createdAt' | 'reminderStage'>

/**
 * Which reminder an appointment needs now, if any. A booking made less than a day ahead
 * only gets the same-day one, and one made less than two hours ahead gets none: the
 * customer just talked to us.
 */
export function reminderDue(appointment: Due, now: number): ReminderKind | null {
  if (appointment.status !== 'booked') {
    return null
  }
  const lead = appointment.startsAt - now
  const bookedAhead = appointment.startsAt - appointment.createdAt
  if (lead < TOO_LATE) {
    return null
  }
  if (appointment.reminderStage < 1 && bookedAhead >= DAY_BEFORE && lead <= DAY_BEFORE && lead > SAME_DAY) {
    return 'day'
  }
  if (appointment.reminderStage < 2 && bookedAhead > SAME_DAY && lead <= SAME_DAY) {
    return 'soon'
  }
  return null
}

/** The stage an appointment moves to once `kind` is sent. */
export function stageAfter(kind: ReminderKind): number {
  return kind === 'day' ? 1 : 2
}

/** The WhatsApp text of a reminder, in the business's voice and time zone. */
export function reminderText(
  kind: ReminderKind,
  appointment: Pick<Appointment, 'startsAt' | 'customerName' | 'confirmedAt'>,
  business: Pick<Business, 'name' | 'assistantName' | 'timezone' | 'address'>,
): string {
  const first = appointment.customerName.trim().split(/\s+/)[0] ?? ''
  const hello = first ? `Hola ${first}` : 'Hola'
  if (kind === 'day') {
    const when = describeInstant(appointment.startsAt, business.timezone)
    return `${hello}, soy ${business.assistantName} de *${business.name}*. Te recuerdo tu cita del *${when}*. ¿Nos confirmas? Responde *SÍ* para confirmar o *CANCELAR* si no puedes venir.`
  }
  const parts = localParts(appointment.startsAt, business.timezone)
  const time = minuteLabel(parts.hour * 60 + parts.minute)
  if (appointment.confirmedAt) {
    const where = business.address.trim() ? ` Estamos en ${business.address.trim()}.` : ''
    return `${hello}, te esperamos hoy a las *${time}* en *${business.name}*.${where}`
  }
  return `${hello}, tu cita en *${business.name}* es hoy a las *${time}*. ¿Vienes? Responde *SÍ* para confirmar o *CANCELAR* si no puedes.`
}
