import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Tokens spent on one provider per UTC day. OpenAI's complimentary daily tokens (for
 * organizations that share traffic) bill the whole request that crosses the daily cap, so
 * the daemon stops before it: past the limit the next provider answers instead.
 * The count is kept in a small file so a restart does not reset it.
 */
export class DailyTokens {
  readonly limit: number
  #now: () => number
  #file: string | null
  #day = ''
  #used = 0

  constructor(limit: number, file: string | null = null, now: () => number = Date.now) {
    this.limit = limit
    this.#file = file
    this.#now = now
    if (file) {
      try {
        const saved = JSON.parse(readFileSync(file, 'utf8')) as { day?: unknown; used?: unknown }
        if (typeof saved.day === 'string' && typeof saved.used === 'number') {
          this.#day = saved.day
          this.#used = saved.used
        }
      } catch {
        // No file yet, or an unreadable one: start the day at zero.
      }
    }
  }

  get used(): number {
    this.#roll()
    return this.#used
  }

  /** Whether another request still fits under today's limit. */
  available(): boolean {
    return this.limit > 0 && this.used < this.limit
  }

  add(tokens: number): void {
    this.#roll()
    this.#used += Math.max(0, Math.round(tokens))
    if (!this.#file) return
    try {
      mkdirSync(dirname(this.#file), { recursive: true })
      writeFileSync(this.#file, JSON.stringify({ day: this.#day, used: this.#used }))
    } catch {
      // Counting in memory still protects this run.
    }
  }

  #roll() {
    const day = new Date(this.#now()).toISOString().slice(0, 10)
    if (day !== this.#day) {
      this.#day = day
      this.#used = 0
    }
  }
}
