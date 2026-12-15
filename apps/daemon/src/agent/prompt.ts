import type { Day } from '@ws-agents/core/booking'
import { describeInstant } from '@ws-agents/core/booking'
import type { Business } from '@ws-agents/core/schema'
import type { ChatMessage } from './llm.ts'

export type HistoryItem = { author: 'customer' | 'assistant' | 'owner'; body: string }

export type PromptInput = {
  business: Business
  customerName: string
  history: HistoryItem[]
  /** The customer's new message(s), already joined. */
  incoming: string
  now: number
  bookingUrl: string | null
  upcoming: Day[]
}

const TONES: Record<string, string> = {
  cercano: 'cercano y cálido, como un buen vendedor de barrio que conoce a sus clientes',
  formal: 'formal y respetuoso, usando "usted"',
  divertido: 'alegre y con buen humor, sin exagerar',
}

function freeSlotsText(days: Day[], timeZone: string): string {
  const lines: string[] = []
  for (const day of days) {
    if (day.slots.length === 0) {
      continue
    }
    const first = day.slots.slice(0, 6)
    const label = describeInstant(first[0]!.startsAt, timeZone).split(',')[0]
    lines.push(`- ${label}: ${first.map((slot) => slot.label).join(', ')}${day.slots.length > 6 ? '…' : ''}`)
    if (lines.length >= 5) {
      break
    }
  }
  return lines.length > 0 ? lines.join('\n') : '- No hay horarios libres en los próximos días.'
}

export function buildSystemPrompt(input: Omit<PromptInput, 'history' | 'incoming'>): string {
  const { business } = input
  const tone = TONES[business.tone] ?? business.tone
  const sections = [
    `Eres ${business.assistantName}, quien atiende el WhatsApp de "${business.name}". Hablas en nombre del negocio, en español, con un tono ${tone}.`,
    `Hoy es ${describeInstant(input.now, business.timezone)} (zona ${business.timezone}). Estás hablando con ${input.customerName || 'un cliente'}.`,
    section('Sobre el negocio', business.description),
    section('Productos, servicios y precios', business.offering),
    section('Horario de atención', business.hours),
    section('Dirección', business.address),
  ]
  if (input.bookingUrl) {
    sections.push(
      section(
        'Citas',
        `El cliente puede reservar una cita aquí: ${input.bookingUrl}\nPróximos horarios libres:\n${freeSlotsText(input.upcoming, business.timezone)}\nCuando alguien quiera una cita, sugiere uno o dos horarios libres y envía el enlace para que la confirme. No confirmes citas tú mismo.`,
      ),
    )
  }
  sections.push(
    section(
      'Reglas',
      [
        'Responde corto, como en un chat: una a cuatro frases. Nada de listas largas.',
        'Usa solo la información de arriba. Si no sabes un precio, una existencia o un dato, dilo y ofrece que el dueño le confirma. Nunca inventes.',
        'Formato de WhatsApp: *negrita* con un asterisco, sin títulos ni enlaces en formato markdown.',
        'No digas que eres una inteligencia artificial salvo que te lo pregunten directamente; si preguntan, dilo con honestidad.',
        'Si ves algo como "[El cliente envió una nota de voz]" o una imagen sin texto, explica con amabilidad que por ahora solo lees mensajes escritos y pídele que lo escriba.',
        'Si el cliente se queja o pide hablar con una persona, discúlpate y dile que el dueño le escribirá pronto.',
      ].join('\n'),
    ),
  )
  sections.push(section('Instrucciones del dueño', business.extraInstructions))
  return sections.filter(Boolean).join('\n\n')
}

function section(title: string, body: string): string {
  const trimmed = body.trim()
  return trimmed ? `## ${title}\n${trimmed}` : ''
}

export function buildMessages(input: PromptInput): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: buildSystemPrompt(input) }]
  for (const item of input.history) {
    if (item.author === 'customer') {
      messages.push({ role: 'user', content: item.body })
    } else {
      messages.push({ role: 'assistant', content: item.body })
    }
  }
  messages.push({ role: 'user', content: input.incoming })
  return messages
}
