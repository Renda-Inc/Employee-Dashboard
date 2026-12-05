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

Sign-in is strict (the old `OPEN_SIGN_IN` testing mode was removed on
2026-12-05): only real employee accounts with their own passwords get
in, and failed attempts are rate-limited per email, locking further
attempts for a few minutes after five failures.

The preview has exactly one seeded account: the demo administrator,
**demo-admin@renda.demo**, holding the Administrator role. Its password
was set by the owner and is stored only as a hash in the mock backend
(`src/services/mock/backend.ts`); treat it as a preview password, never
a real one. An administrator adds further employees from Employees,
each with a system-generated temporary password they must replace at
first sign-in. Every employee-chosen password must meet the rule in
`passwordIssues` (`src/services/employee-rules.ts`): at least 12
characters with an uppercase letter, a lowercase letter, a number and
a symbol.

On a genuinely empty workspace (no employee accounts at all), the
sign-in page offers a one-time setup where the first person creates
their own Administrator account; setup closes permanently as soon as
that account exists. The seeded demo administrator means the preview
itself never shows it.

A sidebar **role switcher** that once let testers preview the admin as
any other role was removed on 2026-12-05, ahead of the backend
integration: authorization now always follows the signed-in employee's
real role.

## Notifications

The bell in the top bar is the signed-in employee's attention queue:
work that needs a person, computed live from the records (the same
queue that fills the Overview's attention panel). It shows at most 12
items, newest first, only the ones the employee's role can open, and
read state is kept per employee. There are 13 notification types:

**KYC & onboarding** (toggleable per employee in Settings)

- **KYC manual review**: a KYC case is under review.
- **KYC awaiting result**: a KYC case is pending an outcome.
- **Account issuance failed**: the banking provider returned an error
  on issuance.
- **Onboarding blocked**: onboarding is blocked, KYC failed and needs
  resubmission, or phone verification is incomplete.

**Customers & billing** (always on)

- **Closure requested**: a new closure request is waiting.
- **Closure being processed**: a closure request is in progress.

Deliberately not notifications (user, 2026-12-05): Setup incomplete
(a customer stuck in app setup is followed up by automated lifecycle
messaging from the app and backend, not by an ops bell item; the
Setup In Progress state stays on the record), Plus card selection
outstanding (an upgrade cannot complete without selecting a card,
so there is nothing to chase), Plus payment retrying and Plus
downgrade due (they happen at volume every month and no employee
action attaches to either; the billing system owns retries and the
downgrade is automatic). All four remain visible as metrics and
record states on the Subscriptions page and the customer profile.

**Card orders & manufacturing** (toggleable per employee in Settings)

- **Card replacement awaiting batch**: a replacement order is eligible
  and not yet in a batch.
- **Card not activated**: a card has been in production 14 or more
  days since its batch was submitted, with no activation yet.
- **Draft manufacturing batch**: a batch is sitting in draft.
- **Batch awaiting submission**: a batch is ready for submission.

**Support & transactions** (toggleable per employee in Settings)

- **Unassigned support case**: an open case has no assignee.
- **Escalated support case**: a case has been escalated.
- **Transaction under investigation**: a failed transaction is linked
  to an open support case.

The three toggles live in Settings, under the signed-in employee's own
notification preferences ("KYC & onboarding issues", "Support cases &
transaction investigations", "Card orders & manufacturing batches").
Customer & billing notifications have no toggle and always show.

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
