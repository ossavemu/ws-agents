import type { CoachField, CoachReply, CoachTurn } from '@ws-agents/core/coach'
import { COACH_FIELDS, parseCoachAnswer } from '@ws-agents/core/coach'
import type { Business, KnowledgeGap } from '@ws-agents/core/schema'
import type { ChatFn, ChatMessage } from './llm.ts'

/** Turns of the owner's chat with the coach that go back to the model. */
const HISTORY = 8

export function coachValues(business: Business): Record<CoachField, string> {
  return {
    description: business.description,
    offering: business.offering,
    hours: business.hours,
    address: business.address,
    extraInstructions: business.extraInstructions,
    tone: business.tone,
  }
}

/** The coach's prompt: the assistant's current settings, what customers asked and it could not answer, and the rules. */
export function buildCoachMessages(input: {
  business: Business
  gaps: KnowledgeGap[]
  history: CoachTurn[]
  text: string
}): ChatMessage[] {
  const { business, gaps } = input
  const values = coachValues(business)
  const settings = (Object.keys(COACH_FIELDS) as CoachField[])
    .map((field) => `### ${field} (${COACH_FIELDS[field].label})\n${values[field].trim() || '(vacío)'}`)
    .join('\n\n')
  const asked = gaps.length
    ? gaps
        .map(
          (gap) =>
            `- «${gap.topic}»: ${gap.count} ${gap.count === 1 ? 'vez' : 'veces'}${gap.question ? `. Ejemplo: «${gap.question.slice(0, 160)}»` : ''}`,
        )
        .join('\n')
    : '- Nada por ahora.'
  const system = [
    `Eres el coach de Clientfy. Ayudas al dueño de "${business.name}" a mejorar a ${business.assistantName}, su asistente de WhatsApp. Le hablas de tú, en español de México, corto y amable.`,
    '',
    `## Lo que ${business.assistantName} sabe hoy`,
    settings,
    '',
    `## Lo que sus clientes preguntaron y ${business.assistantName} no supo contestar`,
    asked,
    '',
    '## Cómo trabajas',
    '- Propón cambios concretos a esos campos. Precios y productos van en offering; reglas y políticas (envíos, pagos, estacionamiento, qué ofrecer o qué no decir) van en extraInstructions; horario en hours; dirección en address.',
    '- Nunca inventes datos del negocio: precios, costos, horarios, políticas, ni si algo se ofrece o no. Solo propones con datos que el dueño escribió en esta conversación o que ya están arriba. Si falta el dato, pregúntaselo y deja "changes" vacío.',
    '- action "add" agrega texto al final. "replace" cambia el texto de "find" por "text". "remove" quita el texto de "find". En "find" copia el texto actual exacto, letra por letra.',
    '- tone solo puede ser cercano, formal o divertido, con action "replace".',
    '- Si el cambio enseña algo de la lista de preguntas sin contestar, pon ese tema exacto en "gap".',
    '- Máximo 3 cambios por respuesta. El dueño los revisa y decide si los aplica: en "reply" no digas que ya quedó o que el asistente ya sabe algo; di que se lo propones.',
    '- En "reply" no uses los nombres técnicos de los campos (offering, extraInstructions…): di "tus precios", "tus reglas", "tu horario".',
    '- Si te saluda o pregunta qué mejorar, dile en una o dos frases qué le falta a su asistente, empezando por lo que más le preguntan sus clientes.',
    '',
    'Responde SOLO con JSON, sin texto antes ni después:',
    '{"reply": "lo que le dices al dueño", "changes": [{"field": "extraInstructions", "action": "add", "find": "", "text": "…", "why": "por qué ayuda, una frase", "gap": ""}]}',
  ].join('\n')
  return [
    { role: 'system', content: system },
    ...input.history
      .slice(-HISTORY)
      .map((turn): ChatMessage => ({ role: turn.role === 'owner' ? 'user' : 'assistant', content: turn.content })),
    { role: 'user', content: input.text },
  ]
}

/** One coach turn. Proposed changes that do not apply to the live settings are dropped. */
export async function runCoach(
  chat: ChatFn,
  input: { business: Business; gaps: KnowledgeGap[]; history: CoachTurn[]; text: string },
): Promise<CoachReply & { model: string }> {
  const completion = await chat(buildCoachMessages(input))
  // What the owner wrote in this chat is the only new data a proposal may use.
  const ownerText = [
    ...input.history.filter((turn) => turn.role === 'owner').map((turn) => turn.content),
    input.text,
  ].join('\n')
  return { ...parseCoachAnswer(completion.text, coachValues(input.business), ownerText), model: completion.model }
}
