import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { APIContext, AstroGlobal } from 'astro'
import type { Business } from '@ws-agents/core/schema'
import { admins, businesses, franchiseMembers, franchises } from '@ws-agents/core/schema'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { env, getDb, userId } from './server.ts'

type Ctx = AstroGlobal | APIContext

/** Who is signed in and what they may manage. Computed once per request. */
export type Viewer = {
  userId: string
  /** Verified Clerk emails, lowercased. Unverified addresses never grant a role. */
  emails: string[]
  isAdmin: boolean
  franchiseIds: string[]
}

/** The business a franchisee or admin chose with "Administrar". */
export const ACTING_COOKIE = 'ws_biz'

const viewers = new WeakMap<Request, Promise<Viewer>>()
const acting = new WeakMap<Request, Business>()

export function viewer(ctx: Ctx): Promise<Viewer> {
  let found = viewers.get(ctx.request)
  if (!found) {
    found = loadViewer(ctx)
    viewers.set(ctx.request, found)
  }
  return found
}

type ClerkEmail = { email_address: string; verification: { status: string } | null }
const EMAIL_TTL_MS = 60_000
const emailCache = new Map<string, { emails: string[]; at: number }>()

/**
 * The secret key for Clerk's Backend API. In keyless development the SDK keeps it in
 * `.clerk/.tmp/keyless.json`; @clerk/astro 4.1 does not hand it to `currentUser()`, so
 * read it the same way the SDK does. Production always uses CLERK_SECRET_KEY.
 */
function clerkSecret(): string {
  const configured = env('CLERK_SECRET_KEY')
  if (configured || !import.meta.env.DEV) {
    return configured
  }
  try {
    const keyless = JSON.parse(readFileSync(path.join(process.cwd(), '.clerk/.tmp/keyless.json'), 'utf8')) as {
      secretKey?: string
    }
    return keyless.secretKey ?? ''
  } catch {
    return ''
  }
}

/** Verified emails of a Clerk user, lowercased, cached for a minute. */
async function verifiedEmails(id: string): Promise<string[]> {
  const cached = emailCache.get(id)
  if (cached && Date.now() - cached.at < EMAIL_TTL_MS) {
    return cached.emails
  }
  const secret = clerkSecret()
  if (!secret) {
    throw new Error('CLERK_SECRET_KEY is not set: roles cannot be checked')
  }
  const response = await fetch(`https://api.clerk.com/v1/users/${encodeURIComponent(id)}`, {
    headers: { authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) {
    throw new Error(`Clerk user lookup failed: HTTP ${response.status}`)
  }
  const user = (await response.json()) as { email_addresses?: ClerkEmail[] }
  const emails = (user.email_addresses ?? [])
    .filter((address) => address.verification?.status === 'verified')
    .map((address) => address.email_address.trim().toLowerCase())
  emailCache.set(id, { emails, at: Date.now() })
  return emails
}

async function loadViewer(ctx: Ctx): Promise<Viewer> {
  const id = userId(ctx)
  const emails = await verifiedEmails(id)
  if (emails.length === 0) {
    return { userId: id, emails, isAdmin: false, franchiseIds: [] }
  }
  const db = getDb()
  // Remember who the franchisee is the first time they sign in with the invited email.
  await db
    .update(franchiseMembers)
    .set({ userId: id })
    .where(and(inArray(franchiseMembers.email, emails), isNull(franchiseMembers.userId)))
  const [adminRows, memberRows] = await Promise.all([
    db.select({ email: admins.email }).from(admins).where(inArray(admins.email, emails)),
    db
      .select({ franchiseId: franchiseMembers.franchiseId })
      .from(franchiseMembers)
      .where(inArray(franchiseMembers.email, emails)),
  ])
  return {
    userId: id,
    emails,
    isAdmin: adminRows.length > 0,
    franchiseIds: [...new Set(memberRows.map((row) => row.franchiseId))],
  }
}

export function canManage(who: Viewer, business: Pick<Business, 'ownerId' | 'franchiseId'>): boolean {
  return (
    business.ownerId === who.userId ||
    who.isAdmin ||
    (business.franchiseId !== null && who.franchiseIds.includes(business.franchiseId))
  )
}

/**
 * The business the `/app` pages work on: the one chosen with "Administrar" if the viewer
 * may still manage it, otherwise the viewer's own. Re-checked on every request.
 */
export async function actingBusiness(ctx: Ctx): Promise<Business | undefined> {
  const who = await viewer(ctx)
  const db = getDb()
  const chosen = ctx.cookies.get(ACTING_COOKIE)?.value
  if (chosen) {
    const business = await db.query.businesses.findFirst({ where: eq(businesses.id, chosen) })
    if (business && canManage(who, business)) {
      if (business.ownerId !== who.userId) {
        acting.set(ctx.request, business)
      }
      return business
    }
    ctx.cookies.delete(ACTING_COOKIE, { path: '/' })
  }
  return db.query.businesses.findFirst({ where: eq(businesses.ownerId, who.userId) })
}

/** Set when the current page works on someone else's business, for the banner. */
export function managedBusiness(ctx: Ctx): Business | undefined {
  return acting.get(ctx.request)
}

/** Where someone with no business of their own should land. */
export async function homeFor(ctx: Ctx): Promise<string> {
  const who = await viewer(ctx)
  if (who.isAdmin) {
    return '/admin'
  }
  if (who.franchiseIds.length > 0) {
    return '/franquicia'
  }
  return '/app/bienvenida'
}

/** Redirects unless the viewer is an admin. */
export async function requireAdmin(ctx: Ctx): Promise<Viewer | Response> {
  const who = await viewer(ctx)
  return who.isAdmin ? who : ctx.redirect('/app')
}

/** The franchises the viewer runs (all of them for an admin is not implied: admins use /admin). */
export async function myFranchises(ctx: Ctx) {
  const who = await viewer(ctx)
  if (who.franchiseIds.length === 0) {
    return []
  }
  return getDb().select().from(franchises).where(inArray(franchises.id, who.franchiseIds))
}

/**
 * The business the `/app` pages work on (the viewer's own, or one they chose to manage),
 * or a redirect: admins and franchisees without a shop go to their console, others to
 * onboarding.
 */
export async function requireBusiness(ctx: Ctx): Promise<Business | Response> {
  const business = await actingBusiness(ctx)
  return business ?? ctx.redirect(await homeFor(ctx))
}
