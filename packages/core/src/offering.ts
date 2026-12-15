/**
 * Prices in the owner's list and in the assistant's replies. Free models fill a missing
 * price with a nearby one ("Pedicure" next to "Manicure: $200" became "$200"), so lines
 * without a price are marked before the model sees them, and every price a reply quotes
 * must come from the business data or the chat.
 */

const PRICE = /\$\s*\d|\d[\d.,]*\s*(mil|pesos?|mxn|cop|usd)\b|\d[.,]\d{3}|gratis|sin costo|a convenir|consultar/i

/** True when an offering line states a price ("$250", "25 mil", "gratis"). */
export function hasPrice(line: string): boolean {
  return PRICE.test(line)
}

export const NO_PRICE_NOTE = '(sin precio: el dueño lo confirma)'

/** The offering with every product line that has no price marked as such. */
export function markUnpriced(offering: string): string {
  return offering
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      // Blank lines and headings ("Cortes:") are not products.
      if (!trimmed || trimmed.endsWith(':') || hasPrice(trimmed)) return line
      return `${line.trimEnd()} ${NO_PRICE_NOTE}`
    })
    .join('\n')
}

/** Money amounts quoted in a text, as digits: "$1,200" -> "1200", "300 pesos" -> "300". */
export function quotedPrices(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(/\$\s*(\d[\d.,]*)|(\d[\d.,]*)\s*(?:pesos?|mxn)\b/gi)) {
    const digits = (match[1] ?? match[2] ?? '').replace(/[.,]+$/, '').replace(/[.,]/g, '')
    if (digits) found.push(digits)
  }
  return found
}

/** Prices a reply quotes that appear nowhere in `source` (business data and the chat). */
export function inventedPrices(reply: string, source: string): string[] {
  const known = new Set((source.match(/\d[\d.,]*/g) ?? []).map((item) => item.replace(/[.,]/g, '')))
  const listed = quotedPrices(source)
    .map(Number)
    .filter((price) => price > 0)
  const quoted = quotedPrices(reply)
  const units = unitsIn(reply, quoted)
  return quoted.filter((price) => !known.has(price) && !isTotal(Number(price), listed, units))
}

/** Most units of one product a chat order adds up. */
const MAX_UNITS = 50

/** The quantities a reply names ("10 conchas", "2 orejas"): small numbers that are not prices. */
function unitsIn(reply: string, quoted: string[]): number[] {
  const withoutPrices = reply.replace(/\$\s*\d[\d.,]*|\d[\d.,]*\s*(?:pesos?|mxn)\b/gi, ' ')
  return (withoutPrices.match(/\b\d{1,2}\b/g) ?? [])
    .map(Number)
    .filter((count) => count >= 1 && count <= MAX_UNITS && !quoted.includes(String(count)))
}

/**
 * A total of listed prices for the quantities the reply names: "10 conchas, $150" at $15
 * each, or "3 conchas y 2 orejas: $81". A bare "$900" is not a total of anything.
 */
function isTotal(amount: number, listed: number[], units: number[]): boolean {
  const parts = new Set<number>([0])
  for (const price of listed) {
    for (const count of units) parts.add(price * count)
  }
  for (const first of parts) {
    if (first <= amount && first !== amount && parts.has(amount - first)) return true
    if (first === amount && first > 0) return true
  }
  return false
}
