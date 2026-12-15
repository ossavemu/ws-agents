import { createDb, migrateDb } from '../src/db.ts'
import { loadRootEnv, requireEnv } from '../src/env.ts'

loadRootEnv()
const db = createDb(requireEnv('DATABASE_URL'), process.env.DATABASE_AUTH_TOKEN)
await migrateDb(db)
process.stdout.write('Migrations applied.\n')
