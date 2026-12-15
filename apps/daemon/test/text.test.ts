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
    expect(
      readInbound({ viewOnceMessageV2: { message: { imageMessage: { caption: 'mira', mimetype: 'image/jpeg' } } } }),
    ).toEqual({ kind: 'media', media: 'image', caption: 'mira', mimetype: 'image/jpeg', fileName: '', bytes: 0 })
  })

  it('classifies voice notes and ignores protocol messages', () => {
    expect(readInbound({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', fileLength: 2048 } })).toEqual({
      kind: 'media',
      media: 'audio',
      caption: '',
      mimetype: 'audio/ogg; codecs=opus',
      fileName: '',
      bytes: 2048,
    })
    expect(readInbound({ documentMessage: { fileName: 'pedido.pdf', mimetype: 'application/pdf' } })).toMatchObject({
      media: 'document',
      fileName: 'pedido.pdf',
    })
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
