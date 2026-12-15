import { describe, expect, it } from 'vitest'
import { PLANS, periodStart, planFor, quotaOf } from '../src/plans.ts'

const NOW = Date.parse('2026-12-16T15:30:00Z')

describe('plans', () => {
  it('falls back to the trial for an unknown plan', () => {
    expect(planFor('profesional').priceMxn).toBe(990)
    expect(planFor('nope').id).toBe('prueba')
  })

  it('counts the trial from sign-up and paid plans from the first of the month', () => {
    const business = { createdAt: Date.parse('2026-10-03T12:00:00Z') }
    expect(periodStart(planFor('prueba'), business, NOW)).toBe(business.createdAt)
    expect(periodStart(planFor('profesional'), business, NOW)).toBe(Date.parse('2026-12-01T00:00:00Z'))
  })

  it('runs out exactly at the limit and never for the custom plan', () => {
    const trial = planFor('prueba')
    expect(quotaOf(trial, 99)).toMatchObject({ left: 1, exhausted: false })
    expect(quotaOf(trial, 100)).toMatchObject({ left: 0, exhausted: true })
    expect(quotaOf(trial, 140)).toMatchObject({ left: 0, exhausted: true })
    expect(quotaOf(planFor('empresarial'), 1_000_000)).toMatchObject({ limit: null, exhausted: false })
  })

  it('has one featured plan and a call to action on each', () => {
    expect(PLANS.filter((plan) => plan.featured)).toHaveLength(1)
    expect(PLANS.every((plan) => plan.cta && plan.features.length > 0)).toBe(true)
  })
})
