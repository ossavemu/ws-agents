# Architecture

## Why one daemon process for all sessions

The old Clientfy created one 1 GB droplet per customer bot, each running its own
Node process. Baileys does not need that: `makeWASocket` can be called many times in
one process, and each socket only holds its own keys and a small cache.

Measured on this repo (macOS, Node 24, Baileys 7.2.2):

| Daemon state             | RSS     |
| ------------------------ | ------- |
| Idle, 0 sessions         | 268 MiB |
| 1 session waiting for QR | 274 MiB |

Most of the 268 MiB is the runtime, Baileys' protobuf definitions and libsignal,
paid once. The cost of each extra session is small, so one daemon holds every
shop's session. Measure again with real traffic before sizing a server.

## Pieces

```
browser ──HTTPS──▶ apps/web (Astro SSR, Vercel)
                    │   Clerk auth, pages, forms, SSE relay
                    │
                    ├──libSQL──▶ Turso (or file:data/app.db locally)
                    │
                    └──HTTP + bearer──▶ apps/daemon (Node, always on)
                                          │  SessionManager: Map<businessId, WaSession>
                                          │  WaSession: Baileys socket + SQLite auth state
                                          │  Agent: debounce → prompt → OpenRouter → reply
                                          ├──libSQL──▶ same database
                                          └──WebSocket──▶ WhatsApp
```

### packages/core

- `schema.ts`: Drizzle tables. Times are Unix milliseconds. A partial unique index on
  `(business_id, starts_at) where status = 'booked'` makes double booking impossible
  even under a race.
- `booking.ts`: slot math in the business's time zone, without a date library.
  `listSlots` drops wall times that do not exist (DST gaps), busy overlaps and slots
  too close to now. `isBookable` re-checks a slot on the server before inserting.
- `daemon-api.ts`: the HTTP contract both apps share.
- `plans.ts`: the plans from clientfy.com.mx (Prueba: 100 replies in total;
  Profesional: $990 MXN, 1,000 replies a month; Empresarial: no limit). Only replies
  the assistant sends count. The landing page draws its prices from here.

### apps/daemon

- `sessions/session.ts`: one Baileys socket per business. Keys live in
  `data/sessions/<businessId>.db` (Baileys' SQLite auth state). Logged-out (401),
  banned (403) and similar fatal codes wipe the keys; 440 means another client took
  over. Baileys' built-in reconnect policy handles network drops.
- `sessions/manager.ts`: starts, resumes on boot (only sessions that were linked),
  fans out state changes to SSE subscribers and stores them in `wa_sessions`.
- `agent/turn.ts`: one assistant turn. The prompt lists the free slots with their dates
  and the customer's own bookings. The model answers in text and may end with tags:
  `[[RESERVAR 2026-12-17 10:30 | Ana]]`, `[[CANCELAR]]`, `[[DUEÑO]]`. `actions.ts`
  strips every `[[…]]` (the customer never sees one) and the turn runs the actions
  through `Effects`: the live agent books through `core/appointments.ts` (same checks
  and unique index as the web page) and tells the owner; the simulator only checks.
  If the slot is gone, the reply is replaced with the nearest free times.
- `agent/media.ts`: voice notes go to Deepgram, photos and PDFs to Gemini, both with
  per-business and per-service daily caps. Without a key, or past the cap, the model
  sees a label like `[El cliente envió una nota de voz]` and asks the customer to write.
- Own messages: WhatsApp echoes the daemon's sends back as "from me", sometimes before
  `sendMessage` returns. The session picks the message ID before sending and ignores
  that echo, so only real owner replies pause the assistant.
- `agent/`: `ChatDebouncer` waits for the customer to stop typing (3 s) and never runs
  two replies for the same chat at once. The prompt is built from the business
  profile, the last 16 messages and the next free slots. `llm.ts` walks a list of
  OpenRouter `:free` models and falls through on errors or empty answers. When the
  owner writes from their own phone, the assistant pauses in that chat for 12 hours.
- `guard/`: a small local decision model that runs before every turn, with no network
  and no cost. It turns the last day of the chat into 13 numbers (message burst,
  repeats, insults, prompt-injection phrases, links, promo words, off-topic requests,
  replies spent today, recent cancellations…) and a softmax regression picks one of
  `ok`, `flood`, `insult`, `injection`, `spam`, `offTopic`. Below 70 % confidence it
  does nothing. Otherwise: a flood is paused for 10 minutes, insults go to the owner,
  injection and off-topic requests get a fixed answer without spending a model call
  (a second injection blocks for a day), spam is ignored for a week. Every decision
  leaves a note (`contacts.flag`) that the owner sees and can clear. Weights are
  trained on invented conversations by `pnpm --filter @ws-agents/daemon guard:train`
  (deterministic seed; it fails under 90 % macro F1) and committed as JSON, so a
  prediction is a dot product and can name the features that drove it.
- Plan limit: before each turn the agent counts the replies in the current period.
  When the plan runs out it stops answering and tells the owner once per period.
- `http/server.ts`: Hono. Bearer auth on `/v1/*`, business id validated by regex,
  SSE with a 15 s keep-alive.

### apps/web

- Clerk handles sign-in; `src/middleware.ts` guards `/app` and `/api/whatsapp`.
- Pages are server-rendered Astro with plain HTML forms (POST, then redirect), so
  they work on slow phones and need almost no JavaScript. The WhatsApp page is the
  exception: it listens to the SSE stream and draws the QR as an SVG on the server.
- `/r/<slug>` is public: pick a day, a time, write name and WhatsApp. The server
  re-checks the slot, inserts the booking and sends confirmations through the daemon
  (best effort: a booking is never lost because WhatsApp is offline).
- Styles: `apple.css` (tokens from the apple-design skill) plus `app.css`, the brand
  layer. One accent colour; every text pair meets WCAG AA in light and dark mode.

## Decisions

| Decision                        | Why                                                                                                   |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Baileys directly, no BuilderBot | The product should not depend on a wrapper's release pace                                             |
| TypeScript daemon, not Rust     | Baileys is the most active WhatsApp Web client; one process already removes the per-bot cost          |
| Turso/libSQL                    | SQLite locally with zero setup, the same driver in production                                         |
| Own booking page, no Calendly   | Free, works inside the assistant's flow, no extra account for the shop                                |
| Clerk                           | Free tier, Spanish UI, keyless local development                                                      |
| OpenRouter free models          | No cost to start; the fallback chain survives a model being rate limited                              |
| Linear decision model, not LLM  | Runs in microseconds on every message, costs nothing, explains itself, cannot be talked into anything |
