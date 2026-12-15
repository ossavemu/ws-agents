import { describe, expect, it } from 'vitest'
import { zonedToUtc } from '../src/booking.ts'
import { reminderDue, reminderText, stageAfter } from '../src/reminders.ts'

const H = 3_600_000
const start = zonedToUtc('2026-12-17', 10 * 60 + 30, 'America/Bogota')
const booked = (over: Partial<{ createdAt: number; reminderStage: number; status: 'booked' | 'cancelled' }> = {}) => ({
  status: 'booked' as const,
  startsAt: start,
  createdAt: start - 72 * H,
  reminderStage: 0,
  ...over,
})
const shop = { name: 'Barbería Prueba', assistantName: 'Lucía', timezone: 'America/Bogota', address: 'Calle 1 # 2-3' }

describe('reminderDue', () => {
  it('sends the day-before reminder inside the last 24 hours', () => {
    expect(reminderDue(booked(), start - 25 * H)).toBeNull()
    expect(reminderDue(booked(), start - 24 * H)).toBe('day')
    expect(reminderDue(booked(), start - 3 * H)).toBe('day')
  })

  it('then the same-day one in the last 2 hours, once each', () => {
    expect(reminderDue(booked({ reminderStage: 1 }), start - 3 * H)).toBeNull()
    expect(reminderDue(booked({ reminderStage: 1 }), start - 2 * H)).toBe('soon')
    expect(reminderDue(booked({ reminderStage: 2 }), start - H)).toBeNull()
  })

  it('skips the day-before reminder when the daemon catches up late', () => {
    expect(reminderDue(booked(), start - H)).toBe('soon')
  })

  it('a booking made less than a day ahead only gets the same-day reminder', () => {
    const late = booked({ createdAt: start - 10 * H })
    expect(reminderDue(late, start - 5 * H)).toBeNull()
    expect(reminderDue(late, start - 2 * H)).toBe('soon')
  })

  it('a booking made less than two hours ahead gets none', () => {
    expect(reminderDue(booked({ createdAt: start - 90 * 60_000 }), start - H)).toBeNull()
  })

  it('never reminds cancelled, past or about-to-start appointments', () => {
    expect(reminderDue(booked({ status: 'cancelled' }), start - 2 * H)).toBeNull()
    expect(reminderDue(booked(), start + H)).toBeNull()
    expect(reminderDue(booked({ reminderStage: 1 }), start - 10 * 60_000)).toBeNull()
  })

  it('moves the stage forward', () => {
    expect(stageAfter('day')).toBe(1)
    expect(stageAfter('soon')).toBe(2)
  })
})

describe('reminderText', () => {
  const appointment = { startsAt: start, customerName: 'Ana Gómez', confirmedAt: null }

  it('asks to confirm the day before, with date and time in the shop zone', () => {
    const text = reminderText('day', appointment, shop)
    expect(text).toContain('Hola Ana, soy Lucía de *Barbería Prueba*')
    expect(text).toContain('jueves 17 de diciembre, 10:30')
    expect(text).toContain('*SÍ*')
    expect(text).toContain('*CANCELAR*')
  })

  it('asks again the same day when not confirmed', () => {
    expect(reminderText('soon', appointment, shop)).toContain('es hoy a las *10:30*. ¿Vienes?')
  })

  it('only says where once confirmed', () => {
    const text = reminderText('soon', { ...appointment, confirmedAt: start - 20 * H }, shop)
    expect(text).toBe('Hola Ana, te esperamos hoy a las *10:30* en *Barbería Prueba*. Estamos en Calle 1 # 2-3.')
  })

  it('works without a customer name', () => {
    expect(reminderText('day', { ...appointment, customerName: ' ' }, shop)).toMatch(/^Hola, soy Lucía/)
  })
})
