import { zonedToUtc } from '@ws-agents/core/booking'
import { describe, expect, it } from 'vitest'
import { followUpDue } from '../src/agent/followup.ts'

const TZ = 'America/Mexico_City'
const asked = zonedToUtc('2026-12-16', 10 * 60, TZ)
const at = (minutes: number) => asked + minutes * 60_000
const base = {
  stage: 0,
  lastAuthor: 'assistant' as const,
  lastBody: '¿Te aparto las 12:00?',
  customerAt: asked,
  timeZone: TZ,
}

describe('followUpDue', () => {
  it('is due at 5 minutes and at 2 hours', () => {
    expect(followUpDue({ ...base, now: at(4) })).toBeNull()
    expect(followUpDue({ ...base, now: at(5) })).toBe(1)
    expect(followUpDue({ ...base, stage: 1, now: at(119) })).toBeNull()
    expect(followUpDue({ ...base, stage: 1, now: at(120) })).toBe(2)
    expect(followUpDue({ ...base, stage: 2, now: at(500) })).toBeNull()
  })

  it('skips a late first follow-up and sends the last one', () => {
    expect(followUpDue({ ...base, now: at(180) })).toBe(2)
  })

  it('needs the assistant to have asked something, and the chat to be recent', () => {
    expect(followUpDue({ ...base, lastBody: 'Listo, te esperamos.', now: at(10) })).toBeNull()
    expect(followUpDue({ ...base, lastAuthor: 'owner', now: at(10) })).toBeNull()
    expect(followUpDue({ ...base, now: at(25 * 60) })).toBeNull()
  })

  it('waits for the morning instead of writing at night', () => {
    const evening = zonedToUtc('2026-12-16', 20 * 60 + 58, TZ)
    expect(followUpDue({ ...base, customerAt: evening, now: evening + 5 * 60_000 })).toBeNull()
    const morning = zonedToUtc('2026-12-17', 8 * 60 + 1, TZ)
    expect(followUpDue({ ...base, stage: 0, customerAt: evening, now: morning })).toBe(2)
  })
})
