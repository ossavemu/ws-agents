import type { Day, Slot } from '@ws-agents/core/booking'
import { describeInstant, zonedToUtc } from '@ws-agents/core/booking'
import { inventedPrices } from '@ws-agents/core/offering'
import type { Appointment, Business } from '@ws-agents/core/schema'
import type { Action } from './actions.ts'
import { parseActions } from './actions.ts'
import type { ChatFn, ChatMessage, Completion } from './llm.ts'
import type { HistoryItem } from './prompt.ts'
import { buildMessages, pairToOffer } from './prompt.ts'
import type { SlotRequest } from './request.ts'
import { readName, readSlotRequest } from './request.ts'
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
  const when = (startsAt: number) => describeInstant(startsAt, business.timezone)
  const lastOffer = input.history.findLast((item) => item.author === 'assistant')?.body ?? ''
  const lastAsked = input.history.findLast((item) => item.author === 'customer')?.body ?? ''
  const pending = booking ? pendingSlot(lastOffer, upcoming, business.timezone) : null
  const givenName = pending ? readName(input.incoming) : null
  if (pending && givenName) {
    // The customer picked the time and now answered the name question: book it without
    // asking the model, which tends to forget the tag at exactly this step.
    const startsAt = zonedToUtc(pending.date, toMinute(pending.label), business.timezone)
    const result = await effects.book({ startsAt, name: givenName })
    const text = result.ok
      ? `¡Gracias, ${givenName.split(' ')[0]}!\n\n✅ Listo, tu cita quedó para el *${when(startsAt)}*.`
      : unavailableText(upcoming, startsAt, business.timezone)
    const action: Action = { kind: 'book', date: pending.date, minute: toMinute(pending.label), name: givenName }
    return { text, model: 'system', actions: result.ok ? [action] : [] }
  }
  const request =
    booking && mine.length === 0
      ? readSlotRequest(input.incoming, [lastAsked, lastOffer], upcoming, now, business.timezone)
      : null
  const messages = buildMessages({
    business,
    customerName: customer.name,
    history: input.history,
    incoming: input.incoming,
    now,
    bookingUrl: booking ? `${deps.publicAppUrl}/r/${business.slug}` : null,
    upcoming,
    customerBookings: mine.map((item) => describeInstant(item.startsAt, business.timezone)),
  })
  if (request) messages.push({ role: 'system', content: requestFact(request, customer.name, business.timezone) })
  let { completion, parsed } = await withoutInventedPrices(deps.chat, messages)
  if (pending && !parsed.actions.some((action) => action.kind === 'book')) {
    // The customer already picked this time and was asked for a name: free models then
    // answer "quedo con tu cita" without the tag. Ask once more, naming the slot.
    const tag = `[[RESERVAR ${pending.date} ${pending.label} | nombre y apellido del cliente]]`
    ;({ completion, parsed } = await withoutInventedPrices(deps.chat, [
      ...messages,
      { role: 'assistant', content: completion.text },
      correction(
        `El cliente ya eligió ${pending.label} del ${pending.date} y le pediste su nombre. Si en su último mensaje te dio su nombre, responde con una frase corta y al final la etiqueta ${tag} con su nombre real. Si no lo dio, pídeselo otra vez en una frase.`,
      ),
    ]))
  }
  const claimsWithoutTag =
    booking &&
    mine.length === 0 &&
    !parsed.actions.some((action) => action.kind !== 'gap' && action.kind !== 'handoff') &&
    claimsBooked(parsed.text)
  if (claimsWithoutTag) {
    // "Te reservo a las 10" with no tag books nothing: ask once more, saying why.
    ;({ completion, parsed } = await withoutInventedPrices(deps.chat, [
      ...messages,
      { role: 'assistant', content: completion.text },
      correction(
        'Dijiste que la cita quedó, pero no pusiste la etiqueta [[RESERVAR …]], así que no se agendó nada. Responde otra vez: si el cliente eligió un horario de la lista y sabes su nombre y apellido, pon la etiqueta; si falta el horario o el nombre, pídelo en una frase. No digas que la cita quedó.',
      ),
    ]))
  }
  let text = toWhatsApp(parsed.text)
  const notes: string[] = []

  const proposed = parsed.actions.find((action) => action.kind === 'book')
  const bookName = proposed ? realName(proposed.name) || customer.name.trim() : ''
  // The model books on its own sometimes: a time the customer never picked, or under the
  // placeholder of the example. Neither may reach the agenda.
  const chosen = proposed ? timeChosen(proposed.minute, [input.incoming, lastAsked, lastOffer]) : false
  const book = proposed && chosen && bookName ? proposed : undefined
  if (proposed && chosen && !bookName && booking) {
    const startsAt = zonedToUtc(proposed.date, proposed.minute, business.timezone)
    text = nameQuestion(startsAt, business.timezone)
  } else if (!book && request?.free && !customer.name.trim()) {
    // The time asked for is free and the name is missing: that is the next step.
    text = `Sí hay lugar. ${nameQuestion(request.free.startsAt, business.timezone)}`
  }
  const wantsCancel = parsed.actions.some((action) => action.kind === 'cancel')
  let bookedId: string | null = null
  let bookFailed = false
  if (book && booking) {
    const startsAt = zonedToUtc(book.date, book.minute, business.timezone)
    const result = await effects.book({ startsAt, name: bookName })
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
  const pair = booking && !proposed && !request && !bookedId ? pairToOffer(upcoming) : null
  if (pair) text = withConcreteTimes(text, pair, business.tone === 'formal', business.timezone)
  const confirms = parsed.actions.some((action) => action.kind === 'confirm')
  if (booking && !bookedId && !wantsCancel && !confirms && mine.length === 0 && claimsBooked(text)) {
    // Only the system's own line may say that a booking exists.
    text = request?.free
      ? nameQuestion(request.free.startsAt, business.timezone)
      : 'Para dejarla apartada, ¿qué día y hora te queda mejor?'
  }
  // Confirming only makes sense for a booking that stays as it is.
  if (confirms && booking && !book && !wantsCancel) {
    await effects.confirm()
  }
  if (parsed.actions.some((action) => action.kind === 'handoff')) {
    await effects.handoff()
  }
  for (const action of parsed.actions) {
    if (action.kind === 'gap') await effects.gap(action.topic)
  }
  const autoGap: Action[] = []
  if (!parsed.actions.some((action) => action.kind === 'gap') && lacksData(text)) {
    // The model said it had no data but forgot [[FALTA …]]: the owner still hears of it.
    autoGap.push({ kind: 'gap', topic: topicFrom(input.incoming) })
    await effects.gap(topicFrom(input.incoming))
  }
  const handedOff = parsed.actions.some((action) => action.kind === 'handoff')
  // A reply that was only tags still needs words for the customer.
  const finalText =
    [text, ...notes].filter(Boolean).join('\n\n') ||
    (handedOff ? 'Ya le avisé al dueño, te escribe pronto.' : '¿Me lo repites, por favor?')
  // A booking the guard refused is not reported as one.
  const actions = [...parsed.actions.filter((action) => action.kind !== 'book' || action === book), ...autoGap]
  return { text: finalText, model: completion.model, actions }
}

/**
 * A note to the model in the middle of the chat. It goes as a user turn: Gemini moves
 * system messages out of the chat and refuses a chat that then ends with the assistant.
 */
export function correction(content: string): ChatMessage {
  return { role: 'user', content: `[Aviso del sistema, no del cliente: ${content}]` }
}

/** What the agenda says about the time the customer asked for, for the model. */
export function requestFact(request: SlotRequest, name: string, timeZone: string): string {
  if (request.free) {
    const next = name.trim()
      ? `Si el cliente quiere ese horario, resérvalo a nombre de ${name.trim()} salvo que te dé otro nombre.`
      : 'Antes de reservar pregúntale su nombre y apellido.'
    return `[Dato del sistema: ${describeInstant(request.free.startsAt, timeZone)} está LIBRE. ${next}]`
  }
  const options = request.alternatives.map((slot) => describeInstant(slot.startsAt, timeZone)).join(' o ')
  return `[Dato del sistema: el ${request.date} a las ${request.label} NO está disponible (ocupado o fuera de horario). No digas que está libre ni lo reserves.${options ? ` Ofrece: ${options}.` : ''}]`
}

function toMinute(text: string): number {
  const [hour, minute] = text.split(':').map(Number)
  return hour! * 60 + minute!
}

/** Asked when the customer picked a time but the assistant has no name for the booking. */
const NAME_QUESTION = '¿A nombre de quién dejo la cita del '

export function nameQuestion(startsAt: number, timeZone: string): string {
  return `${NAME_QUESTION}*${describeInstant(startsAt, timeZone)}*?`
}

/** The free slot the last assistant message asked a name for, if it was that question. */
export function pendingSlot(lastOffer: string, days: Day[], timeZone: string): { date: string; label: string } | null {
  if (!lastOffer.includes(NAME_QUESTION)) return null
  for (const day of days) {
    for (const slot of day.slots) {
      if (lastOffer.includes(`*${describeInstant(slot.startsAt, timeZone)}*`))
        return { date: day.date, label: slot.label }
    }
  }
  return null
}

/** Names the model copies from the prompt instead of asking. */
const PLACEHOLDER_NAMES = /^(nombre|nombre del cliente|cliente|ana gómez|tu nombre|n\/a)$/i

/** The customer's name the model wrote, or '' for a placeholder. */
export function realName(name: string): string {
  const trimmed = name.trim()
  return trimmed.length > 1 && !PLACEHOLDER_NAMES.test(trimmed) ? trimmed : ''
}

/**
 * Whether the booked time was picked in the chat: the customer named the hour ("a las 4",
 * "10:30", "mediodía") in their last messages, or the assistant offered it just before
 * and the customer answered. "4" also matches 16:00.
 */
export function timeChosen(minute: number, texts: string[]): boolean {
  const hour = Math.floor(minute / 60)
  const rest = minute % 60
  return texts.some((text) => {
    if (/medio\s?d[ií]a/i.test(text) && minute === 12 * 60) return true
    for (const match of text.matchAll(/(?<![$\d.,])(\d{1,2})(?:[:.](\d{2}))?(?![\d.,]*\s*(?:pesos|mxn|%))/gi)) {
      const said = Number(match[1])
      const saidMinute = Number(match[2] ?? 0)
      if (saidMinute === rest && (said === hour || said + 12 === hour)) return true
    }
    return false
  })
}

/**
 * "¿Te aparto un horario para hoy o mañana?" asks the customer to do the work. A closing
 * question about booking that names no time gets the two times to offer instead.
 */
export function withConcreteTimes(text: string, pair: [Slot, Slot], formal: boolean, timeZone: string): string {
  const question = /¿[^¿?]*\?\s*$/.exec(text)
  if (!question || !/apart|agend|reserv|cita|horario/i.test(question[0])) return text
  if (/\d{1,2}:\d{2}|\b\d{1,2} de la (mañana|tarde|noche)|\b\d{1,2}\s?(am|pm)\b/i.test(text)) return text
  const [first, second] = pair.map((slot) => describeInstant(slot.startsAt, timeZone))
  const offer = `${formal ? '¿Se lo aparto' : '¿Te aparto'} el *${first}* o el *${second}*?`
  return `${text.slice(0, question.index).trimEnd()} ${offer}`.trim()
}

/** A reply that tells the customer the owner has to answer something. */
export function lacksData(text: string): boolean {
  return /no tengo ese dato|no tengo esa informaci[oó]n|el due[ñn]o (te |le |me |lo |se )*(confirma|dice|avisa)/i.test(
    text,
  )
}

/** A short topic from the customer's question, when the model gave none. */
export function topicFrom(incoming: string): string {
  const clean = incoming
    .replace(/[¿?¡!]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return clean.length <= 60 ? clean : `${clean.slice(0, 57).trimEnd()}...`
}

/** A reply that says a booking is done ("tu cita quedó", "ya te agendé"). */
export function claimsBooked(text: string): boolean {
  return /(cita|reserva|lugar)[^.?!\n]{0,30}(confirmad|agendad|reservad|apartad|anotad|qued[oó]|lista\b)|\bquedo con tu cita|\bya (te |le )?(reserv|agend|apart)|\bte (reservo|agendo)\b/i.test(
    text,
  )
}

/** Said instead of a reply that kept quoting a price the business never wrote. */
export const PRICE_FROM_OWNER =
  'Ese precio te lo confirma el dueño en un momento. ¿Te ayudo con algo más mientras tanto?'

/**
 * Free models fill a missing price with a nearby one. A reply that quotes a price found
 * nowhere in the prompt or the chat is asked for again once; if it still does, the customer
 * gets a safe sentence and the owner a topic to teach.
 */
export async function withoutInventedPrices(
  chat: ChatFn,
  messages: ChatMessage[],
): Promise<{ completion: Completion; parsed: ReturnType<typeof parseActions> }> {
  // Prices come from the business, never from the customer: "dámelo a $100" is no price.
  const source = messages
    .filter((message) => message.role !== 'user')
    .map((message) => message.content)
    .join('\n')
  const first = await chat(messages)
  const parsed = parseActions(first.text)
  const invented = inventedPrices(parsed.text, source)
  if (invented.length === 0) {
    return { completion: first, parsed }
  }
  const retry = await chat([
    ...messages,
    { role: 'assistant', content: first.text },
    correction(
      `Mencionaste ${invented.map((price) => `$${price}`).join(', ')}, que no aparece en la lista del negocio. Responde otra vez al cliente sin inventar precios: si un precio no está escrito, di que el dueño lo confirma.`,
    ),
  ])
  const second = parseActions(retry.text)
  if (inventedPrices(second.text, source).length === 0) {
    return { completion: retry, parsed: second }
  }
  return {
    completion: retry,
    parsed: { text: PRICE_FROM_OWNER, actions: [{ kind: 'gap', topic: 'precios que faltan' }] },
  }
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
