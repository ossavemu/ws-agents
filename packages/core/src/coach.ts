/**
 * The "Mejorar" coach: an agent that helps an owner improve their assistant. It proposes
 * changes to the assistant's settings; nothing is saved until the owner applies one, and a
 * change is applied against the live value, so a stale proposal cannot overwrite newer text.
 */

/** Settings the coach may change, with the same limits as the Asistente form. */
export const COACH_FIELDS = {
  description: { label: 'Qué hace tu negocio', max: 2_000 },
  offering: { label: 'Precios y productos', max: 40_000 },
  hours: { label: 'Horario', max: 500 },
  address: { label: 'Dirección', max: 300 },
  extraInstructions: { label: 'Instrucciones', max: 3_000 },
  tone: { label: 'Tono', max: 20 },
} as const

export type CoachField = keyof typeof COACH_FIELDS

export const TONE_VALUES = ['cercano', 'formal', 'divertido'] as const

/**
 * `add` appends a line or paragraph; `replace` swaps exact text for new text; `remove`
 * deletes exact text. `find` must appear in the current value, as written.
 */
export type CoachChange = {
  field: CoachField
  action: 'add' | 'replace' | 'remove'
  find: string
  text: string
  /** One short sentence for the owner: why this helps. */
  why: string
  /** The unanswered topic this change teaches, if any; applying it closes that topic. */
  gap: string
}

export type CoachTurn = { role: 'owner' | 'coach'; content: string }

export type CoachReply = {
  reply: string
  changes: CoachChange[]
  /** Proposals dropped because they carried a number (price, amount, time) the owner never gave. */
  invented: number
}

const isField = (value: unknown): value is CoachField => typeof value === 'string' && value in COACH_FIELDS

/**
 * The value after the change, or null when it cannot apply: `find` is not there, the result
 * is unchanged or too long, or a tone is not one of the known ones.
 */
export function applyChange(
  current: string,
  change: Pick<CoachChange, 'field' | 'action' | 'find' | 'text'>,
): string | null {
  const { max } = COACH_FIELDS[change.field]
  let next: string
  if (change.field === 'tone') {
    if (change.action !== 'replace' || !(TONE_VALUES as readonly string[]).includes(change.text)) return null
    next = change.text
  } else if (change.action === 'add') {
    const text = change.text.trim()
    if (!text || current.includes(text)) return null
    next = current.trim() ? `${current.trimEnd()}\n${text}` : text
  } else {
    if (!change.find || !current.includes(change.find)) return null
    next = current.replace(change.find, change.action === 'remove' ? '' : change.text)
    next = next
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^\n+/, '')
      .trimEnd()
  }
  return next === current || next.length > max ? null : next
}

/** "Envíos a Domicilio " -> "envios a domicilio": one topic, however it is written. */
export function gapKey(topic: string): string {
  return topic
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

/** Said instead of a reply that carried a price or amount the owner never gave. */
export const NEED_DATA =
  'Para prepararte ese cambio necesito el dato exacto de tu negocio. ¿Cuál es el precio o la cantidad?'

/** Numbers as digits only: "$1,200.50" -> "120050", "9 a.m." -> "9". */
function numbers(value: string): string[] {
  return (value.match(/\d+(?:[.,]\d+)*/g) ?? []).map((item) => item.replace(/[.,]/g, ''))
}

/**
 * Free models invent prices however they are told not to. A proposal may only use numbers
 * that appear in what the owner wrote or in the saved settings.
 */
export function usesOnlyKnownNumbers(text: string, evidence: string): boolean {
  const known = new Set(numbers(evidence))
  return numbers(text).every((item) => known.has(item))
}

/**
 * Read the coach model's answer. It is asked for JSON; free models sometimes wrap it in a
 * code fence or add words around it. Without valid JSON the whole answer is the reply and
 * nothing is proposed. Changes that do not apply to `current` are dropped.
 */
export function parseCoachAnswer(raw: string, current: Record<CoachField, string>, evidence = ''): CoachReply {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  let data: unknown = null
  if (start >= 0 && end > start) {
    try {
      data = JSON.parse(raw.slice(start, end + 1))
    } catch {
      data = null
    }
  }
  if (!data || typeof data !== 'object') {
    return { reply: raw.replace(/```[a-z]*|```/g, '').trim(), changes: [], invented: 0 }
  }
  const body = data as { reply?: unknown; changes?: unknown }
  const changes: CoachChange[] = []
  let invented = 0
  const known = `${evidence}\n${Object.values(current).join('\n')}`
  for (const item of Array.isArray(body.changes) ? body.changes.slice(0, 4) : []) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const action = entry.action
    if (!isField(entry.field) || (action !== 'add' && action !== 'replace' && action !== 'remove')) continue
    const change: CoachChange = {
      field: entry.field,
      action,
      find: typeof entry.find === 'string' ? entry.find : '',
      text: clip(entry.text, COACH_FIELDS[entry.field].max),
      why: clip(entry.why, 300),
      gap: clip(entry.gap, 80),
    }
    if (applyChange(current[change.field], change) === null) continue
    if (!usesOnlyKnownNumbers(change.text, known)) {
      invented += 1
      continue
    }
    changes.push(change)
  }
  const reply = clip(body.reply, 2_000)
  // Everything proposed was dropped, or the reply repeats a dropped number: ask for the data instead.
  if (invented > 0 && (changes.length === 0 || !usesOnlyKnownNumbers(reply, known))) {
    return { reply: NEED_DATA, changes, invented }
  }
  return { reply: reply || (changes.length ? 'Te propongo esto:' : ''), changes, invented }
}
