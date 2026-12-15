import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { fromRoot, repoRoot } from './env.ts'
import * as schema from './schema.ts'

export type Db = ReturnType<typeof createDb>

/** `file:data/app.db` becomes an absolute file URL under the repo root; remote URLs pass through. */
export function resolveDatabaseUrl(url: string): string {
  if (!url.startsWith('file:')) {
    return url
  }
  const file = fromRoot(url.slice('file:'.length))
  mkdirSync(path.dirname(file), { recursive: true })
  return `file:${file}`
}

export function createDb(url: string, authToken?: string) {
  const client = createClient({ url: resolveDatabaseUrl(url), authToken: authToken || undefined })
  return drizzle(client, { schema })
}

export async function migrateDb(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: path.join(repoRoot(), 'packages/core/migrations') })
}

export function newId(): string {
  return crypto.randomUUID()
}
