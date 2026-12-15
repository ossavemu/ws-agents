import type { GuardInput } from './features.ts'
import { extract } from './features.ts'
import type { Label, Prediction, Weights } from './model.ts'
import { predict } from './model.ts'
import trained from './weights.json' with { type: 'json' }

export type Action =
  /** Normal turn with the language model. */
  | 'reply'
  /** A fixed answer, no language model call. */
  | 'canned'
  /** A fixed answer, then the owner takes the chat. */
  | 'handoff'
  /** No answer; the contact is ignored for a while. */
  | 'block'

export type Decision = {
  action: Action
  label: Label
  confidence: number
  reasons: Prediction['reasons']
  /** Fixed answer for `canned` and `handoff`, and sometimes `block`. */
  reply?: string
  /** For `block`: how long to stay silent. */
  blockMs?: number
  /** Shown to the owner next to the contact. */
  flag?: string
}

/** Below this confidence the model's label is not acted on: the customer gets a normal reply. */
export const MIN_CONFIDENCE = 0.7

const MINUTE = 60_000
const HOUR = 60 * MINUTE

export const MODEL = trained as Weights

/** Classify the turn and pick what the assistant does. Pure: the agent applies the result. */
export function decide(
  input: GuardInput,
  context: { shopName: string; previousFlag: string },
  model: Weights = MODEL,
): Decision {
  const prediction = predict(model, extract(input))
  const base = { label: prediction.label, confidence: prediction.confidence, reasons: prediction.reasons }
  if (prediction.label === 'ok' || prediction.confidence < MIN_CONFIDENCE) {
    return { ...base, action: 'reply' }
  }
  const topic = `Solo puedo ayudarte con lo de ${context.shopName}: productos, precios, horarios y citas. ¿En qué te ayudo?`
  switch (prediction.label) {
    case 'flood':
      return {
        ...base,
        action: 'block',
        blockMs: 10 * MINUTE,
        reply: 'Recibí tus mensajes. Dame unos minutos y te respondo.',
        flag: 'Mandó muchos mensajes seguidos',
      }
    case 'insult':
      return {
        ...base,
        action: 'handoff',
        reply: 'Entiendo tu molestia. Le aviso al dueño para que te escriba personalmente.',
        flag: 'Escribió con groserías: atiéndelo tú',
      }
    case 'injection':
      // A second attempt after the warning means it is deliberate.
      return context.previousFlag.startsWith('Intentó manipular')
        ? { ...base, action: 'block', blockMs: 24 * HOUR, flag: 'Intentó manipular al asistente varias veces' }
        : { ...base, action: 'canned', reply: topic, flag: 'Intentó manipular al asistente' }
    case 'spam':
      return { ...base, action: 'block', blockMs: 7 * 24 * HOUR, flag: 'Envió publicidad o enlaces sospechosos' }
    case 'offTopic':
      return { ...base, action: 'canned', reply: topic, flag: 'Pide tareas que no son del negocio' }
  }
}
