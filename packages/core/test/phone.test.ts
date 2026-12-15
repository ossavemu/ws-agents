import { describe, expect, it } from 'vitest'
import { digitsOnly, formatPhone, isValidPhone, jidToPhone, normalizePhone, phoneToJid } from '../src/phone.ts'

describe('phone helpers', () => {
  it('normalizes formatted numbers', () => {
    expect(digitsOnly('+57 (300) 000-0000')).toBe('573000000000')
    expect(phoneToJid('+57 300 000 0000')).toBe('573000000000@s.whatsapp.net')
    expect(formatPhone('573000000000')).toBe('+573000000000')
  })

  it('reads phones only from phone JIDs', () => {
    expect(jidToPhone('573000000000@s.whatsapp.net')).toBe('573000000000')
    expect(jidToPhone('573000000000:12@s.whatsapp.net')).toBe('573000000000')
    expect(jidToPhone('123456789@lid')).toBe('')
    expect(jidToPhone('120363000000000000@g.us')).toBe('')
  })

  it('validates length', () => {
    expect(isValidPhone('3000000')).toBe(false)
    expect(isValidPhone('573000000000')).toBe(true)
  })

  it('reads a bare ten-digit number as Mexican and keeps numbers with a country code', () => {
    expect(normalizePhone('55 1234 5678')).toBe('525512345678')
    expect(normalizePhone('+52 55 1234 5678')).toBe('525512345678')
    expect(normalizePhone('+57 300 000 0000')).toBe('573000000000')
    expect(normalizePhone('')).toBe('')
  })
})
