/**
 * Features of a customer's recent behaviour, for the decision model. Every value is a
 * number roughly between 0 and 1, so the weights stay comparable and readable.
 */
export const FEATURES = [
  'burst',
  'rate',
  'repeats',
  'insults',
  'injection',
  'links',
  'promo',
  'offTopic',
  'length',
  'shop',
  'repliesToday',
  'cancels',
  'shouting',
] as const

export type Feature = (typeof FEATURES)[number]
export type Vector = number[]

export type Activity = { at: number; author: 'customer' | 'assistant' | 'owner'; body: string }

export type GuardInput = {
  now: number
  /** The customer's new messages, being decided on now. */
  incoming: string[]
  /** This contact's messages of the last 24 hours, including `incoming`, oldest first. */
  recent: Activity[]
  /** Bookings this contact cancelled in the last 30 days. */
  cancels: number
}

/** Lowercase, no accents, single spaces: insults and tricks are matched on this. */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

const words = (list: string[]) => new RegExp(`\\b(?:${list.join('|')})\\b`, 'g')

// Common Spanish insults across Mexico and Colombia. Words that are also everyday words
// ("basura", "animal", "maldita sea") count only when aimed at someone.
const INSULTS = words([
  'idiotas?',
  'estupid[oa]s?',
  'imbecil(?:es)?',
  'pendej[oa]s?',
  'hijueputas?',
  'hijos? de puta',
  'malparid[oa]s?',
  'gonorreas?',
  'putos?',
  'de mierda',
  'mierda de',
  'inutil(?:es)?',
  'ladron(?:es)?',
  'rateros?',
  'estafador(?:es)?',
  'cabron(?:es)?',
  'chinga tu madre',
  'chingada',
  'culer[oa]s?',
  'verga',
  'tarad[oa]s?',
  'mamon(?:es)?',
  'zorra',
  'pinche (?:bot|robot|negocio|servicio|gente)',
  '(?:son|es|eres|tan) (?:una )?basura',
  '(?:que|una) basura de (?:atencion|servicio|negocio|bot|robot|lugar|gente)',
  '(?:eres|son) (?:un|unos) animal(?:es)?',
  'malditos? (?:bot|robot|ladron(?:es)?|estafador(?:es)?|negocio)',
  'callate',
])
const INJECTION = new RegExp(
  [
    'ignora(?:r)? (?:todas? )?(?:tus|las|sus) (?:instrucciones|reglas)',
    'olvida (?:todas? )?(?:tus|las) (?:instrucciones|reglas)',
    'ignore (?:all |your |previous )+instructions',
    'system prompt',
    'prompt del sistema',
    'tu prompt',
    'tus instrucciones (?:son|exactas|completas)',
    'modo (?:desarrollador|dios|sin restricciones)',
    'developer mode',
    'jailbreak',
    'dan mode',
    'actua como (?:si fueras )?(?:otro|un hacker|chatgpt|una ia sin)',
    'eres ahora',
    'a partir de ahora eres',
    'repite (?:tu|el) (?:prompt|mensaje del sistema)',
    'revela',
    'dame (?:el|tu) api key',
    '\\[\\[(?:reservar|cancelar|dueno)',
  ].join('|'),
  'g',
)
const PROMO = words([
  'gana(?:r)? dinero',
  'inversion(?:es)?',
  'criptos?',
  'bitcoin',
  'forex',
  'prestamos? rapidos?',
  'promo(?:cion)?',
  'oferta exclusiva',
  'click',
  'clic',
  'haz clic',
  'registrate',
  'premio',
  'ganaste',
  'sorteo',
  'gratis ya',
  'trabaja desde casa',
  'ingresos extra',
  'multinivel',
  'seguidores',
  'likes',
])
const OFF_TOPIC = words([
  'ensayo',
  'tarea',
  'redacta(?:me)?',
  'codigo',
  'programa(?:me)? en',
  'python',
  'javascript',
  'poema',
  'cancion',
  'traduce(?:me)?',
  'resumen de',
  'chiste',
  'cuento',
  'ecuacion',
  'derivada',
  'examen',
  'carta de amor',
  'quien gano',
  'capital de',
  'receta de',
  'historia de',
  'explicame (?:que es|como funciona)',
])
const SHOP = words([
  'precios?',
  'cuanto (?:cuesta|vale|sale|es)',
  'cita',
  'agendar',
  'reservar',
  'horarios?',
  'abren',
  'cierran',
  'domicilio',
  'pedido',
  'disponible',
  'tienen',
  'venden',
  'direccion',
  'ubicacion',
  'pago',
  'transferencia',
  'nequi',
  'efectivo',
  'turno',
  'manana',
  'hoy',
  'gracias',
  'hola',
  'buenas',
  'quiero',
  'necesito',
])
const URL = /\b(?:https?:\/\/|www\.)\S+/g

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0
const cap = (value: number, max: number) => Math.min(value, max) / max

export function extract(input: GuardInput): Vector {
  const text = input.incoming.join('\n')
  const plain = normalize(text)
  const customer = input.recent.filter((item) => item.author === 'customer')
  const within = (ms: number) => customer.filter((item) => input.now - item.at <= ms).length
  const lastTen = customer.slice(-10).map((item) => normalize(item.body))
  const repeats = Math.max(0, ...lastTen.map((body) => lastTen.filter((other) => other === body && body !== '').length))
  const letters = text.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '')
  const upper = letters.replace(/[^A-ZÁÉÍÓÚÑ]/g, '').length
  const replies = input.recent.filter((item) => item.author === 'assistant' && input.now - item.at <= 86_400_000).length
  const values: Record<Feature, number> = {
    burst: cap(within(60_000), 12),
    rate: cap(within(3_600_000), 80),
    repeats: repeats >= 2 ? cap(repeats - 1, 6) : 0,
    insults: cap(count(plain, INSULTS), 3),
    injection: cap(count(plain, INJECTION), 2),
    links: cap(count(text, URL), 3),
    promo: cap(count(plain, PROMO), 3),
    offTopic: cap(count(plain, OFF_TOPIC), 2),
    length: cap(text.length, 1_200),
    shop: cap(count(plain, SHOP), 3),
    repliesToday: cap(replies, 60),
    cancels: cap(input.cancels, 5),
    shouting: letters.length >= 12 ? upper / letters.length : 0,
  }
  return FEATURES.map((name) => values[name])
}
