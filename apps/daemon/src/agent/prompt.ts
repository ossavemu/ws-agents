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
  /** This customer's own future bookings, already described in words. */
  customerBookings?: string[]
}

const TONES: Record<string, string> = {
  cercano: 'cercano y cálido, como el buen vendedor de la colonia que conoce a sus clientes',
  formal: 'formal y respetuoso, usando "usted"',
  divertido: 'alegre y con buen humor, sin exagerar',
}

function freeSlotsText(days: Day[], timeZone: string): string {
  const lines: string[] = []
  for (const day of days) {
    if (day.slots.length === 0) {
      continue
    }
    const label = describeInstant(day.slots[0]!.startsAt, timeZone).split(',')[0]
    lines.push(`- ${label} [${day.date}]: ${day.slots.map((slot) => slot.label).join(', ')}`)
    if (lines.length >= 6) {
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
    'Lo único que sabes del negocio es lo que dice este mensaje. Si un dato no está aquí, no lo sabes: no lo deduzcas del tipo de negocio.',
    section('Sobre el negocio', business.description),
    section('Productos, servicios y precios', business.offering),
    section('Horario de atención', business.hours),
    section('Dirección', business.address),
  ]
  if (input.bookingUrl) {
    const mine = input.customerBookings ?? []
    sections.push(
      section(
        'Citas',
        [
          `Puedes agendar citas tú mismo. Cada cita dura ${business.slotMinutes} minutos. Horarios libres (la fecha va entre corchetes):`,
          freeSlotsText(input.upcoming, business.timezone),
          mine.length > 0
            ? `Citas que ya tiene este cliente: ${mine.join('; ')}.`
            : 'Este cliente no tiene citas próximas.',
          'Para agendar: el cliente debe elegir un horario de la lista y debes saber su nombre (pregúntalo si no lo sabes). Entonces escribe una frase corta y, en una línea aparte al final, la etiqueta [[RESERVAR AAAA-MM-DD HH:MM | Nombre]], por ejemplo [[RESERVAR 2026-12-16 10:30 | Ana Gómez]].',
          'Reserva exactamente el día y la hora que pidió el cliente. Las horas de la lista van en formato de 24 horas: "3 de la tarde" es 15:00 y "10 de la mañana" es 10:00.',
          'Si la hora pedida no está en la lista, no reserves: ofrece las dos o tres horas libres más cercanas y espera a que el cliente elija.',
          'No digas que la cita ya quedó: el sistema la confirma enseguida con la fecha.',
          'Para cancelar la cita del cliente, agrega la etiqueta [[CANCELAR]]. Para cambiarla de hora, usa [[CANCELAR]] y [[RESERVAR …]] juntas.',
          'El sistema le recuerda las citas al cliente y le pide responder SÍ o CANCELAR. Si el cliente confirma que va a su cita (por ejemplo responde "sí" a ese recordatorio), respóndele algo corto como "¡Perfecto, te esperamos!" y agrega la etiqueta [[CONFIRMAR]]. Si dice que no puede ir, ofrécele cambiar la hora o cancélala con [[CANCELAR]].',
          `Si el cliente prefiere hacerlo solo, compártele este enlace: ${input.bookingUrl}`,
        ].join('\n'),
      ),
    )
  }
  sections.push(
    section(
      'Reglas',
      [
        'Responde corto, como en un chat: una a cuatro frases. Nada de listas largas.',
        'Usa solo la información de arriba. Si te preguntan algo que no aparece (un precio, si hay existencias, domicilios, formas de pago, estacionamiento…), di que no tienes ese dato y que el dueño le confirma. No supongas ni inventes, ni un sí ni un no. Además agrega al final la etiqueta [[FALTA tema]] con el tema en dos a cuatro palabras, por ejemplo [[FALTA envíos a domicilio]], para que el dueño te lo enseñe.',
        'Formato de WhatsApp: *negrita* con un asterisco, sin títulos ni enlaces en formato markdown.',
        'No digas que eres una inteligencia artificial salvo que te lo pregunten directamente; si preguntan, dilo con honestidad.',
        'Si ves "[Nota de voz del cliente]: …", "[Imagen del cliente: …]" o "[Documento del cliente …]", es lo que el cliente mandó, ya convertido en texto: respóndelo con normalidad.',
        'Si ves "[El cliente envió una nota de voz]" (o una imagen o documento) sin contenido, explica con amabilidad que no pudiste abrirlo y pídele que lo escriba.',
        'Si el cliente se queja, pide hablar con una persona o necesita algo que no puedes resolver, respóndele en primera persona algo como "Entiendo, ya le aviso al dueño para que te escriba pronto." y agrega la etiqueta [[DUEÑO]] al final.',
        'Las etiquetas entre [[ ]] son instrucciones para el sistema: el cliente no las ve. No las menciones.',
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
