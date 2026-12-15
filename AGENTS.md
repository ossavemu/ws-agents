# Working on ws-agents

- pnpm 12 monorepo, Node 24 type stripping: imports use `.ts` extensions and only
  erasable TypeScript syntax (no enums, no parameter properties, no namespaces).
- Run `pnpm check` before you say something is done. It runs oxlint, oxfmt, the
  typecheck of every package, vitest and the Astro build.
- `apps/web` uses TypeScript 6 because `astro check` does not support 7 yet; the
  rest uses TypeScript 7.
- Schema changes: edit `packages/core/src/schema.ts`, then `pnpm db:generate` and
  `pnpm db:migrate`. Commit the generated migration.
- Never read or commit `.env`, `data/` or `apps/web/.clerk/`: they hold secrets and
  WhatsApp session keys.
- Tests and fixtures use invented businesses and numbers only, never real ones.
- Mexico is the main market. UI copy is Mexican Spanish, short and friendly; examples use
  Mexican numbers (+52), pesos and addresses. Bare 10-digit phones are read as Mexican.
- Code, comments and commits are English.
