import { describe, expect, it } from 'vitest'
import { parseActions } from '../src/agent/actions.ts'

describe('parseActions', () => {
  it('reads a booking with a name and removes the tag', () => {
    expect(parseActions('¡Perfecto!\n[[RESERVAR 2026-12-17 9:30 | Ana Gómez]]')).toEqual({
      text: '¡Perfecto!',
      actions: [{ kind: 'book', date: '2026-12-17', minute: 9 * 60 + 30, name: 'Ana Gómez' }],
    })
  })

  it('accepts a booking without a name, in any case', () => {
    expect(parseActions('[[reservar 2026-12-17 14:00]]').actions).toEqual([
      { kind: 'book', date: '2026-12-17', minute: 14 * 60, name: '' },
    ])
  })

  it('reads cancel and hand-off, with or without the accent', () => {
    expect(parseActions('Ok [[CANCELAR]] [[DUEÑO]]').actions).toEqual([{ kind: 'cancel' }, { kind: 'handoff' }])
    expect(parseActions('No sé. [[FALTA envíos a domicilio]] [[FALTA: formas de pago]]')).toEqual({
      text: 'No sé.',
      actions: [
        { kind: 'gap', topic: 'envíos a domicilio' },
        { kind: 'gap', topic: 'formas de pago' },
      ],
    })
    expect(parseActions('[[Dueno]]').actions).toEqual([{ kind: 'handoff' }])
  })

  it('reads a confirmation once, with or without the accent', () => {
    expect(parseActions('¡Perfecto! [[CONFIRMAR]] [[confirmar]]')).toEqual({
      text: '¡Perfecto!',
      actions: [{ kind: 'confirm' }],
    })
  })

  it('keeps only the first booking of a turn', () => {
    const { actions } = parseActions('[[RESERVAR 2026-12-17 09:00 | A]][[RESERVAR 2026-12-17 10:00 | A]]')
    expect(actions).toHaveLength(1)
  })

  it('drops malformed and unknown tags without acting on them', () => {
    expect(parseActions('Hola [[RESERVAR mañana]] y [[RESERVAR 2026-12-17 25:00]] [[BORRAR TODO]]')).toEqual({
      text: 'Hola y',
      actions: [],
    })
  })

  it('drops broken tags and model control tokens from the text', () => {
    expect(
      parseActions('Te espero el jueves. [CANCELAR] [[RESERVAR 2026-12-17 09:00 | Ana]\n<|im_end|> [[DUEÑO'),
    ).toEqual({ text: 'Te espero el jueves.', actions: [] })
    expect(parseActions('El precio es [según el dueño].').text).toBe('El precio es [según el dueño].')
  })
})
