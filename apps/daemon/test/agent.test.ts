import type { Contact } from '@ws-agents/core/schema'
import pino from 'pino'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStore, Outbox } from '../src/agent/agent.ts'
import { Agent, dropTrailingCustomer } from '../src/agent/agent.ts'
import type { ChatFn, ChatMessage } from '../src/agent/llm.ts'
import { fakeBusiness } from './fixtures.ts'

const JID = '570000000002@s.whatsapp.net'
const NOW = Date.parse('2026-12-16T15:30:00Z')

function setup(business = fakeBusiness()) {
  const contacts = new Map<string, Contact>()
  const stored: { author: string; body: string; contactId: string }[] = []
  const store: AgentStore = {
    business: async () => business,
    contact: async (id) => contacts.get(id),
    upsertContact: async (businessId, jid, phone, pushName) => {
      const existing = [...contacts.values()].find((contact) => contact.jid === jid)
      if (existing) {
        return existing
      }
      const contact: Contact = {
        id: `c${contacts.size + 1}`,
        businessId,
        jid,
        phone,
        name: '',
        pushName,
        notes: '',
        botPausedUntil: null,
        lastMessageAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      }
      contacts.set(contact.id, contact)
      return contact
    },
    pauseContact: async (id, until) => {
      const contact = contacts.get(id)
      if (contact) {
        contact.botPausedUntil = until
      }
    },
    addMessage: async (input) => {
      stored.push({ author: input.author, body: input.body, contactId: input.contactId })
    },
    history: async (contactId, limit) =>
      stored
        .filter((message) => message.contactId === contactId)
        .slice(-limit)
        .map((message) => ({ author: message.author as 'customer', body: message.body })),
    upcomingSlots: async () => [],
  }
  const sent: { jid: string; text: string }[] = []
  const outbox: Outbox = {
    sendText: async (jid, text) => {
      sent.push({ jid, text })
      return `out-${sent.length}`
    },
    setTyping: async () => undefined,
  }
  const prompts: ChatMessage[][] = []
  const chat = vi.fn<ChatFn>(async (messages) => {
    prompts.push(messages)
    return { text: '**Claro**, tenemos pan.', model: 'test:free' }
  })
  const agent = new Agent({
    businessId: business.id,
    store,
    chat,
    outbox,
    options: { publicAppUrl: 'http://localhost:4321', historyLimit: 10, ownerPauseMinutes: 60, debounceMs: 1000 },
    logger: pino({ level: 'silent' }),
    now: () => NOW,
  })
  return { agent, sent, stored, prompts, chat, contacts }
}

const text = (value: string) => ({
  jid: JID,
  phone: '570000000002',
  pushName: 'Ana',
  inbound: { kind: 'text' as const, text: value },
  waId: null,
})

describe('Agent', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('answers several quick messages once, in WhatsApp format', async () => {
    const { agent, sent, stored, prompts } = setup()
    await agent.onInbound(text('hola'))
    await agent.onInbound(text('tienen pan?'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toEqual([{ jid: JID, text: '*Claro*, tenemos pan.' }])
    expect(prompts[0]?.at(-1)).toEqual({ role: 'user', content: 'hola\ntienen pan?' })
    // The incoming messages go once, as the last turn, not also in the history.
    expect(prompts[0]?.filter((message) => message.content.includes('hola'))).toHaveLength(1)
    expect(stored.map((message) => message.author)).toEqual(['customer', 'customer', 'assistant'])
  })

  it('stays quiet when the assistant is off', async () => {
    const { agent, sent, stored } = setup(fakeBusiness({ botEnabled: false }))
    await agent.onInbound(text('hola'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toEqual([])
    expect(stored).toHaveLength(1)
  })

  it('lets the owner take over a chat', async () => {
    const { agent, sent, stored, contacts } = setup()
    await agent.onOwnerMessage({ jid: JID, phone: '570000000002', text: 'Hola Ana, ya te atiendo', waId: 'owner-1' })
    expect([...contacts.values()][0]?.botPausedUntil).toBe(NOW + 60 * 60_000)
    await agent.onInbound(text('gracias'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toEqual([])
    expect(stored.map((message) => message.author)).toEqual(['owner', 'customer'])
  })

  it('does not mistake its own replies for the owner', async () => {
    const { agent, contacts } = setup()
    await agent.onInbound(text('hola'))
    await vi.advanceTimersByTimeAsync(1000)
    await agent.onOwnerMessage({ jid: JID, phone: '', text: '*Claro*, tenemos pan.', waId: 'out-1' })
    expect([...contacts.values()][0]?.botPausedUntil).toBeNull()
  })

  it('sends one holding reply when no model answers', async () => {
    const { agent, sent, chat } = setup()
    chat.mockRejectedValue(new Error('all rate limited'))
    await agent.onInbound(text('hola'))
    await vi.advanceTimersByTimeAsync(1000)
    await agent.onInbound(text('hola?'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent.map((message) => message.text)).toEqual(['Gracias por escribirnos. En un momento te respondemos.'])
  })

  it('labels a voice note so the model can ask for text', async () => {
    const { agent, prompts } = setup()
    await agent.onInbound({ ...text(''), inbound: { kind: 'media', media: 'audio', caption: '' } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(prompts[0]?.at(-1)?.content).toBe('[El cliente envió una nota de voz]')
  })
})

describe('dropTrailingCustomer', () => {
  it('removes only trailing customer messages, up to the count', () => {
    const items = [{ author: 'customer' }, { author: 'assistant' }, { author: 'customer' }, { author: 'customer' }]
    expect(dropTrailingCustomer(items, 5)).toEqual([{ author: 'customer' }, { author: 'assistant' }])
    expect(dropTrailingCustomer(items, 1)).toHaveLength(3)
  })
})
