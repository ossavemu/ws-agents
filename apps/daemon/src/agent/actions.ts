/** What the assistant asked the system to do, written as tags at the end of its reply. */
export type Action =
  | { kind: 'book'; date: string; minute: number; name: string }
  | { kind: 'cancel' }
  | { kind: 'confirm' }
  | { kind: 'handoff' }
  /** Something the customer asked that the assistant had no data for. */
  | { kind: 'gap'; topic: string }

const TAG = /\[\[([^[\]]*)\]\]/g
const BROKEN_TAG = /\[{1,2}\s*(RESERVAR|CANCELAR|CONFIRMAR|DUE[NÑ]O|FALTA)\b[^\]\n]*\]{0,2}/giu
const GAP = /^FALTA:?\s+(.{2,60})$/i
const MAX_GAPS = 3
const BOOK = /^RESERVAR\s+(\d{4}-\d{2}-\d{2})\s+(\d{1,2}):(\d{2})\s*(?:\|\s*(.*))?$/i

/**
 * Split a model reply into the text the customer sees and the actions it asked for.
 * Unknown or malformed tags are dropped from the text and ignored: a customer must never
 * see `[[…]]`, and a bad tag must never book anything.
 */
export function parseActions(reply: string): { text: string; actions: Action[] } {
  const actions: Action[] = []
  for (const match of reply.matchAll(TAG)) {
    const body = (match[1] ?? '').trim()
    const book = BOOK.exec(body)
    if (book) {
      const hour = Number(book[2])
      const minute = Number(book[3])
      if (hour < 24 && minute < 60) {
        actions.push({ kind: 'book', date: book[1]!, minute: hour * 60 + minute, name: (book[4] ?? '').trim() })
      }
      continue
    }
    const gap = GAP.exec(body)
    if (gap) {
      if (actions.filter((action) => action.kind === 'gap').length < MAX_GAPS) {
        actions.push({ kind: 'gap', topic: gap[1]!.trim() })
      }
      continue
    }
    const word = body
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
    if (word === 'CANCELAR' && !actions.some((action) => action.kind === 'cancel')) {
      actions.push({ kind: 'cancel' })
    } else if (word === 'CONFIRMAR' && !actions.some((action) => action.kind === 'confirm')) {
      actions.push({ kind: 'confirm' })
    } else if (word === 'DUENO' && !actions.some((action) => action.kind === 'handoff')) {
      actions.push({ kind: 'handoff' })
    }
  }
  const text = reply
    .replace(TAG, '')
    // Half-written tags and chat-template tokens are noise the customer must not see.
    .replace(BROKEN_TAG, '')
    .replace(/<\|[^|>]*\|>/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  // Only the first booking counts: one turn books one slot.
  const firstBook = actions.findIndex((action) => action.kind === 'book')
  return { text, actions: actions.filter((action, index) => action.kind !== 'book' || index === firstBook) }
}
