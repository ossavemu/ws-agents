import { sql } from 'drizzle-orm'
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

const now = sql`(unixepoch() * 1000)`

/** One shop or small business. Each Clerk user owns at most one for now. */
export const businesses = sqliteTable('businesses', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull().unique(),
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
  timezone: text('timezone').notNull().default('America/Bogota'),
  slotMinutes: integer('slot_minutes').notNull().default(30),
  /** Subscription plan; see plans.ts. Assigned by an admin, `prueba` until then. */
  plan: text('plan', { enum: ['prueba', 'profesional', 'empresarial'] })
    .notNull()
    .default('prueba'),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
})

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

export type Business = typeof businesses.$inferSelect
export type Availability = typeof availability.$inferSelect
export type Contact = typeof contacts.$inferSelect
export type Message = typeof messages.$inferSelect
export type Appointment = typeof appointments.$inferSelect
export type WaSession = typeof waSessions.$inferSelect
export type WaStatus = WaSession['status']
