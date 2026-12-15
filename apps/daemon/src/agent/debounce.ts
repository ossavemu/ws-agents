/**
 * Collects messages per chat and flushes them together once the chat goes quiet,
 * so "hola" + "tienen pan?" gets one answer instead of two. Flushes for one chat never overlap.
 */
export class ChatDebouncer {
  readonly #waitMs: number
  readonly #flush: (key: string, items: string[]) => Promise<void>
  readonly #pending = new Map<string, { items: string[]; timer: NodeJS.Timeout }>()
  readonly #running = new Map<string, Promise<void>>()

  constructor(waitMs: number, flush: (key: string, items: string[]) => Promise<void>) {
    this.#waitMs = waitMs
    this.#flush = flush
  }

  push(key: string, item: string): void {
    const pending = this.#pending.get(key)
    if (pending) {
      clearTimeout(pending.timer)
      pending.items.push(item)
      pending.timer = this.#schedule(key)
      return
    }
    this.#pending.set(key, { items: [item], timer: this.#schedule(key) })
  }

  #schedule(key: string): NodeJS.Timeout {
    return setTimeout(() => void this.#run(key), this.#waitMs)
  }

  async #run(key: string): Promise<void> {
    const previous = this.#running.get(key)
    if (previous) {
      await previous
    }
    const pending = this.#pending.get(key)
    if (!pending) {
      return
    }
    this.#pending.delete(key)
    const job = this.#flush(key, pending.items).finally(() => {
      if (this.#running.get(key) === job) {
        this.#running.delete(key)
      }
    })
    this.#running.set(key, job)
    await job.catch(() => undefined)
  }

  /** Drop everything waiting (on shutdown). */
  clear(): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
    }
    this.#pending.clear()
  }

  get size(): number {
    return this.#pending.size
  }
}
