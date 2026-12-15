import { sql } from 'drizzle-orm'
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

const now = sql`(unixepoch() * 1000)`

/** A B2B customer that resells Clientfy to its own shops, up to `maxSessions` of them. */
export const franchises = sqliteTable('franchises', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** Person or company that signed the agreement. */
  legalName: text('legal_name').notNull().default(''),
  /** RFC, NIT or similar. */
  taxId: text('tax_id').notNull().default(''),
  contactEmail: text('contact_email').notNull().default(''),
  /** How many businesses (one WhatsApp session each) the franchise may have. */
  maxSessions: integer('max_sessions').notNull().default(1),
  status: text('status', { enum: ['active', 'suspended'] })
    .notNull()
    .default('active'),
  notes: text('notes').notNull().default(''),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
})

/** People who run a franchise, by email. `userId` is filled on their first sign-in. */
export const franchiseMembers = sqliteTable(
  'franchise_members',
  {
    franchiseId: text('franchise_id')
      .notNull()
      .references(() => franchises.id, { onDelete: 'cascade' }),
    /** Lowercased; matched only against verified Clerk emails. */
    email: text('email').notNull(),
    userId: text('user_id'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (table) => [
    primaryKey({ columns: [table.franchiseId, table.email] }),
    index('franchise_members_email_idx').on(table.email),
  ],
)

/** Clientfy staff. Added with `pnpm admin:add <email>`; matched against verified Clerk emails. */
export const admins = sqliteTable('admins', {
  email: text('email').primaryKey(),
  createdAt: integer('created_at').notNull().default(now),
})

/** One shop or small business. Each Clerk user owns at most one for now. */
export const businesses = sqliteTable('businesses', {
  id: text('id').primaryKey(),
  /** Clerk user id. Null for a franchise shop whose owner has not accepted the invite yet. */
  ownerId: text('owner_id').unique(),
  /** Set for shops sold by a franchise; null for direct (B2C) customers. */
  franchiseId: text('franchise_id').references(() => franchises.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  /** What the business is, in one or two sentences. */
  description: text('description').notNull().default(''),
  /** Products, services and prices, in the owner's words. */
  offering: text('offering').notNull().default(''),
  /** Opening hours as the assistant should tell them. */
  hours: text('hours').notNull().default(''),
  address: text('address').notNull().default(''),
  /** Owner's own WhatsApp number, digits with country code, for booking notices. */
  ownerPhone: text('owner_phone').notNull().default(''),
  assistantName: text('assistant_name').notNull().default('Asistente'),
  tone: text('tone').notNull().default('cercano'),
  extraInstructions: text('extra_instructions').notNull().default(''),
  botEnabled: integer('bot_enabled', { mode: 'boolean' }).notNull().default(true),
  bookingEnabled: integer('booking_enabled', { mode: 'boolean' }).notNull().default(true),
  timezone: text('timezone').notNull().default('America/Mexico_City'),
  slotMinutes: integer('slot_minutes').notNull().default(30),
  /** Billing state for direct customers; see access.ts. Franchise shops follow their franchise. */
  status: text('status', { enum: ['trial', 'active', 'suspended'] })
    .notNull()
    .default('trial'),
  /** End of the free trial (epoch ms). Null: no trial (franchise shop or created by an admin). */
  trialEndsAt: integer('trial_ends_at'),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
})

/** A link that gives a franchise shop to its owner. */
export const invites = sqliteTable(
  'invites',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    /** Lowercased; the accepting user must have it verified in Clerk. */
    email: text('email').notNull(),
    token: text('token').notNull().unique(),
    createdBy: text('created_by').notNull(),
    expiresAt: integer('expires_at').notNull(),
    acceptedAt: integer('accepted_at'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (table) => [index('invites_business_idx').on(table.businessId)],
)

/** Weekly booking hours. Several rows per weekday allow a lunch break. */
export const availability = sqliteTable(
  'availability',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    /** 0 = Sunday ... 6 = Saturday, as `Date.getDay()`. */
    weekday: integer('weekday').notNull(),
    startMinute: integer('start_minute').notNull(),
    endMinute: integer('end_minute').notNull(),
  },
  (table) => [index('availability_business_idx').on(table.businessId)],
)

/** A customer of the business: anyone who wrote to its WhatsApp or booked. */
export const contacts = sqliteTable(
  'contacts',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    /** WhatsApp address (`<digits>@s.whatsapp.net` or `<id>@lid`). Empty for web-only contacts. */
    jid: text('jid').notNull().default(''),
    phone: text('phone').notNull().default(''),
    /** Name the owner gave the contact. */
    name: text('name').notNull().default(''),
    /** Name the contact set in WhatsApp. */
    pushName: text('push_name').notNull().default(''),
    notes: text('notes').notNull().default(''),
    /** The assistant stays silent in this chat until this time (epoch ms). */
    botPausedUntil: integer('bot_paused_until'),
    /** The decision model stopped answering this contact until this time (epoch ms). */
    blockedUntil: integer('blocked_until'),
    /** Why the decision model flagged the contact, in words for the owner. Empty: not flagged. */
    flag: text('flag').notNull().default(''),
    lastMessageAt: integer('last_message_at'),
    /**
     * Follow-ups sent since the customer last wrote: 0 none, 1 after 5 minutes, 2 after 2
     * hours. Back to 0 when the customer writes again.
     */
    followUpStage: integer('follow_up_stage').notNull().default(0),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (table) => [
    uniqueIndex('contacts_business_jid_idx')
      .on(table.businessId, table.jid)
      .where(sql`jid <> ''`),
    index('contacts_business_last_idx').on(table.businessId, table.lastMessageAt),
  ],
)

export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    contactId: text('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    direction: text('direction', { enum: ['in', 'out'] }).notNull(),
    author: text('author', { enum: ['customer', 'assistant', 'owner'] }).notNull(),
    body: text('body').notNull(),
    waId: text('wa_id'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (table) => [
    index('messages_contact_idx').on(table.contactId, table.createdAt),
    // Monthly reply counts per plan.
    index('messages_business_author_idx').on(table.businessId, table.author, table.createdAt),
  ],
)

export const appointments = sqliteTable(
  'appointments',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    contactId: text('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    customerName: text('customer_name').notNull(),
    customerPhone: text('customer_phone').notNull(),
    startsAt: integer('starts_at').notNull(),
    endsAt: integer('ends_at').notNull(),
    status: text('status', { enum: ['booked', 'cancelled'] })
      .notNull()
      .default('booked'),
    note: text('note').notNull().default(''),
    source: text('source', { enum: ['web', 'assistant', 'owner'] })
      .notNull()
      .default('web'),
    /** Reminders already sent to the customer: 0 none, 1 the day before, 2 the same day. */
    reminderStage: integer('reminder_stage').notNull().default(0),
    /** When the customer confirmed after a reminder; null until then. */
    confirmedAt: integer('confirmed_at'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (table) => [
    // Two bookings cannot take the same slot; cancelled ones free it.
    uniqueIndex('appointments_slot_idx')
      .on(table.businessId, table.startsAt)
      .where(sql`status = 'booked'`),
    index('appointments_business_time_idx').on(table.businessId, table.startsAt),
  ],
)

/** Last known WhatsApp link state, written by the daemon so the web can show it offline. */
export const waSessions = sqliteTable('wa_sessions', {
  businessId: text('business_id')
    .primaryKey()
    .references(() => businesses.id, { onDelete: 'cascade' }),
  status: text('status', { enum: ['idle', 'connecting', 'qr', 'open', 'logged_out', 'error'] })
    .notNull()
    .default('idle'),
  phone: text('phone').notNull().default(''),
  lastError: text('last_error').notNull().default(''),
  updatedAt: integer('updated_at').notNull().default(now),
})

/**
 * Something customers asked that the assistant could not answer, by topic. The assistant
 * tags it ([[FALTA tema]]); the owner sees it in "Mejorar" and teaches the answer.
 */
export const knowledgeGaps = sqliteTable(
  'knowledge_gaps',
  {
    id: text('id').primaryKey(),
    businessId: text('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    /** As the assistant wrote it, two to four words: "envíos a domicilio". */
    topic: text('topic').notNull(),
    /** The topic without accents or case, so the same question counts once. */
    key: text('key').notNull(),
    /** The latest customer message that raised it, trimmed. */
    question: text('question').notNull().default(''),
    count: integer('count').notNull().default(1),
    lastAskedAt: integer('last_asked_at').notNull().default(now),
    /** Set when the owner teaches the answer or dismisses it; a new question opens it again. */
    resolvedAt: integer('resolved_at'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (table) => [uniqueIndex('knowledge_gaps_business_key_idx').on(table.businessId, table.key)],
)

export type Business = typeof businesses.$inferSelect
export type Availability = typeof availability.$inferSelect
export type Franchise = typeof franchises.$inferSelect
export type FranchiseMember = typeof franchiseMembers.$inferSelect
export type Invite = typeof invites.$inferSelect
export type Contact = typeof contacts.$inferSelect
export type Message = typeof messages.$inferSelect
export type Appointment = typeof appointments.$inferSelect
export type WaSession = typeof waSessions.$inferSelect
export type KnowledgeGap = typeof knowledgeGaps.$inferSelect
export type WaStatus = WaSession['status']
