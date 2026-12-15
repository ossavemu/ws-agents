# ws-agents (Clientfy)

A WhatsApp assistant for small shops. The shopkeeper signs up, links their WhatsApp
with a QR or an 8-character code, and an AI assistant answers their customers:

- answers questions from the shop's own data (prices, hours, address) and says so when
  it does not know, instead of guessing;
- books, moves and cancels appointments inside the chat, checked against the real agenda;
- hands the chat to the owner (and tells them on WhatsApp) when a customer complains or
  asks for a person, and goes quiet when the owner replies from their phone;
- understands voice notes (Deepgram) and photos or PDFs (Google Gemini), when those keys
  are set.

Customers can also book from a public page, like a small Calendly, and the owner can
try the assistant from the app before linking WhatsApp ("Probar asistente").

The UI is in Spanish, mobile first, in the style of Apple's Human Interface Guidelines.

## How it fits together

```
apps/web      Astro (SSR) on Vercel: sign-in, onboarding, clients, agenda,
              assistant settings, public booking page /r/<slug>
apps/daemon   Node + Baileys: one process holds every WhatsApp session,
              runs the assistant, exposes a small private HTTP API
packages/core Shared schema (Drizzle + Turso/libSQL), booking math, phone helpers,
              the daemon API contract
```

The web app never talks to WhatsApp. It calls the daemon over HTTP with a shared
bearer secret, and relays the daemon's live session state to the browser over SSE.
Both apps read and write the same database. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run it locally

Requirements: Node 24 or later and pnpm 12.

```sh
pnpm install
cp .env.example .env
# Set DAEMON_SECRET to a random value of 32+ characters:
#   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
# Set OPENAI_API_KEY (https://platform.openai.com/api-keys) and/or FALLBACK_API_KEY, an
# OpenRouter key (https://openrouter.ai/keys) whose free models work too.
pnpm db:migrate
pnpm dev
```

- Web: <http://localhost:4321>. Auth runs in Clerk keyless mode with no keys: the
  first visit creates a temporary development instance. To keep your users, claim it
  from the banner in the corner and copy the keys into `.env`.
- Daemon: <http://127.0.0.1:4010>, bound to localhost only.

The assistant asks OpenAI first, within `OPENAI_DAILY_TOKENS` a day, then OpenRouter, then
Gemini. With none of the keys everything works except the assistant's answers: it sends a
short holding reply instead. Check the keys you set with
`pnpm --filter @ws-agents/daemon keys:check` (prints OK or FAIL, never the keys).

## Scripts

| Command                                       | What it does                                                       |
| --------------------------------------------- | ------------------------------------------------------------------ |
| `pnpm dev`                                    | Daemon and web together, with reload                               |
| `pnpm check`                                  | Lint, format check, typecheck, tests, build: run before every push |
| `pnpm lint` / `pnpm format`                   | oxlint and oxfmt                                                   |
| `pnpm db:generate`                            | New migration after changing `packages/core/src/schema.ts`         |
| `pnpm db:migrate`                             | Apply migrations to `DATABASE_URL`                                 |
| `pnpm admin add <email>`                      | Make a Clerk account an admin (`/admin`); also `remove`, `list`    |
| `pnpm --filter @ws-agents/daemon guard:train` | Retrain the decision model and print its scores                    |
| `pnpm --filter @ws-agents/daemon keys:check`  | Check the API keys in `.env` work, without printing them           |

## Configuration

All settings live in one `.env` at the repo root; `.env.example` lists them. The
important ones:

| Variable                                           | Used by | Notes                                                 |
| -------------------------------------------------- | ------- | ----------------------------------------------------- |
| `DATABASE_URL`, `DATABASE_AUTH_TOKEN`              | both    | `file:data/app.db` locally, `libsql://…` for Turso    |
| `DAEMON_SECRET`                                    | both    | Shared bearer secret, 32+ characters                  |
| `DAEMON_URL`                                       | web     | Where the web app reaches the daemon                  |
| `OPENAI_API_KEY`, `OPENAI_MODELS`                  | daemon  | First choice; `OPENAI_DAILY_TOKENS` caps a day        |
| `FALLBACK_API_KEY`, `LLM_MODELS`                   | daemon  | OpenRouter key and a fallback chain of `:free` models |
| `PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | web     | Empty = keyless dev mode                              |
| `PUBLIC_APP_URL`                                   | both    | Used in booking links the assistant shares            |

## Deploying

- **Database:** create a Turso database, run `pnpm db:migrate` with its URL and token.
- **Web:** import the repo in Vercel with root directory `apps/web`. Set the variables
  above (Clerk keys are required there).
- **Daemon:** any always-on machine with a disk. For now it runs on a Mac; expose it to
  Vercel with a tunnel (for example `cloudflared tunnel --url http://127.0.0.1:4010`)
  and set `DAEMON_URL` to the tunnel URL. The bearer secret protects every route.

## Security notes

- `data/` holds the WhatsApp session keys (`data/sessions/*.db`). Anyone with these
  files can use the linked WhatsApp account. Never commit or share them.
- Every daemon route, `/v1/health` included, requires the bearer secret, compared in
  constant time. The daemon listens on 127.0.0.1 by default.

## License

MIT. `apps/web/src/styles/apple.css` comes from
[dickwu/apple-design-skill](https://github.com/dickwu/apple-design-skill) (MIT).
