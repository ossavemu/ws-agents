import type { APIContext, AstroGlobal } from 'astro'
import { trialEnd } from '@ws-agents/core/access'
import { defaultWindows } from '@ws-agents/core/booking'
import { createDb, newId } from '@ws-agents/core/db'
import type { Db } from '@ws-agents/core/db'
import { loadRootEnv } from '@ws-agents/core/env'
import type { Business } from '@ws-agents/core/schema'
import { availability, businesses } from '@ws-agents/core/schema'
import { asc, eq } from 'drizzle-orm'
import { slugify } from './text.ts'

let db: Db | undefined

/** One libSQL client per server instance. Local file in development, Turso in production. */
export function getDb(): Db {
  if (!db) {
    loadRootEnv()
    const url = process.env.DATABASE_URL
    if (!url) {
      throw new Error('DATABASE_URL is not set. Copy .env.example to .env at the repo root.')
    }
    db = createDb(url, process.env.DATABASE_AUTH_TOKEN)
  }
  return db
}

export function env(name: string, fallback = ''): string {
  loadRootEnv()
  return process.env[name] ?? fallback
}

type Ctx = AstroGlobal | APIContext

export function userId(ctx: Ctx): string {
  const id = ctx.locals.auth().userId
  if (!id) {
    throw new Error('Middleware should have required a signed-in user')
  }
  return id
}

export async function findBusiness(ownerId: string): Promise<Business | undefined> {
  return getDb().query.businesses.findFirst({ where: eq(businesses.ownerId, ownerId) })
}

export async function uniqueSlug(name: string): Promise<string> {
  const base = slugify(name) || 'negocio'
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${Math.random().toString(36).slice(2, 6)}`
    const taken = await getDb().query.businesses.findFirst({ where: eq(businesses.slug, candidate) })
    if (!taken) {
      return candidate
    }
  }
  return `${base}-${newId().slice(0, 8)}`
}

/**
 * A new business. Direct sign-ups start a trial; pass `franchiseId` for a franchise shop.
 * With `seatLimit`, returns `null` when the franchise has no seat left. The row is
 * inserted first and the seats are counted after, so two requests at the same instant
 * cannot both pass a stale count: if the franchise ends up over the limit, the shops
 * past it in creation order remove themselves. No lock is held: the local libSQL
 * client has no busy timeout, so a write transaction would fail instead of waiting.
 */
export async function createBusiness(
  ownerId: string | null,
  fields: Partial<Business> & { name: string },
  seatLimit?: number,
): Promise<Business | null> {
  const store = getDb()
  const id = newId()
  const now = Date.now()
  const slug = await uniqueSlug(fields.name)
  await store.insert(businesses).values({
    trialEndsAt: fields.franchiseId ? null : trialEnd(now),
    ...fields,
    id,
    ownerId,
    slug,
    createdAt: now,
    updatedAt: now,
  })
  if (seatLimit !== undefined && fields.franchiseId) {
    const seats = await store
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.franchiseId, fields.franchiseId))
      .orderBy(asc(businesses.createdAt), asc(businesses.id))
    if (seats.findIndex((seat) => seat.id === id) >= seatLimit) {
      await store.delete(businesses).where(eq(businesses.id, id))
      return null
    }
  }
  await store
    .insert(availability)
    .values(defaultWindows().map((window) => ({ ...window, id: newId(), businessId: id })))
  const created = await store.query.businesses.findFirst({ where: eq(businesses.id, id) })
  if (!created) {
    throw new Error('Business was not created')
  }
  return created
}
