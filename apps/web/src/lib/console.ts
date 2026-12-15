import { randomBytes } from 'node:crypto'
import type { Access } from '@ws-agents/core/access'
import { accessOf } from '@ws-agents/core/access'
import { newId } from '@ws-agents/core/db'
import type { Business, Franchise, Invite, WaStatus } from '@ws-agents/core/schema'
import { businesses, franchises, invites, waSessions } from '@ws-agents/core/schema'
import { and, count, desc, eq, gt, isNull } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { env, getDb } from './server.ts'

export const INVITE_DAYS = 14
const DAY = 86_400_000

export type BusinessRow = {
  business: Business
  franchise: Franchise | null
  access: Access
  wa: WaStatus
}

/** Businesses with what a console needs to show about each, newest first. */
export async function businessRows(where?: SQL): Promise<BusinessRow[]> {
  const rows = await getDb()
    .select({ business: businesses, franchise: franchises, wa: waSessions.status })
    .from(businesses)
    .leftJoin(franchises, eq(franchises.id, businesses.franchiseId))
    .leftJoin(waSessions, eq(waSessions.businessId, businesses.id))
    .where(where)
    .orderBy(desc(businesses.createdAt))
  const now = Date.now()
  return rows.map((row) => ({
    business: row.business,
    franchise: row.franchise,
    access: accessOf(row.business, row.franchise, now),
    wa: row.wa ?? 'idle',
  }))
}

/** Short Spanish label and badge tone for an access state. */
export function accessLabel(access: Access): { text: string; tone: 'ok' | 'warn' | 'off' } {
  switch (access.state) {
    case 'trial':
      return { text: `Prueba · ${access.trialDaysLeft} ${access.trialDaysLeft === 1 ? 'día' : 'días'}`, tone: 'warn' }
    case 'active':
      return { text: 'Activo', tone: 'ok' }
    case 'expired':
      return { text: 'Prueba vencida', tone: 'off' }
    case 'suspended':
      return { text: 'Pausado', tone: 'off' }
  }
}

export function waLabel(status: WaStatus): string {
  return status === 'open' ? 'WhatsApp conectado' : status === 'idle' ? 'Sin WhatsApp' : 'WhatsApp desconectado'
}

export async function seatsUsed(franchiseId: string): Promise<number> {
  const [row] = await getDb().select({ n: count() }).from(businesses).where(eq(businesses.franchiseId, franchiseId))
  return row?.n ?? 0
}

/** A fresh invitation for the business owner; older open ones stop working. */
export async function createInvite(businessId: string, email: string, createdBy: string): Promise<Invite> {
  const db = getDb()
  const now = Date.now()
  await db
    .update(invites)
    .set({ expiresAt: now })
    .where(and(eq(invites.businessId, businessId), isNull(invites.acceptedAt), gt(invites.expiresAt, now)))
  const invite = {
    id: newId(),
    businessId,
    email: email.trim().toLowerCase(),
    token: randomBytes(24).toString('base64url'),
    createdBy,
    expiresAt: now + INVITE_DAYS * DAY,
    acceptedAt: null,
    createdAt: now,
  }
  await db.insert(invites).values(invite)
  return invite
}

/** The open invitation of a business, if any. */
export async function openInvite(businessId: string): Promise<Invite | undefined> {
  return getDb().query.invites.findFirst({
    where: and(eq(invites.businessId, businessId), isNull(invites.acceptedAt), gt(invites.expiresAt, Date.now())),
    orderBy: desc(invites.createdAt),
  })
}

export function inviteUrl(token: string, origin: string): string {
  return `${env('PUBLIC_APP_URL', origin).replace(/\/$/, '')}/invitacion/${token}`
}

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
