import { describe, expect, it } from 'vitest'
import type { CoachField } from '../src/coach.ts'
import { NEED_DATA, applyChange, gapKey, parseCoachAnswer, usesOnlyKnownNumbers } from '../src/coach.ts'

// Synthetic shop settings.
const current: Record<CoachField, string> = {
  description: 'Estética con cita previa.',
  offering: 'Corte de dama: $250\nManicure: $200',
  hours: 'Lunes a sábado de 9 a.m. a 7 p.m.',
  address: 'Av. Juárez 120, Col. Centro',
  extraInstructions: '',
  tone: 'cercano',
}

describe('applyChange', () => {
  it('adds a line at the end, once', () => {
    const change = { field: 'offering' as const, action: 'add' as const, find: '', text: 'Pedicure: $220' }
    expect(applyChange(current.offering, change)).toBe('Corte de dama: $250\nManicure: $200\nPedicure: $220')
    expect(applyChange('Corte de dama: $250\nPedicure: $220', change)).toBeNull()
    expect(applyChange('', change)).toBe('Pedicure: $220')
  })

  it('replaces and removes exact text only', () => {
    expect(
      applyChange(current.offering, {
        field: 'offering',
        action: 'replace',
        find: 'Manicure: $200',
        text: 'Manicure: $230',
      }),
    ).toBe('Corte de dama: $250\nManicure: $230')
    expect(
      applyChange(current.offering, { field: 'offering', action: 'remove', find: '\nManicure: $200', text: '' }),
    ).toBe('Corte de dama: $250')
    // The owner already changed that line: the old proposal does not apply.
    expect(
      applyChange(current.offering, { field: 'offering', action: 'replace', find: 'Manicure: $180', text: 'x' }),
    ).toBeNull()
  })

  it('accepts only known tones and respects the field limit', () => {
    expect(applyChange('cercano', { field: 'tone', action: 'replace', find: 'cercano', text: 'formal' })).toBe('formal')
    expect(applyChange('cercano', { field: 'tone', action: 'replace', find: 'cercano', text: 'grosero' })).toBeNull()
    expect(applyChange('', { field: 'address', action: 'add', find: '', text: 'x'.repeat(301) })).toBeNull()
  })
})

describe('parseCoachAnswer', () => {
  it('reads JSON inside a code fence and keeps only changes that apply', () => {
    const raw = [
      '```json',
      JSON.stringify({
        reply: 'Agrego el envío.',
        changes: [
          {
            field: 'extraInstructions',
            action: 'add',
            text: 'Hacemos envíos en la colonia por $30.',
            why: 'Te lo preguntan.',
            gap: 'envíos a domicilio',
          },
          { field: 'offering', action: 'replace', find: 'No existe', text: 'x', why: '' },
          { field: 'password', action: 'add', text: 'x' },
        ],
      }),
      '```',
    ].join('\n')
    expect(parseCoachAnswer(raw, current, 'Envío en la colonia: $30')).toEqual({
      reply: 'Agrego el envío.',
      invented: 0,
      changes: [
        {
          field: 'extraInstructions',
          action: 'add',
          find: '',
          text: 'Hacemos envíos en la colonia por $30.',
          why: 'Te lo preguntan.',
          gap: 'envíos a domicilio',
        },
      ],
    })
  })

  it('falls back to plain text when the model does not answer JSON', () => {
    expect(parseCoachAnswer('¿Cuánto cobras por el envío?', current)).toEqual({
      reply: '¿Cuánto cobras por el envío?',
      changes: [],
      invented: 0,
    })
  })
})

it('gapKey groups the same topic however it is written', () => {
  expect(gapKey(' Envíos a Domicilio. ')).toBe(gapKey('envios a domicilio'))
})

describe('invented numbers', () => {
  it('drops a proposal whose price the owner never gave', () => {
    const raw = JSON.stringify({
      reply: 'Te propongo un combo.',
      changes: [{ field: 'offering', action: 'add', text: 'Combo dama + manicure: $400', why: '' }],
    })
    expect(parseCoachAnswer(raw, current, 'quiero un combo')).toMatchObject({
      reply: NEED_DATA,
      changes: [],
      invented: 1,
    })
    const repeating = JSON.stringify({
      reply: 'Agrega un combo por $400.',
      changes: [{ field: 'offering', action: 'add', text: 'Combo: $400', why: '' }],
    })
    expect(parseCoachAnswer(repeating, current, 'quiero un combo').reply).toBe(NEED_DATA)
    expect(parseCoachAnswer(raw, current, 'el combo cuesta 400 pesos')).toMatchObject({ invented: 0 })
  })

  it('accepts numbers already in the settings, however they are written', () => {
    expect(usesOnlyKnownNumbers('Manicure: $200 de lunes a sábado de 9 a 7', current.offering + current.hours)).toBe(
      true,
    )
    expect(usesOnlyKnownNumbers('Envío: $1,200', 'cuesta 1200')).toBe(true)
    expect(usesOnlyKnownNumbers('Envío: $35', 'cuesta 30')).toBe(false)
  })
})
