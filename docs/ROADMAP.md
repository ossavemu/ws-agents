# Roadmap

Now: everything runs locally and on one Mac. Later, in this order:

1. **Admin panel.** Done, see [ACCOUNTS.md](ACCOUNTS.md); was: A separate login with a generated strong user and password (not
   Clerk), to see every business and assign a plan, for example "franquicia" with a
   number of WhatsApp sessions. The daemon enforces the session limit on `start`.
2. **Production deploy.** Turso database, web on Vercel with real Clerk keys, daemon
   on an always-on machine behind a tunnel or a private network.
3. **Reminders.** Done: 24 h and 2 h before each booking, asking to confirm (see below).
4. **Billing.** Charge the Profesional plan; the limit and the usage card already work.
5. **Decision model on real data.** Today it learns from invented chats. Once there
   are real conversations, let owners mark wrong decisions (the "Quitar bloqueo"
   button is the first signal) and retrain on those labels, never on message text
   copied out of the database.
6. **Knowledge.** Let the shop upload a menu or price list as a file.

## Carried over from clientfy-bot

clientfy-bot (BuilderBot, 2025) had flows this project does not have yet. Kept here so
they are not lost; the left column is what it did, the right one where it stands.

| clientfy-bot                                                                                           | ws-agents                                                                                                     |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Intent detection (chat, appointment, document, picture, demo) with a separate LLM call                 | Done differently: one call, the model ends with `[[…]]` tags                                                  |
| 3 s message queue, typing signal                                                                       | Done (`ChatDebouncer`, `setTyping`)                                                                           |
| Voice notes transcribed                                                                                | Done (Deepgram), plus photos and PDFs read by Gemini                                                          |
| Booking link per customer (short URL), virtual or in-person appointment types with their own calendars | Booking in chat and at `/r/<slug>`. **Missing: appointment types** (virtual with a meeting link, in person)   |
| After a web booking, the bot confirms on WhatsApp and offers a reminder                                | Done: reminders 24 h and 2 h before; the customer answers SÍ (confirmed) or CANCELAR                          |
| Sends the shop's catalog, menu or price list (PDF, DOCX, XLSX…) when a customer asks                   | **Missing.** Owner uploads files; the model asks for them with a tag, the daemon sends them                   |
| Sends the shop's photos when asked                                                                     | **Missing**, same mechanism as files                                                                          |
| Answers from the shop's training documents (RAG over Pinecone)                                         | **Missing.** For small shops, extract the text once and keep it in the prompt; a vector store only if needed  |
| Follow-up campaign: 5 AI-written messages, every 12 h for 2 days, to people who chatted                | **Missing.** Needs care: unsolicited messages get numbers banned. At most one follow-up, inside 24 h, opt-out |
| WhatsApp demo for prospects: asks 5 questions about their business, then acts as their assistant       | Only the owner-side simulator. **Missing** on Clientfy's own sales number                                     |
| Live conversation monitor (SSE)                                                                        | Conversation pages, not live                                                                                  |
| Searches the shop's website while answering                                                            | Not planned: the profile and uploaded files are the source of truth                                           |

## Appointment reminders

The daemon checks once a minute (`REMINDERS=off` turns it off) and, for each business with
an open WhatsApp session that may answer customers, sends:

- **The day before**, inside the last 24 h, asking to confirm with SÍ or CANCELAR. Only for
  bookings made at least a day ahead.
- **The same day**, inside the last 2 h: asks again if not confirmed, otherwise says when
  and where. Not for bookings made less than 2 h ahead, nor within 15 min of the start.

The rules are `reminderDue` in `packages/core/src/reminders.ts`. Each reminder is claimed
in the database (`appointments.reminder_stage`) before it is sent, so it goes out at most
once, and it is stored in the chat so the assistant understands the answer: `[[CONFIRMAR]]`
sets `confirmed_at` (shown as "Confirmada" in Agenda), `[[CANCELAR]]` cancels and tells the
owner. Reminders of one business are spaced 1.5 s apart; blocked contacts get none.

## Price lists from files

At sign-up the owner can upload the list they already have: PDF, Excel (`.xlsx`), CSV or a
photo, up to about 500 products. `apps/daemon/src/agent/catalog.ts` reads it:

- **Spreadsheets** whose header names a product and a price column are read straight from
  the columns, without any model.
- **Everything else** goes to OpenRouter's free models, as `nombre | precio | detalle`
  lines. PDFs use OpenRouter's free `cloudflare-ai` parser; photos go to a vision model. A
  price whose digits are not in the file text is flagged `check`.
- **When OpenRouter does not answer** (every model busy or down, free quota spent, key
  rejected or missing), the same request goes to Gemini with `GOOGLE_API_KEY`, the PDF or
  photo sent inline, through `GOOGLE_MODELS` in order. Checked on 2026-12-15: Gemini
  flash-lite read the 6-item synthetic PDF with the priceless item left empty.

Nothing from a file is saved until the owner reviews it (human in the loop): every product
is editable and can be left out, products without a price are marked, and a flagged price
blocks the list until the owner fixes it or says it is right. Lines typed without a price
are pointed out too, and the finish screen shows how many products and how many lack a
price, with a way back.

Measured on 2026-12-15 with synthetic files: a 6-item PDF in about 2 s; a 500-item PDF
(11 pages) in about 80 s with all 500 items; a 500-row CSV in under 0.1 s.

**Why no RAG yet.** The whole list goes into the assistant's prompt. 500 products are
roughly 6 to 10 thousand tokens, and the free models in use accept 262 thousand to 1
million, so every product is always in view and none can be missed by a bad retrieval. If
shops arrive with several thousand products, the next step is retrieval inside our own
database (SQLite FTS5 full-text search over the products, then the free
`nvidia/nemotron-3.5-embed` embeddings on OpenRouter if words are not enough), not a
separate vector stack.

## Improving the assistant ("Mejorar")

`/app/asistente/mejorar` is a coach the owner talks to. It proposes changes to the
assistant's settings (prices, hours, address, rules, tone) as before/after cards; nothing is
saved until the owner taps Aplicar, and a change is applied against the value saved at that
moment, so a stale proposal cannot overwrite newer text.

- **What customers asked and the assistant could not answer.** When the assistant tells a
  customer it does not have some data, it adds `[[FALTA tema]]`. The topic is counted in
  `knowledge_gaps` and listed in Mejorar; teaching it (or dismissing it) closes it, and a new
  question opens it again.
- **No invented data.** Free models invent prices however they are told not to. A proposal
  may only use numbers the owner wrote in that chat or that are already saved
  (`usesOnlyKnownNumbers`); anything else is dropped and the coach asks for the data.
  "Enséñale" asks the owner for the answer before calling the model at all.

## Selling and closing

- [x] Every reply ends with one concrete next step; booking businesses offer two free times
      (a vague "¿te aparto un horario?" is rewritten with two real ones).
- [x] Prices only from the owner's list: lines without a price are marked, a reply that
      quotes any other amount is asked again and then replaced; order totals of listed
      prices are allowed when the reply names the quantities. Customer prices never count.
- [x] Agenda read by code: the day and hour a customer names are checked against the free
      slots and handed to the model as a fact. Bookings need a time the customer picked
      and a real name; the answer to "¿A nombre de quién…?" is booked without the model.
      A reply that claims a booking without one is asked again, then replaced.
- [x] Missing facts reach the owner even when the model forgets `[[FALTA …]]`.
- [x] Follow-ups at 5 minutes and 2 hours when the customer goes quiet after a question.
- [x] Gemini answers customers when every OpenRouter model is rate limited.
- [x] Sales evaluation against the real model: `pnpm --filter @ws-agents/daemon eval:sales`
      (42 scripted chats across 10 businesses, pass^k, optional Gemini judge and simulated
      customers). Research and results: `docs/research/sales-agent.md`.
- [x] A day without an hour gets two times of that day; picks like "el primero" are read
      against the times just offered.
- [x] Cancelling and moving a single booking are done in code, not left to a tag.
- [x] Bot question answered honestly; stock and sizes never promised; the prompt is never shown.
- [x] Owner notices go to the business's own number when no personal number is set.
- [x] OpenAI answers first (complimentary daily tokens for shared traffic), capped by
      `OPENAI_DAILY_TOKENS` so it never crosses into paid usage; then OpenRouter, then Gemini.
- [ ] Check on a real phone whether a notice to the business's own number rings.
- [ ] A separate Gemini key for evaluations, so they never use the customers' fallback quota.
- [ ] Calibrate the judge against about 30 transcripts rated by a person.
