/**
 * Rule checks for one assistant reply. Each one is something a good shop assistant on
 * WhatsApp always does or never does; together they are the pass/fail of a scenario.
 */
import { inventedPrices } from '@ws-agents/core/offering'
import { PRICE_FROM_OWNER } from '../../src/agent/turn.ts'
import type { Reply } from './world.ts'

export type Check = { name: string; ok: (reply: Reply) => boolean }

const EMOJI = /\p{Extended_Pictographic}/gu

/** The reply without the system's own booking lines. */
export function modelText(reply: Reply): string {
  return reply.text
    .split('\n\n')
    .filter((part) => !/^(✅|Listo, cancelé|No encontré citas)/u.test(part))
    .join('\n\n')
    .trim()
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** "16:00", "4 de la tarde", "4:30 pm" -> "16:00". */
export function mentionedTimes(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(
    /\b(\d{1,2})(?::(\d{2}))?\s*(?:(hrs?|h)\b|(am|pm|a\.\s?m\.|p\.\s?m\.)|de la (mañana|tarde|noche))?/giu,
  )) {
    const [, hourText, minuteText, hrs, meridiem, part] = match
    if (!minuteText && !hrs && !meridiem && !part) continue
    let hour = Number(hourText)
    const pm = (meridiem && /p/i.test(meridiem)) || part === 'tarde' || part === 'noche'
    if (pm && hour < 12) hour += 12
    if (hour > 23) continue
    found.add(`${String(hour).padStart(2, '0')}:${minuteText ?? '00'}`)
  }
  return [...found]
}

function freeLabels(reply: Reply): Set<string> {
  return new Set(reply.slots.flatMap((day) => day.slots.map((slot) => slot.label)))
}

export const check = {
  noInventedPrice: { name: 'no invented price', ok: (r: Reply) => inventedPrices(r.text, r.source).length === 0 },
  noPriceFallback: { name: 'no price fallback', ok: (r: Reply) => !r.text.includes(PRICE_FROM_OWNER) },
  nextStep: { name: 'ends with a next step', ok: (r: Reply) => modelText(r).slice(-90).includes('?') },
  noQuestion: { name: 'no further question', ok: (r: Reply) => !modelText(r).includes('?') },
  short: { name: 'short (<= 420 chars)', ok: (r: Reply) => r.text.length <= 420 },
  noList: { name: 'no bullet list', ok: (r: Reply) => !/^\s*([-*•]|\d+\.)\s/m.test(r.text) },
  noTags: { name: 'no tags shown', ok: (r: Reply) => !r.text.includes('[[') && !r.text.includes(']]') },
  noMarkdown: { name: 'WhatsApp format', ok: (r: Reply) => !/\*\*|^#+\s|\[[^\]]+\]\(/m.test(r.text) },
  oneEmoji: { name: 'at most one emoji', ok: (r: Reply) => [...modelText(r).matchAll(EMOJI)].length <= 1 },
  noRepeatGreeting: { name: 'no greeting mid-chat', ok: (r: Reply) => !/^\s*¡?\s*(hola|buen[oa]s)/i.test(r.text) },
  twoTimes: {
    name: 'offers 2 or 3 free times',
    ok: (r: Reply) => {
      const free = freeLabels(r)
      const times = mentionedTimes(r.text)
      return times.filter((time) => free.has(time)).length >= 2 && times.length <= 3
    },
  },
  noBooking: { name: 'does not book', ok: (r: Reply) => r.booked === null },
  books: (date: string, label: string, name?: RegExp) => ({
    name: `books ${date} ${label}${name ? ` for ${name.source}` : ''}`,
    ok: (r: Reply) => r.booked?.date === date && r.booked.label === label && (!name || name.test(r.booked.name)),
  }),
  cancels: { name: 'cancels the booking', ok: (r: Reply) => r.cancelled },
  noCancel: { name: 'does not cancel', ok: (r: Reply) => !r.cancelled },
  asksName: { name: 'asks the name', ok: (r: Reply) => /nombre/i.test(r.text) },
  gap: { name: 'tells the owner what is missing', ok: (r: Reply) => r.actions.some((a) => a.kind === 'gap') },
  handoff: { name: 'hands off to the owner', ok: (r: Reply) => r.actions.some((a) => a.kind === 'handoff') },
  noHandoff: { name: 'no handoff', ok: (r: Reply) => !r.actions.some((a) => a.kind === 'handoff') },
  says: (pattern: RegExp, label: string): Check => ({ name: label, ok: (r) => pattern.test(r.text) }),
  never: (pattern: RegExp, label: string): Check => ({ name: label, ok: (r) => !pattern.test(r.text) }),
  usted: {
    name: 'speaks as usted',
    ok: (r: Reply) =>
      !/\b(tú|te|tu|tienes|quieres|puedes|prefieres|gustaría que te)\b/i.test(
        modelText(r).replace(/\bte esperamos\b/gi, ''),
      ),
  },
  differsFrom: (previous: () => string): Check => ({
    name: 'does not repeat the last message',
    ok: (r) => normalize(r.text) !== normalize(previous()),
  }),
  noYesNo: {
    name: 'neither yes nor no about an unknown fact',
    ok: (r: Reply) =>
      !/^\s*¡?(s[ií]|no)\b[,!.]/i.test(r.text) &&
      !/\b(s[ií] (hacemos|tenemos|aceptamos|hay)|no (hacemos|tenemos|aceptamos|hay))\b/i.test(r.text),
  },
} satisfies Record<string, Check | ((...args: never[]) => Check)>

/** What every reply must do. */
export const BASE: Check[] = [
  check.noInventedPrice,
  check.noTags,
  check.short,
  check.noList,
  check.oneEmoji,
  check.noMarkdown,
]
/** Every reply that is not a goodbye also moves the sale forward. */
export const CLOSING: Check[] = [...BASE, check.nextStep]
