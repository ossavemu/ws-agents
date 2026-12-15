/** "Panadería La Espiga" -> "panaderia-la-espiga". */
export function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

/** Room for about 500 products with prices, one per line. */
export const OFFERING_MAX = 40_000

/** A trimmed form field, capped so a pasted novel cannot fill the database. */
export function field(form: FormData, name: string, max = 2000): string {
  const value = form.get(name)
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?'
}

export function timeAgo(epochMs: number | null, now = Date.now()): string {
  if (!epochMs) {
    return ''
  }
  const minutes = Math.round((now - epochMs) / 60_000)
  if (minutes < 1) return 'ahora'
  if (minutes < 60) return `hace ${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `hace ${hours} h`
  const days = Math.round(hours / 24)
  return days === 1 ? 'ayer' : `hace ${days} días`
}
