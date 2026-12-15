import type { KnowledgeGap } from '@ws-agents/core/schema'
import { describe, expect, it, vi } from 'vitest'
import { buildCoachMessages, runCoach } from '../src/agent/coach.ts'
import type { ChatFn } from '../src/agent/llm.ts'
import { fakeBusiness } from './fixtures.ts'

// Synthetic shop and question.
const business = fakeBusiness({ offering: 'Concha: $15\nPastel de chocolate: $350' })
const gap: KnowledgeGap = {
  id: 'g1',
  businessId: business.id,
  topic: 'envíos a domicilio',
  key: 'envios a domicilio',
  question: '¿Hacen envíos a la colonia Roma?',
  count: 3,
  lastAskedAt: 0,
  resolvedAt: null,
  createdAt: 0,
}

describe('coach', () => {
  it('shows the model the current settings and what customers asked', () => {
    const [system, ...rest] = buildCoachMessages({
      business,
      gaps: [gap],
      history: [
        { role: 'owner', content: 'hola' },
        { role: 'coach', content: '¿Qué mejoramos?' },
      ],
      text: 'Cobro $30 por envío en la colonia',
    })
    expect(system?.content).toContain('Concha: $15')
    expect(system?.content).toContain('«envíos a domicilio»: 3 veces')
    expect(rest).toEqual([
      { role: 'user', content: 'hola' },
      { role: 'assistant', content: '¿Qué mejoramos?' },
      { role: 'user', content: 'Cobro $30 por envío en la colonia' },
    ])
  })

  it('returns only the changes that apply to the live settings', async () => {
    const chat = vi.fn<ChatFn>(async () => ({
      model: 'test:free',
      text: JSON.stringify({
        reply: 'Listo, te propongo esto.',
        changes: [
          {
            field: 'extraInstructions',
            action: 'add',
            text: 'Envío en la colonia: $30.',
            why: 'Te lo preguntaron 3 veces.',
            gap: 'envíos a domicilio',
          },
          { field: 'offering', action: 'replace', find: 'Concha: $12', text: 'Concha: $15', why: '' },
        ],
      }),
    }))
    const result = await runCoach(chat, { business, gaps: [gap], history: [], text: 'Cobro $30 por envío' })
    expect(result.model).toBe('test:free')
    expect(result.changes.map((change) => change.field)).toEqual(['extraInstructions'])
  })
})
