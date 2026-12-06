# Backend integration guide

How to turn this admin panel from the in-browser demo into the real
thing. The UI is finished and contract-driven: pages import contract
types from `src/services/api.ts` and never an implementation, so the
backend work is implementing four contracts and swapping them in
`api.ts`. Product behaviour (what the buttons must do) is specified by
`AGENTS.md` in the repo root and by the demo service in
`src/services/actions.ts`; this guide covers the integration shape.

## Build order

1. **Reads first** (`src/services/contracts/reads.ts`). Today the UI
   reads a synchronous whole-dataset snapshot in the browser, which is
   the demo's biggest gap: no pagination and no server-side read
   enforcement. Implement the query contract with per-area view
   permissions enforced on the server, then re-plumb pages from the
   snapshot to the queries (the react-query pattern already used for
   the employee directory in `src/services/directory.ts` is the model).
2. **Writes** (`src/services/contracts/operations.ts`). The write
   contract, the demo implementation and the UI's usage are in exact
   agreement today; keep them that way.
3. **Auth and employees** (`contracts/auth.ts`,
   `contracts/employees.ts`). The employee contract's zod schemas are
   written to be lifted verbatim into the backend.

## Endpoint map (suggested REST shape)

Reads (all paginated with `limit` + opaque `cursor`, returning
`{ items, total, nextCursor }`; permission in brackets):

- `GET /customers`, `GET /customers/:id` [customers.view]
- `GET /accounts?customerId=` [accounts.view]
- `GET /transactions?customerId=&type=&status=` [transactions.view]
- `GET /transfers?customerId=&status=` [transactions.view]
- `GET /cards?customerId=`, `GET /card-orders?status=` [cards.view],
  `GET /manufacturing-batches` [manufacturing.manage: the
  manufacturing screens are the Card Operations workspace, and roles
  that merely work with cards never see them]
- `GET /support-cases?status=` [support.view]
- `GET /closure-requests` [customers.view]
- `GET /subscriptions?customerId=` [subscriptions.view]
- `GET /audit?customerId=` [audit.view]
- `GET /alfie-events` [alfie.view]
- `GET /cashback/summary`, `GET /cashback/entries` [transactions.view]
- `GET /dashboard/summary`, `GET /attention` (filtered to the caller's
  permissions server-side), `GET /search?q=` (per-area groups gated by
  their view permissions)

Writes: one endpoint per `OperationsService` method, named after the
method (`POST /customers/:id/restrict`, `POST /transfers/:id/cancel`,
`POST /cashback/payout-runs`, and so on). Each enforces the permission
the demo's `authorize()` call names for it, validates its input (see
below), applies the business rules from `AGENTS.md`, and writes the
same audit entries the demo writes, including a `Denied` entry for
permission refusals.

Auth and employees: implement `AuthService` and `EmployeeAdminApi` as
specified in their contract files, including the one-time first-admin
setup that permanently closes, system-generated temporary passwords
with forced change at first sign-in, and the last-Administrator
protection. `GET /admin/audit` is paginated (`limit`/`offset`, default
limit 200).

## Conventions

- **Errors.** Every error body carries a human-readable `message`; the
  UI toasts it verbatim. Map: permission failures 403, business-rule
  failures 422 (409 where the conflict is record state), missing
  records 404. The demo throws one error class for rule failures and
  not-found alike; split not-found out as specified in
  `contracts/operations.ts`. Preserve the sign-in result shape in
  `contracts/auth.ts`: it deliberately never reveals whether an email
  exists.
- **Money.** Integer minor units (cents) everywhere on the wire and in
  storage. The demo's float dollars are display-only; do not port the
  float arithmetic or the `round2` helpers.
- **IDs and references.** All IDs and human references (support case
  `SC-`, batch, transaction `TR-`, Interac `INT-`) are server-assigned.
  The Interac reference on a closure payout comes from the payment
  processor, never generated client-side. The demo generates these in
  the browser only because there is no server.
- **Timestamps.** UTC ISO 8601 strings.
- **Naming.** The operations models are camelCase; the employee
  contract mirrors its database columns in snake_case. Keep each
  resource's existing convention and own any translation in the API
  client layer in `api.ts`, not in pages.
- **Validation.** Types are not validation. The employee contract
  carries zod schemas; the operations service validates formats, enum
  membership and text lengths at runtime in `actions.ts` (email,
  phone, postal code, income bounds, note and subject caps, settings
  and preference whitelists). Re-enforce the same checks server-side.

## IDs and references

Every ID and reference format in the demo is a **placeholder**. The
backend defines the real formats at integration, and the panel treats
every ID and reference as an opaque string, so swapping formats is a
server-side change behind the one wiring point, `src/services/api.ts`.
Two decisions from Renda (2026-12-05):

- **User IDs are derived from name combinations** and are already set
  up in Renda's backend. The demo's public `RND-<digits>` IDs and
  internal `cus_NNN` IDs are replaced wholesale; nothing in the panel
  may assume their shape.
- **Reference formats for RenPay, Interac, general transactions,
  closure requests and support cases are not decided yet.** The
  demo's formats stand until the backend sets its own.

What the demo generates today, for orientation only: internal entity
IDs from one helper (`uid()` in `src/services/actions.ts`; UUIDs via
`newId()` in the employee mock); employee codes `EMP-<n>` from 1001;
support cases `SC-<sequential>`; card orders `CO-2026-<sequential>`
and replacements `RPL-2026-<sequential>`; manufacturing batches
`MB-<year>-W<week>`; cashback runs `CB-<payout Friday>`; closure
payout references `INT-<8 digits>` (in production this comes from the
Interac processor) with transaction references `TR-` / `TX-` /
`BIL-`; RenPay provider references `RP-<8 digits>` (seed data only;
the only transfer the demo creates at runtime is the closure payout).

**Do not port the demo's ID mechanics.** The browser demo cuts corners
that a backend must not inherit:

- Sequential numbers are computed by slicing digits out of existing
  reference strings (`SC-`, `RPL-2026-`, `CO-2026-` in `actions.ts`).
  Use database sequences or counters keyed by nothing but themselves.
- Account and card IDs are derived from the customer ID
  (`acc_<n>_ss`, in `actions.ts` and the seed), and a masked account
  identifier and the manufacturing PDF's customer token are derived
  from customer-ID characters. Server-issue opaque IDs instead;
  name-derived user IDs break every one of these derivations.
- Same-week batch suffixes are counted by matching the batch
  reference's prefix. Count rows, not strings.
- The demo detects an already-settled closure payout inside
  `accruedInterest` (`src/services/rules.ts`) by a transaction
  description prefix ("Account closure payout"). Use a structured
  marker instead: a transaction type or a link from the interest
  record to the payout that settled it.
- One production behaviour the demo simplifies: money or cashback
  that accrues between a closure's step-2 payout and its step-3
  completion. The demo marks late accruals Paid against the step-2
  reference as a backstop; production should compute the payout at
  completion, or re-check what is owed at step 3 and top it up, so
  nothing is ever marked paid that was not sent.

## Permissions

The registry is `src/services/permissions.ts`: 29 permissions, six
system roles, custom roles allowed. Client-side checks are
presentation only; the server enforces every read and write. Two
contract methods are deliberately permissionless because they are
self-scoped to the caller: `markNotificationsRead` and
`updatePreferences`. Scope them to the authenticated employee
server-side exactly as the demo scopes them to the signed-in record.

## System events, not employee actions

These state changes originate outside the admin. The demo exposes them
as methods or buttons so the flows can be exercised; in production
they are system or webhook events and must not be employee endpoints:

- Account issuance outcome (the demo's `simulateIssuanceResult`) and
  setup completion: provider/system callbacks.
- Card activation (`recordCardActivation`): reported by the card
  processor. Renda does not track card delivery; activation is the
  first signal a card arrived.
- Plus renewal attempts and the retry schedule
  (`recordRenewalAttempt`): run by the billing system on its own
  schedule. The admin has no control over retries by product decision.
- Cashback Friday payout: an automatic job every Friday (changed from
  month-end on 2026-12-05). The admin's Run payout button stands in
  for it in the demo only.
- SLA clocks (KYC review, support first action): settings exist in the
  admin as labelled placeholders; tracking is a backend build.

## Money-movement specifics

- **Pending Interac cancel** is the only admin action that touches a
  transfer, and only while it is still pending (sent, not yet
  accepted). Cancelling must release any hold the pending send placed
  on the sender's available balance; the demo only flips the records.
  Once a transfer is accepted it is final on both rails; RenPay return
  requests are notices to the recipient, never money movement.
- **Closure payout is one-time and idempotent.** Step 2 of a closure
  request sends it; step 3 adopts that payout (amount, email,
  reference) and must never create a second one. A request cancelled
  after its payout was sent keeps the payout details on the record.
  The payout amount is everything the customer is owed (2026-12-05):
  the account balances plus the interest and cashback accrued up to
  the closure, as line items on the one Interac transfer; the request
  records the interest and cashback components of the amount sent.
  Closure itself is a process (2026-11-29): there is no direct close
  endpoint. An employee starts a closure via `createClosureRequest`
  (reason and note, initiator recorded), available at any stage
  whether or not the account is restricted; a closure completes
  only as step 3 of processing a request.
- **Cashback runs** pay only `Accrued` entries, one credit per customer
  into Smart Spend. Earned cashback is never forfeited (2026-12-05,
  reversing the earlier forfeiture policy): a closing customer's
  unpaid cashback is settled by their closure payout, which marks the
  entries Paid, so runs exclude closed customers because there is
  nothing left to pay them, and run totals count amounts actually
  credited only.

## Demo-only: must not survive into production

- Open sign-in was removed on 2026-12-05: sign-in is strict, with
  one seeded demo administrator (demo-admin@renda.demo, password held
  only as a hash in the mock backend) as the preview's single account.
  Real deployments provision accounts through Cognito; the seeded
  account and its credential must not survive into production.
- The role switcher was removed on 2026-12-05 (it let an employee
  preview other roles against the client-side service). No
  server-side equivalent may exist.
- `resetDemoData` and `OperationsRepository`
  (`contracts/operations.ts`): demo dataset plumbing with no
  production equivalent.
- The mock credential and session shapes (`src/services/mock/`):
  single-round SHA-256 password hashing, unsigned non-expiring
  session JSON in localStorage, TOTP secrets stored beside the
  accounts, unlimited MFA attempts, client-side rate limiting. All
  labelled in code as not secure. Production needs a real password
  KDF (Argon2id or bcrypt), signed expiring session tokens, MFA
  attempt limits and replay protection, and server-side rate
  limiting.

## Launch checklist

- [ ] Private hosting for the panel. The current GitHub Pages deploy
      is public and cannot set security headers (no CSP); the real
      tool needs an authenticated, access-controlled host with a CSP
      and the usual security headers.
- [x] Open sign-in removed and role switcher removed (both 2026-12-05).
- [ ] Demo dataset and `resetDemoData` removed at production cutover
      (both still exist in the preview, fenced as demo-only above).
- [ ] Real auth per above; audit log retained server-side with the
      demo's coverage (successes and denials).
- [ ] Money in integer minor units; IDs and processor references
      server-assigned.
- [x] Lovable/Supabase credentials purged (done 2026-11-29): the
      original scaffold's `.env`, the Supabase integration folder and
      `supabase/config.toml` were removed from the entire git history
      and the cleaned history force-pushed, so no Lovable or Supabase
      key, project ID or URL remains in the repository. That Supabase
      project was Lovable's, not Renda's; no Supabase is connected
      today. When Renda creates its own backend project, its keys go
      in the secret store, never in the repo.
