import { describe, expect, it } from 'vitest'
import { OFFERS, PRICE_MXN, TRIAL_DAYS, accessOf, trialEnd } from '../src/access.ts'

const NOW = Date.parse('2026-12-16T15:30:00Z')
const DAY = 86_400_000
const direct = (patch = {}) => ({ status: 'trial' as const, trialEndsAt: trialEnd(NOW), franchiseId: null, ...patch })

describe('accessOf', () => {
  it('lets a new direct customer answer for the whole trial', () => {
    expect(accessOf(direct(), null, NOW)).toEqual({
      state: 'trial',
      canReply: true,
      trialDaysLeft: TRIAL_DAYS,
      source: 'direct',
    })
    expect(accessOf(direct(), null, NOW + 6.5 * DAY).trialDaysLeft).toBe(1)
  })

  it('stops a direct customer when the trial ends', () => {
    expect(accessOf(direct(), null, NOW + TRIAL_DAYS * DAY)).toMatchObject({ state: 'expired', canReply: false })
    expect(accessOf(direct({ trialEndsAt: null }), null, NOW)).toMatchObject({ state: 'expired', canReply: false })
  })

  it('keeps a paid customer on regardless of the old trial date', () => {
    expect(accessOf(direct({ status: 'active', trialEndsAt: NOW - DAY }), null, NOW)).toMatchObject({
      state: 'active',
      canReply: true,
    })
  })

  it('turns off a suspended business, even inside an active franchise', () => {
    expect(accessOf(direct({ status: 'suspended' }), null, NOW).canReply).toBe(false)
    expect(
      accessOf({ status: 'suspended', trialEndsAt: null, franchiseId: 'f1' }, { status: 'active' }, NOW).state,
    ).toBe('suspended')
  })

  it('follows the franchise for franchise shops and ignores their trial', () => {
    const shop = { status: 'trial' as const, trialEndsAt: null, franchiseId: 'f1' }
    expect(accessOf(shop, { status: 'active' }, NOW)).toEqual({
      state: 'active',
      canReply: true,
      trialDaysLeft: null,
      source: 'franchise',
    })
    expect(accessOf(shop, { status: 'suspended' }, NOW)).toMatchObject({ state: 'suspended', canReply: false })
    // The franchise row is gone: fail closed.
    expect(accessOf(shop, null, NOW).canReply).toBe(false)
  })
})

describe('OFFERS', () => {
  it('sells one number with no limit at the monthly price, and one featured offer', () => {
    expect(OFFERS.find((offer) => offer.id === 'monthly')?.priceMxn).toBe(PRICE_MXN)
    expect(OFFERS.filter((offer) => offer.featured)).toHaveLength(1)
  })
})
