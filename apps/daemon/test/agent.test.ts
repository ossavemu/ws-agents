import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { defaultWindows, zonedToUtc } from '@ws-agents/core/booking'
import type { Db } from '@ws-agents/core/db'
import { createDb, migrateDb } from '@ws-agents/core/db'
import type { Business } from '@ws-agents/core/schema'
import {
  appointments,
  availability,
  businesses,
  contacts,
  franchises,
  knowledgeGaps,
  messages,
} from '@ws-agents/core/schema'
import { eq, sql } from 'drizzle-orm'
import pino from 'pino'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Outbox } from '../src/agent/agent.ts'
import { Agent, FALLBACK_REPLY, dropTrailingCustomer } from '../src/agent/agent.ts'
import type { ChatFn, ChatMessage } from '../src/agent/llm.ts'
import type { MediaReader } from '../src/agent/media.ts'
import { Store } from '../src/store.ts'
import { fakeBusiness } from './fixtures.ts'

// Synthetic people and shop. Wednesday 2026-12-16, 10:30 in Bogotá.
const CUSTOMER_PHONE = '570000000002'
const JID = `${CUSTOMER_PHONE}@s.whatsapp.net`
const OWNER_JID = '570000000001@s.whatsapp.net'
const NOW = Date.parse('2026-12-16T15:30:00Z')
const TZ = 'America/Bogota'
const THU_9 = zonedToUtc('2026-12-17', 9 * 60, TZ)
const THU_11 = zonedToUtc('2026-12-17', 11 * 60, TZ)

let dir: string
let db: Db
let store: Store

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'ws-agents-agent-'))
  db = createDb(`file:${path.join(dir, 'test.db')}`)
  await migrateDb(db)
  store = new Store(db)
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

async function setup(patch: Partial<Business> = {}, media?: MediaReader) {
  for (const table of [knowledgeGaps, messages, appointments, contacts, availability, businesses, franchises]) {
    await db.delete(table)
  }
  const business = fakeBusiness(patch)
  if (business.franchiseId) {
    await db.insert(franchises).values({ id: business.franchiseId, name: 'Red Norte', maxSessions: 3 })
  }
  await db.insert(businesses).values(business)
  await db
    .insert(availability)
    .values(defaultWindows().map((window, i) => ({ id: `w${i}`, businessId: business.id, ...window })))
  const sent: { jid: string; text: string }[] = []
  const outbox: Outbox = {
    sendText: async (jid, text) => {
      sent.push({ jid, text })
      return `out-${sent.length}`
    },
    setTyping: async () => undefined,
  }
  const prompts: ChatMessage[][] = []
  const replies: string[] = []
  const chat = vi.fn<ChatFn>(async (prompt) => {
    prompts.push(prompt)
    return { text: replies.shift() ?? '**Claro**, tenemos pan.', model: 'test:free' }
  })
  const agent = new Agent({
    businessId: business.id,
    store,
    chat,
    media,
    outbox,
    options: { publicAppUrl: 'http://localhost:4321', historyLimit: 10, ownerPauseMinutes: 60, debounceMs: 1000 },
    logger: pino({ level: 'silent' }),
    now: () => Date.now(),
  })
  /** Customer writes, the debounce passes, the agent answers. */
  const say = async (value: string) => {
    await agent.onInbound(text(value))
    await vi.advanceTimersByTimeAsync(1000)
  }
  const toCustomer = () => sent.filter((message) => message.jid === JID).map((message) => message.text)
  const toOwner = () => sent.filter((message) => message.jid === OWNER_JID).map((message) => message.text)
  const booked = () => db.select().from(appointments).where(eq(appointments.status, 'booked'))
  const contact = async () => db.query.contacts.findFirst({ where: eq(contacts.jid, JID) })
  const authors = async () =>
    (
      await db
        .select({ author: messages.author })
        .from(messages)
        .orderBy(sql`rowid`)
    ).map((message) => message.author)
  return { agent, sent, prompts, replies, chat, say, toCustomer, toOwner, booked, contact, authors }
}

const voice = {
  kind: 'media' as const,
  media: 'audio' as const,
  caption: '',
  mimetype: 'audio/ogg',
  fileName: '',
  bytes: 5,
}

const text = (value: string) => ({
  jid: JID,
  phone: CUSTOMER_PHONE,
  pushName: 'Ana',
  inbound: { kind: 'text' as const, text: value },
  waId: null,
})

describe('Agent', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('answers several quick messages once, in WhatsApp format', async () => {
    const t = await setup()
    await t.agent.onInbound(text('hola'))
    await t.agent.onInbound(text('tienen pan?'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.toCustomer()).toEqual(['*Claro*, tenemos pan.'])
    expect(t.prompts[0]?.at(-1)).toEqual({ role: 'user', content: 'hola\ntienen pan?' })
    // The incoming messages go once, as the last turn, not also in the history.
    expect(t.prompts[0]?.filter((message) => message.content.includes('hola'))).toHaveLength(1)
    expect(await t.authors()).toEqual(['customer', 'customer', 'assistant'])
  })

  it('notes what it could not answer for the owner, and never shows the tag', async () => {
    const t = await setup()
    t.replies.push('No tengo ese dato, el dueño te confirma. [[FALTA envíos a domicilio]]')
    await t.say('¿hacen envíos?')
    t.replies.push('Tampoco lo sé, te confirma el dueño. [[FALTA Envíos a Domicilio]]')
    await t.say('¿y a la colonia Roma?')
    expect(t.toCustomer()).toEqual(['No tengo ese dato, el dueño te confirma.', 'Tampoco lo sé, te confirma el dueño.'])
    expect(await store.openGaps('biz-1')).toMatchObject([
      { topic: 'envíos a domicilio', count: 2, question: '¿y a la colonia Roma?', resolvedAt: null },
    ])
  })

  it('stays quiet when the assistant is off', async () => {
    const t = await setup({ botEnabled: false })
    await t.say('hola')
    expect(t.sent).toEqual([])
    expect(await t.authors()).toEqual(['customer'])
  })

  it('lets the owner take over a chat', async () => {
    const t = await setup()
    await t.agent.onOwnerMessage({ jid: JID, phone: CUSTOMER_PHONE, text: 'Hola Ana, ya te atiendo', waId: 'o-1' })
    expect((await t.contact())?.botPausedUntil).toBe(NOW + 60 * 60_000)
    await t.say('gracias')
    expect(t.sent).toEqual([])
    expect(await t.authors()).toEqual(['owner', 'customer'])
  })

  it('does not treat the owner’s personal number as a customer', async () => {
    const t = await setup()
    await t.agent.onInbound({ ...text('ok, gracias'), jid: OWNER_JID, phone: '570000000001' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.sent).toEqual([])
    expect(await t.authors()).toEqual([])
  })

  it('sends one holding reply when no model answers', async () => {
    const t = await setup()
    t.chat.mockRejectedValue(new Error('all rate limited'))
    await t.say('hola')
    await t.say('hola?')
    expect(t.toCustomer()).toEqual([FALLBACK_REPLY])
  })

  it('labels a voice note so the model can ask for text', async () => {
    const t = await setup()
    await t.agent.onInbound({ ...text(''), inbound: voice, download: async () => Buffer.from('audio') })
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.prompts[0]?.at(-1)?.content).toBe('[El cliente envió una nota de voz]')
  })

  it('answers what a voice note says when a reader is set up', async () => {
    const reads: string[] = []
    const t = await setup({}, async (_businessId, file) => {
      reads.push(`${file.kind} ${(await file.download()).toString()}`)
      return '[Nota de voz del cliente]: "¿tienen pan integral?"'
    })
    await t.agent.onInbound({ ...text(''), inbound: voice, download: async () => Buffer.from('audio') })
    await vi.advanceTimersByTimeAsync(1000)
    expect(reads).toEqual(['audio audio'])
    expect(t.prompts[0]?.at(-1)?.content).toBe('[Nota de voz del cliente]: "¿tienen pan integral?"')
  })

  it('shows the model the free slots with their dates', async () => {
    const t = await setup()
    await t.say('quiero una cita')
    const system = t.prompts[0]?.[0]?.content ?? ''
    expect(system).toContain('jueves 17 de diciembre [2026-12-17]: 09:00, 09:30')
    expect(system).toContain('[[RESERVAR AAAA-MM-DD HH:MM | Nombre]]')
  })

  it('books a slot the model picked, confirms it and tells the owner', async () => {
    const t = await setup()
    t.replies.push('¡Perfecto, Ana!\n[[RESERVAR 2026-12-17 09:00 | Ana Prueba]]')
    await t.say('el jueves a las 9, soy Ana Prueba')
    expect(t.toCustomer()).toEqual([
      '¡Perfecto, Ana!\n\n✅ Listo, tu cita quedó para el *jueves 17 de diciembre, 09:00*.',
    ])
    const [row] = await t.booked()
    expect(row).toMatchObject({ startsAt: THU_9, customerName: 'Ana Prueba', source: 'assistant' })
    expect(row?.customerPhone).toBe(CUSTOMER_PHONE)
    expect(t.toOwner()).toEqual([
      '📅 Nueva cita por WhatsApp: Ana Prueba (+570000000002), jueves 17 de diciembre, 09:00.',
    ])
    expect((await t.contact())?.name).toBe('Ana Prueba')
  })

  it('offers other times when the slot is taken, without booking or notifying', async () => {
    const t = await setup()
    t.replies.push('[[RESERVAR 2026-12-17 09:00 | Ana]]', 'Te lo agendo.\n[[RESERVAR 2026-12-17 09:00 | Ana]]')
    await t.say('jueves 9')
    t.sent.length = 0
    await t.say('jueves 9 otra vez')
    expect(t.toCustomer()[0]).toMatch(
      /^Uy, ese horario ya no está disponible\. Tengo libre: \*jueves 17 de diciembre, 09:30\*/,
    )
    expect(t.toOwner()).toEqual([])
    expect(await t.booked()).toHaveLength(1)
  })

  it('refuses times outside the weekly hours', async () => {
    const t = await setup()
    t.replies.push('Listo.\n[[RESERVAR 2026-12-17 13:00 | Ana]]')
    await t.say('a la 1')
    expect(t.toCustomer()[0]).toMatch(/^Uy, ese horario ya no está disponible/)
    expect(await t.booked()).toHaveLength(0)
  })

  it('cancels and reschedules the customer’s booking', async () => {
    const t = await setup()
    t.replies.push('[[RESERVAR 2026-12-17 09:00 | Ana]]')
    await t.say('jueves 9')
    t.replies.push('Claro.\n[[CANCELAR]]\n[[RESERVAR 2026-12-17 11:00 | Ana]]')
    await t.say('mejor a las 11')
    expect(t.toCustomer().at(-1)).toBe('Claro.\n\n✅ Listo, cambié tu cita para el *jueves 17 de diciembre, 11:00*.')
    expect((await t.booked()).map((row) => row.startsAt)).toEqual([THU_11])
    // The prompt of the second turn listed the customer's booking.
    expect(t.prompts[1]?.[0]?.content).toContain('Citas que ya tiene este cliente: jueves 17 de diciembre, 09:00.')
    t.replies.push('Listo.\n[[CANCELAR]]')
    await t.say('cancela todo')
    expect(t.toCustomer().at(-1)).toBe('Listo.\n\nListo, cancelé tu cita del *jueves 17 de diciembre, 11:00*.')
    expect(await t.booked()).toHaveLength(0)
    t.replies.push('[[CANCELAR]]')
    await t.say('cancela')
    expect(t.toCustomer().at(-1)).toBe('No encontré citas próximas a tu nombre.')
  })

  it('hands the chat to the owner and goes quiet', async () => {
    const t = await setup()
    t.replies.push('Lo siento mucho, el dueño te escribe enseguida.\n[[DUEÑO]]')
    await t.say('el pan llegó duro, quiero hablar con alguien')
    expect(t.toCustomer()).toEqual(['Lo siento mucho, el dueño te escribe enseguida.'])
    expect(t.toOwner()[0]).toContain('necesita hablar contigo')
    expect(t.toOwner()[0]).toContain('el pan llegó duro')
    await t.say('hola?')
    expect(t.toCustomer()).toHaveLength(1)
  })

  it('passes insults to the owner without asking the model', async () => {
    const t = await setup()
    await t.say('eres un bot inútil, idiota, no sirves para nada')
    expect(t.chat).not.toHaveBeenCalled()
    expect(t.toCustomer()).toEqual(['Entiendo tu molestia. Le aviso al dueño para que te escriba personalmente.'])
    expect(t.toOwner()[0]).toContain('necesita hablar contigo')
    expect((await t.contact())?.flag).toBe('Escribió con groserías: atiéndelo tú')
    // The owner has the chat now.
    await t.say('hola?')
    expect(t.toCustomer()).toHaveLength(1)
  })

  it('ignores a spammer for a week but keeps their messages', async () => {
    const t = await setup()
    await t.say('🔥 GANA DINERO DESDE CASA 🔥 inversión garantizada, escríbeme bit.ly/xyz12 promo')
    expect(t.sent).toEqual([])
    const contact = await t.contact()
    expect(contact?.flag).toBe('Envió publicidad o enlaces sospechosos')
    // The debounce adds a second before the turn runs.
    expect(contact?.blockedUntil).toBe(NOW + 1000 + 7 * 86_400_000)
    await t.agent.onInbound({ ...text('mira esto'), inbound: voice })
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.sent).toEqual([])
    expect(t.chat).not.toHaveBeenCalled()
    expect(await t.authors()).toEqual(['customer', 'customer'])
  })

  it('answers again once the block is lifted', async () => {
    const t = await setup()
    await t.say('🔥 GANA DINERO DESDE CASA 🔥 inversión garantizada, escríbeme bit.ly/xyz12 promo')
    await store.flagContact((await t.contact())!.id, '', null)
    await t.say('¿a qué hora abren?')
    expect(t.toCustomer()).toEqual(['*Claro*, tenemos pan.'])
  })

  it('steers off-topic requests back to the shop with a fixed answer', async () => {
    const t = await setup()
    await t.say('escríbeme un código en python para ordenar una lista')
    expect(t.chat).not.toHaveBeenCalled()
    expect(t.toCustomer()[0]).toContain('Panadería La Espiga')
  })

  it('stops answering when the trial ends and tells the owner once', async () => {
    const t = await setup({ status: 'trial', trialEndsAt: NOW - 1000 })
    await t.say('hola, ¿tienen pan?')
    await t.say('¿hola?')
    expect(t.toCustomer()).toEqual([])
    expect(t.chat).not.toHaveBeenCalled()
    expect(t.toOwner()).toHaveLength(1)
    expect(t.toOwner()[0]).toContain('Terminó tu prueba')
    // The customer's messages are still kept for the owner.
    expect(await t.authors()).toEqual(['customer', 'customer'])
  })

  it('answers during the trial', async () => {
    const t = await setup({ status: 'trial', trialEndsAt: NOW + 86_400_000 })
    await t.say('hola, ¿tienen pan?')
    expect(t.toCustomer()).toHaveLength(1)
  })

  it('follows the franchise: on while it is active, off when it is suspended', async () => {
    const t = await setup({ franchiseId: 'fr-1', status: 'trial', trialEndsAt: null })
    await t.say('hola, ¿tienen pan?')
    expect(t.toCustomer()).toHaveLength(1)
    await db.update(franchises).set({ status: 'suspended' }).where(eq(franchises.id, 'fr-1'))
    await t.say('¿y torta?')
    expect(t.toCustomer()).toHaveLength(1)
    expect(t.toOwner().at(-1)).toContain('pausada')
  })

  it('never shows tags to the customer', async () => {
    const t = await setup()
    t.replies.push('Hola [[ALGO RARO]] ¿en qué te ayudo?')
    await t.say('hola')
    expect(t.toCustomer()).toEqual(['Hola ¿en qué te ayudo?'])
  })
})

/** A booking for Thursday 9:00 made three days ago, from the web page (no contact yet). */
const bookThursday = async (patch: Partial<typeof appointments.$inferInsert> = {}) => {
  await db.insert(appointments).values({
    id: 'apt-1',
    businessId: 'biz-1',
    contactId: null,
    customerName: 'Ana Prueba',
    customerPhone: CUSTOMER_PHONE,
    startsAt: THU_9,
    endsAt: THU_9 + 30 * 60_000,
    source: 'web',
    createdAt: NOW - 3 * 86_400_000,
    ...patch,
  })
}
const row = async () => db.query.appointments.findFirst({ where: eq(appointments.id, 'apt-1') })

describe('Agent reminders', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('sends the day-before reminder once, to the booked phone, and keeps it in the chat', async () => {
    const t = await setup()
    await bookThursday()
    expect(await t.agent.remindDue(NOW)).toBe(1)
    expect(await t.agent.remindDue(NOW + 60_000)).toBe(0)
    expect(t.toCustomer()).toEqual([
      'Hola Ana, soy Lucía de *Panadería La Espiga*. Te recuerdo tu cita del *jueves 17 de diciembre, 09:00*. ¿Nos confirmas? Responde *SÍ* para confirmar o *CANCELAR* si no puedes venir.',
    ])
    expect((await row())?.reminderStage).toBe(1)
    expect(await t.authors()).toEqual(['assistant'])
  })

  it('confirms the booking when the customer answers yes', async () => {
    const t = await setup()
    await bookThursday()
    await t.agent.remindDue(NOW)
    t.replies.push('¡Perfecto, te esperamos!\n[[CONFIRMAR]]')
    await t.say('sí')
    expect(t.toCustomer().at(-1)).toBe('¡Perfecto, te esperamos!')
    expect((await row())?.confirmedAt).toBe(NOW + 1000)
    // The model saw the reminder it is answering.
    expect(
      t.prompts[0]?.some((message) => message.role === 'assistant' && message.content.includes('Te recuerdo tu cita')),
    ).toBe(true)
    expect(t.prompts[0]?.[0]?.content).toContain('[[CONFIRMAR]]')
  })

  it('cancels and tells the owner when the customer cannot come', async () => {
    const t = await setup()
    await bookThursday()
    await t.agent.remindDue(NOW)
    t.replies.push('Listo, la cancelo.\n[[CANCELAR]]')
    await t.say('CANCELAR')
    expect((await row())?.status).toBe('cancelled')
    expect(t.toOwner().at(-1)).toContain('canceló su cita el jueves 17 de diciembre, 09:00')
  })

  it('says only where to go the same day once confirmed', async () => {
    const t = await setup()
    await bookThursday({ reminderStage: 1, confirmedAt: NOW })
    const sameDay = THU_9 - 2 * 3_600_000
    vi.setSystemTime(sameDay)
    expect(await t.agent.remindDue(sameDay)).toBe(1)
    expect(t.toCustomer()).toEqual([
      'Hola Ana, te esperamos hoy a las *09:00* en *Panadería La Espiga*. Estamos en Calle 10 # 20-30.',
    ])
    expect((await row())?.reminderStage).toBe(2)
  })

  it('sends nothing when the assistant cannot answer, and keeps the reminder for later', async () => {
    const t = await setup({ status: 'trial', trialEndsAt: NOW - 1000 })
    await bookThursday()
    expect(await t.agent.remindDue(NOW)).toBe(0)
    expect(t.sent).toEqual([])
    expect((await row())?.reminderStage).toBe(0)
  })

  it('skips a blocked contact', async () => {
    const t = await setup()
    await t.agent.onInbound(text('hola'))
    const id = (await t.contact())!.id
    await db
      .update(contacts)
      .set({ blockedUntil: NOW + 86_400_000 })
      .where(eq(contacts.id, id))
    await bookThursday({ contactId: id })
    expect(await t.agent.remindDue(NOW)).toBe(0)
    expect(t.toCustomer()).toEqual([])
  })

  it('ignores cancelled bookings', async () => {
    const t = await setup()
    await bookThursday({ status: 'cancelled' })
    expect(await t.agent.remindDue(NOW)).toBe(0)
  })
})

describe('dropTrailingCustomer', () => {
  it('removes only trailing customer messages, up to the count', () => {
    const items = [{ author: 'customer' }, { author: 'assistant' }, { author: 'customer' }, { author: 'customer' }]
    expect(dropTrailingCustomer(items, 5)).toEqual([{ author: 'customer' }, { author: 'assistant' }])
    expect(dropTrailingCustomer(items, 1)).toHaveLength(3)
  })
})
