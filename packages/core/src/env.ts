import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The monorepo root: the nearest ancestor holding pnpm-workspace.yaml. */
export function repoRoot(start: string = path.dirname(fileURLToPath(import.meta.url))): string {
  let dir = start
  while (!existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
    const parent = path.dirname(dir)
    if (parent === dir) {
      return process.cwd()
    }
    dir = parent
  }
  return dir
}

/** Load the root `.env` into `process.env` without overriding variables already set. */
export function loadRootEnv(): void {
  const file = path.join(repoRoot(), '.env')
  if (existsSync(file)) {
    process.loadEnvFile(file)
  }
}

/** Resolve a path from the repo root unless it is absolute. */
export function fromRoot(target: string): string {
  return path.isAbsolute(target) ? target : path.join(repoRoot(), target)
}

export function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Missing environment variable ${name}. See .env.example.`)
  }
  return value
}
