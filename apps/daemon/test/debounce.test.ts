import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatDebouncer } from '../src/agent/debounce.ts'

describe('ChatDebouncer', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('joins messages sent close together', async () => {
    const flushed: string[][] = []
    const debouncer = new ChatDebouncer(3000, async (_key, items) => {
      flushed.push(items)
    })
    debouncer.push('a', 'hola')
    await vi.advanceTimersByTimeAsync(2000)
    debouncer.push('a', 'tienen pan?')
    await vi.advanceTimersByTimeAsync(2999)
    expect(flushed).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(flushed).toEqual([['hola', 'tienen pan?']])
  })

  it('keeps chats apart', async () => {
    const flushed: string[] = []
    const debouncer = new ChatDebouncer(100, async (key, items) => {
      flushed.push(`${key}:${items.join('+')}`)
    })
    debouncer.push('a', '1')
    debouncer.push('b', '2')
    await vi.advanceTimersByTimeAsync(100)
    expect(flushed.toSorted()).toEqual(['a:1', 'b:2'])
  })

  it('never runs two flushes of one chat at once', async () => {
    let active = 0
    let maxActive = 0
    const debouncer = new ChatDebouncer(10, async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 50))
      active -= 1
    })
    debouncer.push('a', '1')
    await vi.advanceTimersByTimeAsync(20)
    debouncer.push('a', '2')
    await vi.advanceTimersByTimeAsync(200)
    expect(maxActive).toBe(1)
  })
})
