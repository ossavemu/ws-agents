import { describe, expect, it } from 'vitest'
import { readInbound, toWhatsApp } from '../src/agent/text.ts'

describe('readInbound', () => {
  it('reads plain and extended text', () => {
    expect(readInbound({ conversation: ' hola ' })).toEqual({ kind: 'text', text: 'hola' })
    expect(readInbound({ extendedTextMessage: { text: 'precio?' } })).toEqual({ kind: 'text', text: 'precio?' })
  })

  it('unwraps ephemeral and view-once envelopes', () => {
    expect(readInbound({ ephemeralMessage: { message: { conversation: 'hola' } } })).toEqual({
      kind: 'text',
      text: 'hola',
    })
    expect(readInbound({ viewOnceMessageV2: { message: { imageMessage: { caption: 'mira' } } } })).toEqual({
      kind: 'media',
      media: 'image',
      caption: 'mira',
    })
  })

  it('classifies voice notes and ignores protocol messages', () => {
    expect(readInbound({ audioMessage: {} })).toEqual({ kind: 'media', media: 'audio', caption: '' })
    expect(readInbound({ protocolMessage: {} })).toEqual({ kind: 'ignored' })
    expect(readInbound(undefined)).toEqual({ kind: 'ignored' })
  })
})

describe('toWhatsApp', () => {
  it('converts markdown to WhatsApp formatting', () => {
    expect(toWhatsApp('## Hola\n**Pan** y [reserva](https://x.test/r/a)')).toBe(
      'Hola\n*Pan* y reserva: https://x.test/r/a',
    )
  })

  it('collapses blank lines', () => {
    expect(toWhatsApp('a\n\n\n\nb')).toBe('a\n\nb')
  })
})
