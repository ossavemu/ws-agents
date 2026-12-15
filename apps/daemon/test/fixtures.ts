import type { Business } from '@ws-agents/core/schema'

/** A synthetic business. All values are invented. */
export function fakeBusiness(patch: Partial<Business> = {}): Business {
  return {
    id: 'biz-1',
    ownerId: 'user_test',
    name: 'Panadería La Espiga',
    slug: 'la-espiga',
    description: 'Panadería de barrio con pan artesanal.',
    offering: 'Pan francés $500. Torta de chocolate $25.000.',
    hours: 'Lunes a sábado de 6:00 a 20:00.',
    address: 'Calle 10 # 20-30',
    ownerPhone: '570000000001',
    assistantName: 'Lucía',
    tone: 'cercano',
    extraInstructions: '',
    botEnabled: true,
    bookingEnabled: true,
    timezone: 'America/Bogota',
    slotMinutes: 30,
    franchiseId: null,
    status: 'active',
    trialEndsAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  }
}
