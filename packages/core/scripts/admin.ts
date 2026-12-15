// Manage Clientfy admins: pnpm admin add <email> | remove <email> | list
import { eq } from 'drizzle-orm'
import { createDb } from '../src/db.ts'
import { loadRootEnv, requireEnv } from '../src/env.ts'
import { admins } from '../src/schema.ts'

const [command, raw = ''] = process.argv.slice(2)
const email = raw.trim().toLowerCase()
const usage = 'Usage: pnpm admin add <email> | remove <email> | list\n'

loadRootEnv()
const db = createDb(requireEnv('DATABASE_URL'), process.env.DATABASE_AUTH_TOKEN)

if (command === 'list') {
  const rows = await db.select().from(admins)
  process.stdout.write(rows.length ? `${rows.map((row) => row.email).join('\n')}\n` : 'No admins yet.\n')
} else if ((command === 'add' || command === 'remove') && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  if (command === 'add') {
    await db.insert(admins).values({ email }).onConflictDoNothing()
    process.stdout.write(`${email} is an admin. Sign in with it and open /admin.\n`)
  } else {
    await db.delete(admins).where(eq(admins.email, email))
    process.stdout.write(`${email} is no longer an admin.\n`)
  }
} else {
  process.stderr.write(usage)
  process.exit(1)
}
