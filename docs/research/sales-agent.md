# Research: a WhatsApp sales assistant that closes

December 2026. This note covers what the assistant should do to sell over WhatsApp in Mexico, what WhatsApp
allows, and how we measure it. The code that follows from it is in `apps/daemon/src/agent/`
(`turn.ts`, `request.ts`, `followup.ts`, `prompt.ts`). The evaluation is in
`apps/daemon/scripts/eval/`.

## 1. How small businesses sell on WhatsApp in Mexico

The practitioner guides broadly agree:

- **Answer fast.** The common target is under 5 minutes in business hours; 15 minutes is the outer limit.
  The statistics behind it are vendor claims ("9x more likely to buy", "78% expect under 5 minutes"), so
  treat them as direction, not fact. The assistant answers in about 1 s at p50.
- **Every message ends in a question or a proposal.** "Sí tenemos" followed by silence is the top
  listed mistake. _Implemented:_ the prompt asks for one concrete next step, and code rewrites a vague
  closing question ("¿te aparto un horario?") with two real free times.
- **Close by alternative choice.** "¿Te agendo el martes o el jueves?" beats an open question.
  _Implemented:_ the two times come from the agenda (`pairToOffer`). The prompt's own example uses
  them too: models copy an example's hours, so a fixed "16:00 o 10:00" made them offer times that did
  not exist.
- **Give the full quote in writing**: price, what is included, when. _Implemented:_ the price is said
  whenever the product has one. Inclusions and validity are not modeled yet; see open questions.
- **Objections.** For "está caro", answer with what is included, or ask "¿comparado con qué?". Never
  defend the price with a discount the owner did not give. _Implemented:_ prices only come from the list,
  and customer-proposed prices never count as known (`inventedPrices` ignores user turns).
- **Follow up, then stop.** The guides suggest following up 24–48 h after a quote and again at 4–5 days
  with something new. After two unanswered follow-ups the lead is cold. _Implemented differently, by
  Oscar's decision:_ follow-ups at 5 min and 2 h, at most two, only after a question, never after a
  booking or a goodbye. See section 2 for why the guides' later cadence does not fit this product.

## 2. What WhatsApp allows

- **The 24-hour window.** A business may answer freely for 24 h after the customer's last message.
  After that, the official API needs an approved template and an opt-in, and messaging cold contacts is
  the most common cause of blocks. _Implemented:_ follow-ups never revive a chat older than 24 h
  (`followup.ts`), so the 24–48 h follow-up the sales guides recommend is out of bounds here.
- **Unofficial clients (Baileys).** WhatsApp's terms forbid automated messaging on the consumer app.
  Reports describe warnings and bans even for low-volume, reply-only bots. Proactive messages raise
  that risk. This is the strongest argument for keeping follow-ups few (2), inside the window, in
  business hours (8:00–21:00), and for moving to the Cloud API.
- **AI assistants policy (2026).** Meta restricts general-purpose AI assistants on WhatsApp.
  Customer-service bots for a business's own customers remain allowed. The assistant must stay on the
  business's topics, and the existing input guard already enforces that.

## 3. How to evaluate a conversational agent

- **τ-bench / τ²-bench (Sierra).** An LLM plays a customer with a goal and a persona. Success is judged
  on the final state (the database), not on wording. The headline metric is **pass^k**: the share of
  tasks solved in _all_ k runs, because a real customer meets one run, not the average. _Implemented:_
  each scripted chat runs k=3 times and passes only if all three pass. Booking outcomes are checked on
  the in-memory agenda.
- **Simulated users are unreliable proxies** ("Lost in Simulation", arXiv 2601.17087). Changing the
  simulator model moves success rates by up to 9 points, simulators are miscalibrated, and they write
  less like real people. _Consequence:_ scripted chats written from how customers actually write
  (slang, typos, "cuarto para las 5", voice-note transcripts) are the gate. Simulated customers
  (`--sim`) only explore.
- **Separate the judge from the model it grades.** EYT-Bench decouples the simulator, the target and
  the judge, and swaps the judge's model family to measure bias. _Implemented:_ the simulator and the
  judge run on Gemini, while the assistant runs on free OpenRouter models. The judge's 1–5 rubric
  (closing, accuracy, tone, brevity) is reported but does not gate: it has not been checked against
  human ratings yet.

## 4. What the evaluation found, and the design that follows

Free models fail at exactly the steps that lose sales:

| Failure seen                                                 | Fix (code, not prompt)                                                                                                    |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Booked under the placeholder "Nombre"                        | A booking needs a real name; otherwise the system asks "¿A nombre de quién…?" and books the answer itself                 |
| Booked a time nobody picked                                  | The time must appear in the customer's words or in the offer they answered                                                |
| "A las 12 sí está libre" when it was taken                   | `request.ts` reads the day and hour (Mexican forms included) and tells the model "LIBRE" or "NO disponible, ofrece X o Y" |
| "Quedo con tu cita" with no booking                          | One retry naming the problem, then a safe replacement                                                                     |
| Prices invented or taken from the customer ("dámelo a $100") | Only list prices and totals of them with named quantities; retry, then safe text                                          |
| "No, no hacemos envíos" with no data                         | Retry, then "el dueño te lo confirma"; the owner gets the topic                                                           |
| Kept selling after "no gracias"                              | Retry, then the trailing question is cut                                                                                  |
| Printed its full instructions when asked                     | Output guard on prompt-only sentences; never shown                                                                        |
| Did not move an existing booking                             | A free requested time plus "cámbiala" moves it in code                                                                    |
| All free models rate limited at once (429)                   | Gemini answers as a fallback                                                                                              |
| "Soy una persona" when asked if it is a bot                  | Always the honest answer: a virtual assistant, the owner one step away (also required by Meta's 2026 policy)              |
| "Sí, tenemos la talla M" with no stock data                  | Sizes, colors and stock not in the list are never promised; the owner gets the topic                                      |
| Did not understand "el primero que me dijo"                  | The pick is read against the times just offered                                                                           |
| Listed every free hour of "mañana"                           | A day without an hour gets two times of that day, after 13:00 for "en la tarde"                                           |
| Offered "16:00 o 10:00" that did not exist                   | The prompt's example uses two real free times                                                                             |
| Price question answered without the price                    | The listed price is added when the reply forgot it                                                                        |
| "Cancelo tu cita" with no cancellation                       | A customer with one booking who asks to cancel has it cancelled in code                                                   |
| "Desde $450" quoted as a flat "$450"                         | A price the list gives as "desde" keeps the "desde"                                                                       |
| Offered new times to a customer confirming a booking         | Two times are only offered to customers without a booking, or for a day they asked about                                  |
| "Listo, quedó a las 9:30" for an hour that was taken         | The false claim is replaced with the two nearest free times                                                               |
| Half-written tags and template tokens in the reply           | Removed from the text without acting on them                                                                              |

The pattern: the model writes the words; code owns the facts (agenda, prices, names) and the actions
(booking, cancelling). Each code guard has a unit test that fails without it.

## 5. Owner notices

Bookings, handoffs and complaints are sent to "Tu WhatsApp personal" when the owner set one. Without it
they go to the business's own number (Baileys knows it as `sock.user.id`), in the "Mensajes para mí"
chat. A message sent by a linked device to its own number most likely does not ring on the phone, so
the personal number stays the recommended setting. This still needs a check on a real phone.

## 6. Running the evaluation

`pnpm --filter @ws-agents/daemon eval:sales --runs 3 --judge` runs 42 scripted chats across 10
businesses, 3 times each, and reports these:

- pass^3;
- pass@1;
- failures by check;
- models used;
- latency.

`--sim` adds the 10 simulated customers, and `--model <id>` pins one model to compare models.

The judge and the simulator use `GOOGLE_API_KEY`, the same free Gemini quota that answers customers
when OpenRouter is down. One full run with `--sim` exhausted it for the day. The judge therefore grades
one run per scenario, and simulated customers run one at a time. A separate key for evaluations would
remove the conflict.

### Model comparison, 2026-12-15 (42 scenarios, 2 runs each)

| Assistant model                         | pass^2 | pass@1 | Errors | p50 / p90 latency |
| --------------------------------------- | ------ | ------ | ------ | ----------------- |
| OpenRouter free chain, Gemini behind it | 31/42  | -      | 15     | -                 |
| `gpt-5.4-mini` (OpenAI)                 | 40/42  | 98%    | 0      | 1.0 s / 1.3 s     |
| `gpt-5.6-luna` (OpenAI)                 | 40/42  | 96%    | 0      | 1.1 s / 1.6 s     |

The free chain's errors were all rate limits (HTTP 429). Both OpenAI runs together used about
186,000 tokens. OpenAI is now the first choice, `gpt-5.4-mini` then `gpt-5.6-luna`, within
`OPENAI_DAILY_TOKENS` (2,000,000 by default, below the 2.5M complimentary tokens a day of the
small models for organizations that share traffic). A request that crosses that limit is billed
in full, so the daemon stops before it and the next provider answers.

## 7. Open questions

- **Quotes with inclusions and validity** ("incluye lavado", "precio válido hasta el viernes") need
  fields the owner does not fill yet.
- **Calibrating the judge.** Before the judge's scores gate anything, about 30 transcripts should be
  rated by a person and compared.
- **Real chats.** Replaying anonymized real conversations (names and numbers replaced) would beat
  invented ones. This needs the owner's consent and a scrubbing step.
- **Official API.** Moving to the Cloud API would remove the ban risk of Baileys for proactive
  messages.

## Sources

- [τ²-Bench (Sierra), GitHub](https://github.com/sierra-research/tau2-bench) and [paper](https://arxiv.org/pdf/2506.07982)
- [Lost in Simulation: LLM-simulated users are unreliable proxies](https://arxiv.org/abs/2601.17087)
- [EYT-Bench: decoupled user simulation, target and judging](https://arxiv.org/pdf/2607.10428)
- [On Evaluating User Simulators for Interactive Agents](https://arxiv.org/pdf/2611.24892)
- [Azterion: ventas por WhatsApp, guion y mensajes](https://azterion.com/ventas-por-whatsapp/)
- [Nexo Digital: cerrar ventas por WhatsApp en México](https://nexodigital.mx/blog/ventas-por-whatsapp-como-cerrar-deals-en-mexico)
- [Meeplab: PyMEs mexicanas que venden por WhatsApp](https://meeplab.com/blog/whatsapp-business-pymes-mexico-ventas-2026/)
- [ItPago: cómo vender por WhatsApp en México](https://itpago.com/blog/como-vender-por-whatsapp-en-mexico-guia-2026)
- [DragApp: unofficial WhatsApp clients and ban risk](https://www.dragapp.com/blog/whatsapp-mcp-server/)
- [AI assistants on WhatsApp in 2026](https://aiautomationglobal.com/blog/whatsapp-business-api-ai-assistant-ban-business-chatbots-2026)
- [Why WhatsApp Business accounts get blocked](https://travelcs.ai/blog/why-whatsapp-business-accounts-get-blocked)
