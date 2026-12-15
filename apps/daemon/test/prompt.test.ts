import { describe, expect, it } from 'vitest'
import { buildMessages, buildSystemPrompt } from '../src/agent/prompt.ts'
import { fakeBusiness } from './fixtures.ts'

const now = Date.parse('2026-12-16T15:30:00Z')

describe('prompt', () => {
  it('includes the business facts, date and booking link', () => {
    const prompt = buildSystemPrompt({
      business: fakeBusiness(),
      customerName: 'Ana',
      now,
      bookingUrl: 'http://localhost:4321/r/la-espiga',
      upcoming: [
        {
          date: '2026-12-16',
          weekday: 3,
          slots: [{ startsAt: Date.parse('2026-12-16T16:00:00Z'), endsAt: 0, label: '11:00' }],
        },
      ],
    })
    expect(prompt).toContain('Lucía')
    expect(prompt).toContain('Panadería La Espiga')
    expect(prompt).toContain('Torta de chocolate')
    expect(prompt).toContain('miércoles 16 de diciembre')
    expect(prompt).toContain('http://localhost:4321/r/la-espiga')
    expect(prompt).toContain('11:00')
  })

  it('leaves out empty sections and the agenda when booking is off', () => {
    const prompt = buildSystemPrompt({
      business: fakeBusiness({ address: '', bookingEnabled: false }),
      customerName: '',
      now,
      bookingUrl: null,
      upcoming: [],
    })
    expect(prompt).not.toContain('## Dirección')
    expect(prompt).not.toContain('## Citas')
  })

  it('maps history to chat roles and appends the new message', () => {
    const messages = buildMessages({
      business: fakeBusiness(),
      customerName: 'Ana',
      now,
      bookingUrl: null,
      upcoming: [],
      history: [
        { author: 'customer', body: 'hola' },
        { author: 'assistant', body: 'hola, ¿en qué te ayudo?' },
        { author: 'owner', body: 'ya te lo separo' },
      ],
      incoming: '¿tienen pan?',
    })
    expect(messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'assistant', 'user'])
    expect(messages.at(-1)?.content).toBe('¿tienen pan?')
  })
})
