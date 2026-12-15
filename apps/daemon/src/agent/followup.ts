/**
 * Following up when a customer goes quiet in the middle of a sale or a booking: one short
 * message 5 minutes after they last wrote, and a last one at 2 hours. Only when the
 * assistant's last message was a question (it asked for the next step), never at night,
 * and never after the customer booked.
 */

export const FIRST_FOLLOW_UP_MS = 5 * 60_000
export const LAST_FOLLOW_UP_MS = 2 * 60 * 60_000
/** Chats older than this are not revived. */
const STALE_MS = 24 * 60 * 60_000
/** Local hours when a follow-up may go out: from 8:00 until 21:00. */
const OPEN_HOUR = 8
const CLOSE_HOUR = 21

export type FollowUpStage = 1 | 2

export type FollowUpInput = {
  stage: number
  lastAuthor: 'customer' | 'assistant' | 'owner'
  lastBody: string
  customerAt: number
  now: number
  timeZone: string
}

function localHour(now: number, timeZone: string): number {
  const hour = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(now)
  return Number(hour)
}

/** The follow-up due now, or null. A late first one is skipped in favour of the last. */
export function followUpDue(input: FollowUpInput): FollowUpStage | null {
  if (input.lastAuthor !== 'assistant' || !input.lastBody.includes('?')) return null
  const quiet = input.now - input.customerAt
  if (quiet > STALE_MS) return null
  const hour = localHour(input.now, input.timeZone)
  if (hour < OPEN_HOUR || hour >= CLOSE_HOUR) return null
  if (input.stage < 2 && quiet >= LAST_FOLLOW_UP_MS) return 2
  if (input.stage === 0 && quiet >= FIRST_FOLLOW_UP_MS) return 1
  return null
}

/** What the model is told to write, as the last turn of the chat. */
export function followUpInstruction(stage: FollowUpStage): string {
  return stage === 1
    ? '[Aviso del sistema, no del cliente: el cliente no ha contestado desde hace unos minutos. Escribe UN mensaje muy corto, de una frase, para retomar donde se quedaron, con una pregunta fácil de contestar con sí o no. Con otras palabras que tu mensaje anterior: no lo copies. No saludes, no digas "hola".]'
    : '[Aviso del sistema, no del cliente: el cliente no ha contestado en un par de horas. Escribe UN último mensaje corto y amable, sin saludar ni decir "hola", que deje la puerta abierta; si en la conversación había un horario o un producto, ofrécelo una vez más con otras palabras. No presiones.]'
}

/** Sent when no model answers: a follow-up is not worth an error. */
export function followUpFallback(stage: FollowUpStage): string {
  return stage === 1
    ? '¿Sigues por ahí? Cuando quieras seguimos.'
    : 'Te dejo la información por aquí. Cuando quieras, me escribes y lo apartamos.'
}
