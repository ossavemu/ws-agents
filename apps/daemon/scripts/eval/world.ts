/**
 * The world the sales evaluation runs in: invented Mexican businesses, a fixed clock, an
 * in-memory agenda and one function that plays a customer turn through the real
 * `runTurn`. Nothing reaches WhatsApp or the database.
 */
import type { Day } from '@ws-agents/core/booking'
import { defaultWindows, describeInstant, listSlots, localDate, minuteLabel, zonedToUtc } from '@ws-agents/core/booking'
import type { Appointment, Business } from '@ws-agents/core/schema'
import type { Action } from '../../src/agent/actions.ts'
import { followUpInstruction } from '../../src/agent/followup.ts'
import type { ChatFn, ChatMessage } from '../../src/agent/llm.ts'
import type { HistoryItem } from '../../src/agent/prompt.ts'
import { buildMessages } from '../../src/agent/prompt.ts'
import { toWhatsApp } from '../../src/agent/text.ts'
import { AGENDA_DAYS, runTurn, withoutInventedPrices } from '../../src/agent/turn.ts'

export const TZ = 'America/Mexico_City'
/** Tuesday 15 December 2026, 11:00 in Mexico City. */
export const NOW = zonedToUtc('2026-12-15', 11 * 60, TZ)
export const TODAY = '2026-12-15'
export const TOMORROW = '2026-12-16'
/** Taken in every agenda, to see the assistant refuse a busy hour. */
export const BUSY = { date: TOMORROW, minute: 12 * 60 }

export function business(patch: Partial<Business>): Business {
  return {
    id: 'eval',
    ownerId: 'eval',
    name: '',
    slug: 'eval',
    description: '',
    offering: '',
    hours: 'Lunes a sábado de 9:00 a 18:00, comida de 13:00 a 14:00. Domingo cerrado.',
    address: 'Av. Juárez 120, Col. Centro, Puebla',
    ownerPhone: '',
    assistantName: 'Lucía',
    tone: 'cercano',
    extraInstructions: '',
    botEnabled: true,
    bookingEnabled: true,
    timezone: TZ,
    slotMinutes: 60,
    franchiseId: null,
    status: 'active',
    trialEndsAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  }
}

const lines = (...items: string[]) => items.join('\n')

/** Ten invented businesses across the verticals Clientfy sells to. */
export const BUSINESSES = {
  salon: business({
    name: 'Estética Brisa',
    description: 'Estética para dama y caballero.',
    offering: lines(
      'Corte de dama: $250',
      'Corte de caballero: $150',
      'Manicure: $200',
      'Pedicure',
      'Tinte desde $600',
    ),
  }),
  barber: business({
    name: 'Barbería El Compa',
    assistantName: 'Toño',
    tone: 'divertido',
    description: 'Barbería clásica con cortes y arreglo de barba.',
    offering: lines('Corte: $180', 'Arreglo de barba: $120', 'Corte + barba: $260', 'Corte para niño: $140'),
    slotMinutes: 30,
  }),
  nails: business({
    name: 'Nails Lupita',
    description: 'Uñas acrílicas, gelish y pedicure spa.',
    offering: lines(
      'Gelish en manos: $280',
      'Uñas acrílicas desde $450',
      'Pedicure spa: $350',
      'Retiro de acrílico: $150',
    ),
    slotMinutes: 90,
  }),
  dentist: business({
    name: 'Consultorio Dental Sonrisa',
    assistantName: 'Andrea',
    tone: 'formal',
    description: 'Odontología general. La primera consulta incluye revisión y diagnóstico.',
    offering: lines(
      'Consulta de valoración: $400',
      'Limpieza dental: $700',
      'Resina por pieza desde $900',
      'Blanqueamiento',
    ),
    slotMinutes: 60,
  }),
  garage: business({
    name: 'Taller Mecánico Los Volcanes',
    assistantName: 'Martín',
    tone: 'formal',
    description: 'Servicio y reparación de autos.',
    offering: lines('Afinación mayor: $1,800', 'Cambio de aceite: $650', 'Diagnóstico por computadora: $400'),
    slotMinutes: 120,
  }),
  vet: business({
    name: 'Veterinaria Patitas',
    description: 'Consulta, vacunas y estética canina.',
    offering: lines('Consulta: $350', 'Vacuna antirrábica: $250', 'Baño perro chico: $200', 'Baño perro grande: $350'),
  }),
  bakery: business({
    name: 'Panadería La Concha Dorada',
    description: 'Pan dulce recién hecho todos los días.',
    offering: lines('Concha: $15', 'Oreja: $18', 'Rosca de reyes chica: $280', 'Pastel de tres leches: $420'),
    bookingEnabled: false,
  }),
  taqueria: business({
    name: 'Taquería El Güero',
    assistantName: 'Güero',
    tone: 'divertido',
    description: 'Tacos al pastor y de suadero. Pedidos para recoger.',
    offering: lines('Taco al pastor: $18', 'Taco de suadero: $20', 'Gringa: $55', 'Refresco: $25'),
    hours: 'Todos los días de 18:00 a 23:00.',
    bookingEnabled: false,
  }),
  florist: business({
    name: 'Florería Jacaranda',
    description: 'Arreglos florales para toda ocasión.',
    offering: lines('Ramo de 12 rosas: $650', 'Arreglo de girasoles: $480', 'Arreglo grande para evento'),
    bookingEnabled: false,
  }),
  boutique: business({
    name: 'Boutique Valeria',
    description: 'Ropa casual para dama.',
    offering: lines('Blusa de lino: $390', 'Jeans de mezclilla: $590', 'Vestido floreado: $690'),
    bookingEnabled: false,
  }),
} satisfies Record<string, Business>

export type BusinessKey = keyof typeof BUSINESSES

/** The agenda every booking business sees: default hours, tomorrow at 12:00 taken. */
export function agenda(biz: Business, extraBusy: number[] = []): Day[] {
  const minutes = biz.slotMinutes * 60_000
  const busy = [zonedToUtc(BUSY.date, BUSY.minute, TZ), ...extraBusy].map((startsAt) => ({
    startsAt,
    endsAt: startsAt + 60 * 60_000,
  }))
  return listSlots({
    windows: defaultWindows(),
    slotMinutes: biz.slotMinutes,
    timeZone: TZ,
    fromDate: localDate(NOW, TZ),
    days: AGENDA_DAYS,
    busy,
    now: NOW,
    minLeadMinutes: 60,
  }).map((day) => ({ ...day, slots: day.slots.filter((slot) => slot.endsAt - slot.startsAt === minutes) }))
}

export type Booked = { date: string; label: string; name: string }

export type Reply = {
  text: string
  actions: Action[]
  /** The business data and assistant turns the reply may take prices from. */
  source: string
  slots: Day[]
  booked: Booked | null
  cancelled: boolean
  model: string
  ms: number
}

/** A customer that already has a booking, for rescheduling and cancelling. */
export type Existing = { date: string; minute: number }

export type Chat = {
  biz: Business
  history: HistoryItem[]
  slots: Day[]
  existing: Existing | null
  bookings: Booked[]
}

export function newChat(key: BusinessKey, existing: Existing | null = null): Chat {
  const biz = BUSINESSES[key]
  const taken = existing ? [zonedToUtc(existing.date, existing.minute, TZ)] : []
  return { biz, history: [], slots: biz.bookingEnabled ? agenda(biz, taken) : [], existing, bookings: [] }
}

function appointment(chat: Chat, existing: Existing): Appointment {
  const startsAt = zonedToUtc(existing.date, existing.minute, TZ)
  return {
    id: 'existing',
    businessId: chat.biz.id,
    contactId: 'customer',
    customerName: 'Cliente Prueba',
    customerPhone: '',
    startsAt,
    endsAt: startsAt + chat.biz.slotMinutes * 60_000,
    status: 'booked',
    note: '',
    source: 'assistant',
    reminderStage: 0,
    confirmedAt: null,
    createdAt: 0,
  }
}

function sourceOf(messages: ChatMessage[]): string {
  return messages
    .filter((message) => message.role !== 'user')
    .map((message) => message.content)
    .join('\n')
}

/** One customer message through the real turn; the reply is added to the chat. */
export async function customerSays(chatFn: ChatFn, chat: Chat, incoming: string, customerName = ''): Promise<Reply> {
  let source = ''
  let model = ''
  const recording: ChatFn = async (messages) => {
    source = sourceOf(messages)
    const completion = await chatFn(messages)
    model = completion.model
    return completion
  }
  let booked: Booked | null = null
  let cancelled = false
  const started = Date.now()
  const result = await runTurn(
    {
      chat: recording,
      store: {
        freeSlots: async () => chat.slots,
        upcomingFor: async () => (chat.existing ? [appointment(chat, chat.existing)] : []),
      },
      publicAppUrl: 'https://example.com',
    },
    {
      business: chat.biz,
      customer: { id: 'customer', phone: '', name: customerName },
      history: [...chat.history],
      incoming,
      now: NOW,
    },
    {
      book: async ({ startsAt, name }) => {
        const slot = chat.slots.flatMap((day) => day.slots).find((item) => item.startsAt === startsAt)
        if (!slot) return { ok: false }
        booked = { date: localDate(startsAt, TZ), label: slot.label, name }
        chat.bookings.push(booked)
        // The slot is gone for the rest of the chat.
        chat.slots = chat.slots.map((day) => ({ ...day, slots: day.slots.filter((item) => item !== slot) }))
        return { ok: true, id: `b${chat.bookings.length}` }
      },
      cancel: async () => {
        if (!chat.existing) return null
        cancelled = true
        const startsAt = zonedToUtc(chat.existing.date, chat.existing.minute, TZ)
        chat.existing = null
        return startsAt
      },
      confirm: async () => (chat.existing ? zonedToUtc(chat.existing.date, chat.existing.minute, TZ) : null),
      handoff: async () => {},
      gap: async () => {},
    },
  )
  chat.history.push({ author: 'customer', body: incoming }, { author: 'assistant', body: result.text })
  return {
    text: result.text,
    actions: result.actions,
    source: source || sourceOf(buildMessages(promptInput(chat, incoming))),
    slots: chat.slots,
    booked,
    cancelled,
    model: model || result.model,
    ms: Date.now() - started,
  }
}

function promptInput(chat: Chat, incoming: string) {
  return {
    business: chat.biz,
    customerName: '',
    history: chat.history,
    incoming,
    now: NOW,
    bookingUrl: chat.biz.bookingEnabled ? 'https://example.com/r/eval' : null,
    upcoming: chat.slots,
  }
}

/** The follow-up the assistant writes after the customer went quiet. */
export async function followUp(chatFn: ChatFn, chat: Chat, stage: 1 | 2): Promise<Reply> {
  const messages = buildMessages(promptInput(chat, followUpInstruction(stage)))
  const started = Date.now()
  const { completion, parsed } = await withoutInventedPrices(chatFn, messages)
  const text = toWhatsApp(parsed.text)
  chat.history.push({ author: 'assistant', body: text })
  return {
    text,
    actions: parsed.actions,
    source: sourceOf(messages),
    slots: chat.slots,
    booked: null,
    cancelled: false,
    model: completion.model,
    ms: Date.now() - started,
  }
}

export function describe(date: string, minute: number): string {
  return describeInstant(zonedToUtc(date, minute, TZ), TZ)
}

export { minuteLabel }
