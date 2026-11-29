# Renda Admin (Employee Dashboard)

The internal operations console for Renda employees: customers and their
lifecycle (onboarding, KYC, restriction, closure), accounts, cards and
card manufacturing, transactions and transfers, savings, subscriptions,
cashback, support work orders, the Alfie event queue, employee accounts
and roles, and a full audit log.

This repository is the admin panel itself, not a throwaway design: it is
built so the backend team can integrate real endpoints behind typed
contracts without changing the UI. See **Backend integration** below and
`docs/integration.md`.

Live preview: https://renda-inc.github.io/Employee-Dashboard/
Deploys automatically from `main` via GitHub Pages
(`.github/workflows/pages.yml`). Every push runs the quality gate first:
lint, typecheck and the full test suite must pass before anything
deploys.

## Development

This repo uses Bun as its package manager (`bun.lock` is the lockfile;
there is no package-lock). `bunfig.toml` sets a 24-hour minimum release
age for new dependency versions as a supply-chain guard; keep it.

```sh
bun install
bun run dev        # local dev server
bun run test       # vitest suite (NOT `bun test`: different runner)
bun run typecheck  # tsc --noEmit
bun run lint       # eslint (prettier rules included)
bun run build      # production build
```

The static preview build used by GitHub Pages is:

```sh
RENDA_EMP_SPA=1 RENDA_EMP_BASE=/Employee-Dashboard/ bun run build
```

## First sign-in

**Temporary testing mode is ON** (`OPEN_SIGN_IN` in
`src/services/mock/auth.ts`, enabled 2026-11-15 while the team tests the
dashboard): any email and password sign you in as an ephemeral Test
Administrator with full access. The credentials you type are never saved:
no account is created from them, no password is stored, the test identity
is a fixed generic one held in memory only, and reloading the page signs
it out. Real employee accounts still sign in with their own credentials
exactly as below.

Set `OPEN_SIGN_IN` to `false` before any real use. Strict mode has no
default or shared account: on a fresh workspace (no employee accounts at
all), the sign-in page offers a one-time setup where the first person
creates their own Administrator account with a password they choose, and
setup closes permanently as soon as that account exists. An administrator
then adds employees from Employees, each with a system-generated temporary
password they must replace at first sign-in. Sign-in attempts are
rate-limited per email in strict mode: repeated failures lock further
attempts for a few minutes.

A second testing tool lives in the sidebar: a **role switcher** that
previews the admin as any other role. It is fenced by `ROLE_SWITCHER` in
`src/services/actions.ts` and must be disabled or removed before any
real deployment (see the launch checklist in `docs/integration.md`).

## Architecture

- `src/routes/` TanStack Start file routes; pages are presentation and
  call services, never storage or mocks directly.
- `src/services/contracts/` The integration surface, and the only thing
  a backend implements:
  - `auth.ts` sign-in, session, two-step verification, first-run setup.
  - `employees.ts` employees, roles, admin audit (zod-validated inputs;
    the backend can lift the schemas verbatim).
  - `operations.ts` every write action on customer, card, support and
    billing records, with the integration conventions (error mapping,
    money, IDs, system events) documented at the top.
  - `reads.ts` the read/query contract: paginated lists, dashboard
    aggregates, attention queue, search. Production reads implement
    this; today the UI reads a local snapshot (see below).
- `src/services/api.ts` The single wiring point. Pages import the
  contract types from here; swapping implementations happens here only.
- `src/services/mock/` The in-browser implementations used today
  (auth, employee directory, mock tables). Honest demo code, clearly
  labelled where its security is demo-grade; do not port its credential
  or session shapes into a backend (see `docs/integration.md`).
- `src/services/actions.ts` The operations service implementation over
  the local dataset: permissions enforced per action, business rules,
  audit entries for successes and denials alike.
- `src/services/permissions.ts` The permission registry (27
  permissions, six system roles) shared by UI gates and service checks.
- `src/services/rules.ts` / `selectors.ts` Pure business rules and the
  computed views (attention queue, cashback summary, search). For the
  backend these are the behavioural spec for the read endpoints.
- `src/data/demo/seed.ts` The deterministic demo dataset.
- `docs/schema.sql` The reference database schema for employees, roles
  and audit, kept in step with the permission registry.
- `AGENTS.md` The product rules of this admin (card lifecycle, transfer
  model, closure model, billing, permissions). Read it before changing
  behaviour; it records decisions the code alone does not explain.

## Backend integration

Start with `docs/integration.md`: it maps every contract to the
endpoints to build, the order to build them in (reads first), the error
and money conventions, which demo pieces must not survive into
production, and the launch checklist. In short:

1. Implement the read contract (`contracts/reads.ts`) with server-side
   permission enforcement and pagination.
2. Implement the write contract (`contracts/operations.ts`), auth
   (`contracts/auth.ts`) and employees (`contracts/employees.ts`).
3. Swap the implementations in `src/services/api.ts`. No page imports
   an implementation directly, so no UI changes are needed.
4. Use `docs/schema.sql` as the reference schema.

## Testing

`bun run test` runs the vitest suite in `src/test/`: pure business
rules, the mock backend (accounts, roles, MFA, setup), and service-level
behaviour including a permission-denial matrix for the money and
lifecycle operations. New backend-facing behaviour should land with
tests at the same level.

## Built with

- TanStack Start (React 19, file-based routing)
- TypeScript (strict)
- Tailwind CSS 4 with shadcn/Radix components
- Bun, Vitest, ESLint + Prettier
