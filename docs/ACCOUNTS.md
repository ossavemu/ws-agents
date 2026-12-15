# Accounts, franchises and admin

Who can do what in Clientfy, and how a business gets to answer customers. Payments
are not built yet: wherever money would change hands, an admin flips a status by hand.

## Business model

| Customer       | Pays for                                       | How it starts                                     |
| -------------- | ---------------------------------------------- | ------------------------------------------------- |
| B2C shop       | 1 WhatsApp number, no reply limit, $990 MXN/mo | Signs up alone, 7-day free trial                  |
| B2B franchisee | N WhatsApp sessions, agreed with Clientfy      | An admin creates the franchise and its seat count |
| Franchise shop | Nothing to Clientfy; the franchisee pays       | The franchisee creates it and invites the owner   |

## Roles

All sign-ins go through Clerk. Roles live in our database, not in Clerk metadata, so
the app needs no Clerk secret to read or change them and works in keyless dev mode.

| Role           | Who                                                               | Sees                                              |
| -------------- | ----------------------------------------------------------------- | ------------------------------------------------- |
| Business owner | `businesses.owner_id` = their Clerk user id                       | `/app`: their own business only                   |
| Franchisee     | A verified email listed in `franchise_members`                    | `/franquicia`: their franchise and its businesses |
| Admin          | A verified email listed in `admins` (added with `pnpm admin:add`) | `/admin`: every business and franchise            |

A person can hold several roles: a franchisee can also own a shop.

Emails are matched only against the user's **verified** Clerk addresses, lowercased.
The first time a franchisee signs in, their Clerk user id is stored next to the email.

## Data

```
franchises          id, name, legal_name, tax_id, contact_email, max_sessions,
                    status (active | suspended), notes
franchise_members   franchise_id + email (pk), user_id (set on first sign-in)
admins              email (pk)
businesses          + franchise_id (null for B2C)
                    + status (trial | active | suspended), trial_ends_at
                    owner_id becomes nullable: a franchise shop has no owner until
                    the invitation is accepted
invites             id, business_id, email, token (unique), created_by,
                    expires_at, accepted_at
```

## Access: may the assistant answer?

One pure function, `accessOf(business, franchise, now)` in `packages/core/src/access.ts`,
used by the daemon before every turn and by the web to explain the state:

1. `businesses.status = suspended` → **suspended**.
2. The business belongs to a franchise → **active** while the franchise is active,
   otherwise **suspended**.
3. `status = active` → **active** (an admin marked it paid).
4. `status = trial` → **trial** until `trial_ends_at`, then **expired**.

Only `trial` and `active` answer customers. When a trial expires, the daemon tells the
owner once on WhatsApp. A suspended business cannot start a WhatsApp session.

## Seats

A franchise's seat count is the number of businesses with its `franchise_id`. The
franchisee cannot create a business past `max_sessions`. The shop is inserted first and
the seats counted after; a shop past the limit in creation order removes itself, so
requests at the same instant cannot overfill a franchise. Lowering the limit below the
current count does not remove anything; it only blocks new businesses and shows a
warning to both sides.

## Flows

**B2C sign-up.** Landing → "Probar gratis" → Clerk → `/app/bienvenida` → business with
`status = trial`, `trial_ends_at = now + 7 days` → link WhatsApp. Inicio shows the days
left. When it expires the assistant stops; the admin activates it after payment.

**Admin creates a franchise.** `/admin/franquicias` → name, legal name, tax id,
franchisee email, number of sessions. The franchisee signs in with that email and lands
on `/franquicia`.

**Franchisee adds a business.** `/franquicia` → "Nuevo negocio": name and the owner's
email. This creates the business (`franchise_id` set, no owner) and an invite link valid
14 days. The franchisee sends the link by email or WhatsApp.

**Owner accepts.** `/invitacion/<token>` → sign in → the page checks that one of the
user's verified emails is the invited one and that the user has no business yet →
`owner_id` = user → `/app/whatsapp` to link the number.

**Managing a business for someone else.** Admins and franchisees open any business they
may manage with "Administrar". That sets a `ws_biz` cookie (the business id) and the
normal `/app` pages work on that business, with a banner "Estás administrando …" and a
way back. Every request re-checks the permission; a stale or forged cookie falls back to
the user's own business. Franchisees can configure the assistant and read
conversations; that is part of the agreement with their shops.

## Not built yet

- Payments: charging B2C monthly and franchisees per seat; until then the admin sets
  `active` / `suspended` by hand.
- Moving a business between franchises, or turning a franchise shop into B2C.
- Several franchisee users with different permissions inside one franchise (today every
  member can do everything in that franchise).

## Status (2026-12-15)

Built:

- Schema and migrations 0002–0004: `franchises`, `franchise_members`, `admins`,
  `invites`; `businesses.franchise_id`, `status`, `trial_ends_at`; `owner_id` nullable;
  `plan` dropped. 0004 backfills the trial for databases that ran 0002 early.
- `packages/core/src/access.ts` (`accessOf`, `TRIAL_DAYS = 7`, `PRICE_MXN = 990`,
  `OFFERS` for the landing) with tests. `plans.ts` and the reply cap are gone.
- Daemon: no reply unless `accessOf(...).canReply`; one WhatsApp notice to the owner
  when the trial ends or the account is paused; `start` refuses a suspended business
  (403 `account_suspended`). Tests for trial, expired, franchise on and off.
- `pnpm admin add|remove|list <email>`.
- Web: `lib/roles.ts` (viewer, `canManage`, `actingBusiness`, `requireBusiness`),
  `lib/console.ts`; pages `/admin`, `/admin/negocios/[id]`, `/admin/franquicias`,
  `/admin/franquicias/[id]`, `/franquicia`, `/franquicia/negocios/[id]`,
  `/invitacion/[token]`, `POST /app/administrar`; "Estás administrando" banner and a
  role switcher in `AppShell`; trial card on Inicio; new prices on the landing.
- Keyless Clerk: `currentUser()` fails without a secret in @clerk/astro 4.1, so
  `roles.ts` reads verified emails from Clerk's Backend API, with `CLERK_SECRET_KEY` or,
  in development only, the SDK's own keyless file. Cached 60 s per user.

Checked: `pnpm check` (lint, format, types, 33 core + 71 daemon tests, build); the
admin list and the owner's Inicio load in the browser for the test users.

Checked end to end in the browser (2026-12-15, 26 checks, synthetic Clerk test users):
admin creates a franchise with 2 seats; the franchisee lands on `/franquicia`, creates
shops up to the limit and a posted third one is refused; two concurrent posts for the
last seat create exactly one shop; "Administrar" with banner, the franchisee saves the
assistant and leaves; another account is refused on the invite; the owner accepts and
sees what the franchisee saved; a forged `ws_biz` cookie is ignored; the owner cannot
open `/franquicia` nor the franchisee `/admin`; pausing the franchise shows on the
owner's Inicio, without the "Vincular WhatsApp" button; reactivating works.

Known gaps:

- Payments (by design). Contact goes to Clientfy's sales WhatsApp (`SALES_WHATSAPP`,
  a wa.me link with the message written): "Activar mi plan" / "Reactivar" on an expired
  or paused direct business, "Pedir más sesiones" and the paused-franchise notice on
  `/franquicia`, and the landing's "Franquicias · Hablemos". Empty hides the buttons
  (the landing button falls back to sign-up).
- Moving a shop between franchises, removing a shop from a franchise.
