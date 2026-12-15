import type { Day } from '@ws-agents/core/booking'
import { describeInstant, zonedToUtc } from '@ws-agents/core/booking'
import type { Appointment, Business } from '@ws-agents/core/schema'
import type { Action } from './actions.ts'
import { parseActions } from './actions.ts'
import type { ChatFn } from './llm.ts'
import type { HistoryItem } from './prompt.ts'
import { buildMessages } from './prompt.ts'
import { toWhatsApp } from './text.ts'

/** How many days of free slots the assistant sees. */
export const AGENDA_DAYS = 7

export type TurnCustomer = { id: string; phone: string; name: string }

export type TurnInput = {
  business: Business
  customer: TurnCustomer
  history: HistoryItem[]
  incoming: string
  now: number
}

export type TurnStore = {
  freeSlots(business: Business, now: number, days: number): Promise<Day[]>
  upcomingFor(businessId: string, customer: { id: string; phone: string }, now: number): Promise<Appointment[]>
}

/** What a turn may change. The live agent writes to the database; the simulator only checks. */
export type Effects = {
  book(input: { startsAt: number; name: string }): Promise<{ ok: true; id: string } | { ok: false }>
  /** Cancel the customer's next booking other than `exceptId`; returns its start, or null if none. */
  cancel(exceptId: string | null): Promise<number | null>
  /** Mark the customer's next booking as confirmed; returns its start, or null if none. */
  confirm(): Promise<number | null>
  handoff(): Promise<void>
  /** Note a topic the assistant had no data for, so the owner can teach it. */
  gap(topic: string): Promise<void>
}

export type TurnResult = { text: string; model: string; actions: Action[] }

/** One assistant turn: prompt, model, then the actions the model asked for. */
export async function runTurn(
  deps: { chat: ChatFn; store: TurnStore; publicAppUrl: string },
  input: TurnInput,
  effects: Effects,
): Promise<TurnResult> {
  const { business, customer, now } = input
  const booking = business.bookingEnabled
  const upcoming = booking ? await deps.store.freeSlots(business, now, AGENDA_DAYS) : []
  const mine = booking ? await deps.store.upcomingFor(business.id, customer, now) : []
  const completion = await deps.chat(
    buildMessages({
      business,
      customerName: customer.name,
      history: input.history,
      incoming: input.incoming,
      now,
      bookingUrl: booking ? `${deps.publicAppUrl}/r/${business.slug}` : null,
      upcoming,
      customerBookings: mine.map((item) => describeInstant(item.startsAt, business.timezone)),
    }),
  )
  const parsed = parseActions(completion.text)
  let text = toWhatsApp(parsed.text)
  const notes: string[] = []
  const when = (startsAt: number) => describeInstant(startsAt, business.timezone)

  const book = parsed.actions.find((action) => action.kind === 'book')
  const wantsCancel = parsed.actions.some((action) => action.kind === 'cancel')
  let bookedId: string | null = null
  let bookFailed = false
  if (book && booking) {
    const startsAt = zonedToUtc(book.date, book.minute, business.timezone)
    const result = await effects.book({ startsAt, name: book.name || customer.name || 'Cliente' })
    if (result.ok) {
      bookedId = result.id
      notes.push(
        wantsCancel
          ? `✅ Listo, cambié tu cita para el *${when(startsAt)}*.`
          : `✅ Listo, tu cita quedó para el *${when(startsAt)}*.`,
      )
    } else {
      bookFailed = true
      text = unavailableText(upcoming, startsAt, business.timezone)
    }
  }
  if (wantsCancel && booking && !bookFailed) {
    const cancelled = await effects.cancel(bookedId)
    if (cancelled !== null && !bookedId) {
      notes.push(`Listo, cancelé tu cita del *${when(cancelled)}*.`)
    } else if (cancelled === null && !bookedId) {
      notes.push('No encontré citas próximas a tu nombre.')
    }
  }
  // Confirming only makes sense for a booking that stays as it is.
  if (parsed.actions.some((action) => action.kind === 'confirm') && booking && !book && !wantsCancel) {
    await effects.confirm()
  }
  if (parsed.actions.some((action) => action.kind === 'handoff')) {
    await effects.handoff()
  }
  for (const action of parsed.actions) {
    if (action.kind === 'gap') await effects.gap(action.topic)
  }
  const handedOff = parsed.actions.some((action) => action.kind === 'handoff')
  // A reply that was only tags still needs words for the customer.
  const finalText =
    [text, ...notes].filter(Boolean).join('\n\n') ||
    (handedOff ? 'Ya le avisé al dueño, te escribe pronto.' : '¿Me lo repites, por favor?')
  return { text: finalText, model: completion.model, actions: parsed.actions }
}

/** The slot the model picked is gone or never existed: offer the nearest free ones instead. */
export function unavailableText(days: Day[], wanted: number, timeZone: string): string {
  const slots = days.flatMap((day) => day.slots)
  if (slots.length === 0) {
    return 'Uy, ese horario no está disponible y no me quedan horarios libres en los próximos días. El dueño te escribe para coordinar.'
  }
  const options = slots
    .toSorted((a, b) => Math.abs(a.startsAt - wanted) - Math.abs(b.startsAt - wanted))
    .slice(0, 3)
    .toSorted((a, b) => a.startsAt - b.startsAt)
    .map((slot) => `*${describeInstant(slot.startsAt, timeZone)}*`)
  return `Uy, ese horario ya no está disponible. Tengo libre: ${options.join('; ')}. ¿Cuál te sirve?`
}
