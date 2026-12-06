// Demo implementation of `OperationsService` (see contracts/operations.ts). Every action checks
// permission here (not just in the UI), enforces business rules and records an audit event.
// Integrations (KYC, card processor, billing, manufacturer) are simulated.
import type {
  AccountStatus,
  AuditEvent,
  CardDesign,
  CaseCategory,
  CaseLink,
  CasePriority,
  CaseStatus,
  Customer,
  DB,
  Plan,
  ReplacementReason,
  RestrictionKind,
} from "@/types/models";
import { CARD_DESIGNS, DEFAULT_EMPLOYEE_PREFERENCES } from "@/types/models";
import { dataNow } from "@/lib/format";
import { getState, resetState, setState } from "./store";
import {
  EDITABLE_FIELDS,
  type EditableField,
  type OperationalSettings,
  type OperationsService,
  type PersonalSettings,
} from "./contracts/operations";
import { can, PermissionError, RuleError, type Permission } from "./permissions";
import {
  activationBlocker,
  accruedCashback,
  accruedInterest,
  addMonths,
  batchIneligibility,
  billingDowngradeDue,
  cashbackPeriodLabel,
  CLOSURE_REASONS,
  closureBalanceSnapshot,
  closurePayableTotal,
  FREEZE_REASONS,
  HOLD_REASONS,
  PLAN_PRICES,
  REACTIVATION_WINDOW_DAYS,
  reactivationAvailable,
} from "./rules";

let seq = 0;
const uid = (p: string) => `${p}_${Date.now().toString(36)}${(++seq).toString(36)}`;

/** The dataset's own present for the relative time-window rules,
 * anchored per domain the way the manufacturing pages anchor to
 * batch timestamps: billing windows read the newest billing
 * timestamp, the reactivation window the newest closure. Never the
 * bare wall clock, so fixed-date demo data does not age out of its
 * windows (standing audit rule; `dataNow` in src/lib/format.ts). */
const billingNow = () =>
  dataNow(
    getState().subscriptions.flatMap((x) => [x.lastBillingAttemptAt, x.billingOutstandingSince]),
  );
const closureNow = () => dataNow(getState().customers.map((c) => c.closure?.closedAt));
const now = () => new Date().toISOString();
const name = (c: Customer) => `${c.firstName} ${c.lastName}`;

/* ------- Runtime input validation -------
 * TypeScript types evaporate at the API boundary, so the service
 * validates formats, enum membership and lengths itself, the same way
 * the employee contracts validate with zod. A backend implementation
 * must enforce the same checks server-side (see docs/integration.md). */
const MAX_NOTE = 2000;
const MAX_SUBJECT = 120;
function capText(label: string, value: string, max: number) {
  if (value.length > max) throw new RuleError(`${label} is too long (maximum ${max} characters).`);
}
function oneOf<T extends string>(label: string, value: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new RuleError(`Invalid ${label}: ${value}`);
  return value as T;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9\s().-]{7,30}$/;
const POSTAL_RE = /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/;

const SIGNED_OUT: DB["employees"][number] = {
  id: "",
  name: "Signed out",
  email: "",
  role: "",
  status: "Inactive",
};

/** The signed-in employee (synced from the employee directory at
 * sign-in). Authorization always follows this employee's real role:
 * the temporary role switcher that once let testers preview the
 * admin as another role was removed on 2026-12-05, ahead of the
 * backend integration, so nothing in the client can stand in for a
 * different role than the signed-in employee's own. */
export function currentEmployee(db: DB = getState()) {
  return db.employees.find((x) => x.id === db.currentEmployeeId) ?? SIGNED_OUT;
}

function pushAudit(d: DB, e: Omit<AuditEvent, "id" | "timestamp" | "employeeId">) {
  d.audit.unshift({ id: uid("aud"), timestamp: now(), employeeId: d.currentEmployeeId, ...e });
}

/** Throws (and audits the denial) when the current employee lacks a permission. */
function authorize(
  p: Permission,
  action: string,
  module: string,
  entityType: string,
  entityId: string,
  entityLabel: string,
) {
  const emp = currentEmployee();
  if (emp.status !== "Active" || !can(emp.role, p)) {
    setState((d) =>
      pushAudit(d, {
        action: `${action} attempted`,
        module,
        entityType,
        entityId,
        entityLabel,
        outcome: "Denied",
        details: `Role ${emp.role} lacks ${p}`,
      }),
    );
    throw new PermissionError(
      `Your role (${emp.role}) is not permitted to ${action.toLowerCase()}.`,
    );
  }
}

function getCustomer(id: string) {
  const c = getState().customers.find((x) => x.id === id);
  if (!c) throw new RuleError("Customer not found.");
  return c;
}

function activity(
  d: DB,
  customerId: string,
  type: DB["activity"][number]["type"],
  description: string,
  link?: DB["activity"][number]["link"],
) {
  d.activity.unshift({ id: uid("act"), customerId, type, description, timestamp: now(), link });
}

/* ---------------- Employee session ---------------- */

/** Mirrors the employee directory into the operations dataset so names, assignment and audit attribution resolve. */
export function syncDirectory(meId: string, employees: DB["employees"]) {
  setState((d) => {
    const ids = new Set(employees.map((e) => e.id));
    d.employees = [...d.employees.filter((e) => !e.directory && !ids.has(e.id)), ...employees];
    d.currentEmployeeId = meId;
  });
}

export function clearEmployeeSession() {
  setState((d) => {
    d.currentEmployeeId = "";
  });
}

function markNotificationsRead(ids: string[]) {
  setState((d) => {
    // Per employee (user decision, 2026-11-28): marking notifications
    // read affects only the employee who did it.
    const me = d.currentEmployeeId;
    if (!me) return;
    const existing = d.readNotificationIdsByEmployee[me] ?? [];
    d.readNotificationIdsByEmployee[me] = Array.from(new Set([...existing, ...ids]));
  });
}

/* ---------------- Customers ---------------- */

function updateCustomer(id: string, patch: Partial<Pick<Customer, EditableField>>) {
  const c = getCustomer(id);
  authorize("customers.edit", "Update customer information", "Customers", "Customer", id, name(c));
  // Format validation for the fields being changed: a real API receives
  // these as untrusted JSON, so formats are checked here, not trusted
  // from the TypeScript types.
  if (
    patch.email !== undefined &&
    (typeof patch.email !== "string" ||
      !EMAIL_RE.test(patch.email.trim()) ||
      patch.email.length > 254)
  )
    throw new RuleError("Enter a valid email address.");
  if (
    patch.phone !== undefined &&
    (typeof patch.phone !== "string" || !PHONE_RE.test(patch.phone.trim()))
  )
    throw new RuleError("Enter a valid phone number.");
  if (
    patch.postalCode !== undefined &&
    (typeof patch.postalCode !== "string" || !POSTAL_RE.test(patch.postalCode.trim()))
  )
    throw new RuleError("Enter a valid Canadian postal code.");
  if (
    patch.annualIncome !== undefined &&
    (typeof patch.annualIncome !== "number" ||
      !Number.isFinite(patch.annualIncome) ||
      patch.annualIncome < 0 ||
      patch.annualIncome > 100_000_000)
  )
    throw new RuleError("Annual income must be a number between 0 and 100,000,000.");
  for (const k of [
    "firstName",
    "lastName",
    "address",
    "city",
    "province",
    "maritalStatus",
    "employmentType",
    "occupation",
    "industry",
  ] as const) {
    const v = patch[k];
    if (v !== undefined && (typeof v !== "string" || !v.trim() || v.length > 200))
      throw new RuleError(`${k} must be text of at most 200 characters.`);
  }
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const k of EDITABLE_FIELDS) {
    if (k in patch && patch[k] !== undefined && patch[k] !== c[k]) {
      before[k] = c[k];
      after[k] = patch[k];
    }
  }
  if (!Object.keys(after).length) throw new RuleError("No changes to save.");
  setState((d) => {
    const x = d.customers.find((y) => y.id === id)!;
    Object.assign(x, after);
    // Product rule (user, 2026-11-17): contact details verified at sign-up
    // (email) and during onboarding KYC (phone) stay verified when they
    // change. Customers update them in the app with OTP, or support updates
    // them after the customer passes identity verification on the call or
    // chat. A support change therefore keeps the verified flags, and no
    // re-KYC is required. The sign-up email is kept on record separately
    // (signupEmail) and never overwritten.
    x.updatedAt = now();
    const contactChanged = "email" in after || "phone" in after;
    pushAudit(d, {
      action: "Customer information updated",
      module: "Customers",
      entityType: "Customer",
      entityId: id,
      entityLabel: name(x),
      outcome: "Success",
      details:
        Object.keys(after).join(", ") +
        (contactChanged
          ? ". Contact change made by support after identity verification; verified status retained, no re-KYC required."
          : ""),
      before,
      after,
    });
    activity(d, id, "Profile", `Profile updated by employee (${Object.keys(after).join(", ")})`);
  });
}

/* ---------------- Restriction & closure ---------------- */

const RESTRICTION_MARKER = "Outbound blocked: customer restricted";

/** Places a restriction on a customer (product rule, user, 2026-11-17).
 * An operational freeze can be placed by Support or Banking Operations;
 * a compliance hold only by Compliance. Restriction is outbound only:
 * the customer can log in and receive money, but cannot send, spend or
 * withdraw. Cards are deliberately not touched: they stop working
 * because spending is outbound, whatever their own status says. */
function restrictCustomer(customerId: string, kind: RestrictionKind, reason: string, note: string) {
  const c = getCustomer(customerId);
  authorize(
    kind === "Compliance Hold" ? "customers.hold" : "customers.restrict",
    kind === "Compliance Hold" ? "Place compliance hold" : "Place operational freeze",
    "Customers",
    "Customer",
    customerId,
    name(c),
  );
  if (note.trim().length < 5) throw new RuleError("A note is required (at least 5 characters).");
  // Reasons come from ONE shared list for both kinds (user decision,
  // 2026-11-30, settled with the backend; FREEZE_REASONS and
  // HOLD_REASONS both alias RESTRICTION_REASONS). What differs by
  // kind is ownership, enforced above. The service enforces the list
  // rather than trusting the dialog.
  const allowedReasons: readonly string[] =
    kind === "Compliance Hold" ? HOLD_REASONS : FREEZE_REASONS;
  if (!allowedReasons.includes(reason))
    throw new RuleError(
      `"${reason}" is not a ${kind === "Compliance Hold" ? "compliance hold" : "operational freeze"} reason. Use one of: ${allowedReasons.join(", ")}.`,
    );
  const escalating =
    c.customerStatus === "Restricted" &&
    c.restriction?.kind === "Operational Freeze" &&
    kind === "Compliance Hold";
  // A customer can be restricted at any stage before closure (the
  // stage guard widened, user, 2026-11-29): a fraud concern or a
  // compliance review does not wait for issuance, so records that
  // have not reached it (failed KYC, abandoned onboarding) are
  // freezable too. For those stages the restriction is procedural:
  // there is nothing outbound to block yet, and lifting restores
  // the stage they were in.
  if (c.customerStatus === "Closed") throw new RuleError("This customer is already closed.");
  if (c.customerStatus === "Restricted" && !escalating)
    throw new RuleError(
      "This customer is already restricted. Only an operational freeze can be escalated to a compliance hold.",
    );
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    const previousStatus = escalating ? x.restriction?.previousStatus : x.customerStatus;
    x.customerStatus = "Restricted";
    x.restriction = {
      kind,
      reason,
      note: note.trim(),
      setBy: d.currentEmployeeId,
      setAt: now(),
      previousStatus,
    };
    x.updatedAt = now();
    for (const a of d.accounts) {
      if (a.customerId === customerId && a.accountStatus === "Active") {
        a.accountStatus = "Restricted";
        if (!a.restrictions.includes(RESTRICTION_MARKER)) a.restrictions.push(RESTRICTION_MARKER);
      }
    }
    pushAudit(d, {
      action: escalating ? "Restriction escalated to compliance hold" : `${kind} placed`,
      module: "Customers",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details: `${kind} · ${reason}. Outbound activity blocked; inbound and login unaffected. ${note.trim()}`,
      before: { customerStatus: escalating ? "Restricted" : c.customerStatus },
      after: { customerStatus: "Restricted", restrictionKind: kind, reason },
    });
    activity(d, customerId, "Profile", `${kind} placed (${reason}): outbound activity blocked`);
  });
}

/** Lifts a restriction. Button-wise this is Compliance only (product
 * rule, user, 2026-11-17): Support and Operations can place a freeze but
 * cannot lift one from the admin. */
function liftRestriction(customerId: string, note: string) {
  const c = getCustomer(customerId);
  authorize(
    "customers.hold",
    "Lift customer restriction",
    "Customers",
    "Customer",
    customerId,
    name(c),
  );
  // Keyed off the restriction record, not the status string: the
  // record is the source of truth for whether a restriction stands
  // (and closure clears it, so a closed customer reads as not
  // restricted here).
  if (!c.restriction) throw new RuleError("This customer is not restricted.");
  if (note.trim().length < 5) throw new RuleError("A note is required (at least 5 characters).");
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    const was = x.restriction;
    // Restore the status the customer had when the restriction was
    // placed: a customer frozen during setup returns to Setup In
    // Progress, not Active. Records from before previousStatus existed
    // were all placed on Active customers.
    const restored = was?.previousStatus ?? "Active";
    x.customerStatus = restored;
    x.restriction = null;
    x.updatedAt = now();
    for (const a of d.accounts) {
      if (a.customerId === customerId) {
        a.restrictions = a.restrictions.filter((r) => r !== RESTRICTION_MARKER);
        if (a.accountStatus === "Restricted") a.accountStatus = "Active";
      }
    }
    pushAudit(d, {
      action: "Customer restriction lifted",
      module: "Customers",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details: was
        ? `Lifted the ${was.kind.toLowerCase()} (${was.reason}, placed ${fmtDay(was.setAt)}). Customer returns to ${restored}. ${note.trim()}`
        : `Lifted a restriction placed before restriction records existed. ${note.trim()}`,
      before: { customerStatus: c.customerStatus },
      after: { customerStatus: restored },
    });
    activity(
      d,
      customerId,
      "Profile",
      restored === "Active"
        ? "Restriction lifted by Compliance: full access restored"
        : "Restriction lifted by Compliance: customer returns to finishing setup",
    );
  });
}

/** Sends the customer's payable balances out by Interac e-Transfer and
 * zeroes the accounts: one transfer, one debit transaction per account.
 * Used by step 2 of closure-request processing (which pays out on its
 * own, before the closure completes in step 3) and, defensively, by
 * the closure completion itself if a payable balance somehow remains
 * unsent at that point. Returns null when nothing is payable. */
function sendInteracPayout(
  d: DB,
  customerId: string,
  payoutEmail: string,
): { total: number; reference: string; interest: number; cashback: number } | null {
  const payable = d.accounts.filter(
    (a) =>
      a.customerId === customerId &&
      (a.accountStatus === "Active" || a.accountStatus === "Restricted") &&
      (a.availableBalance ?? 0) > 0,
  );
  const balanceTotal = payable.reduce((sum, a) => sum + (a.availableBalance ?? 0), 0);
  // The payout also settles what the customer has earned and not yet
  // been paid (user, 2026-12-05): interest accrued up to the closure
  // and cashback accrued in the current and closed weeks. Earned
  // interest and cashback are the customer's money and are never
  // forfeited; they ride the same Interac transfer as the balances.
  const interest = accruedInterest(d.transactions, customerId);
  const unpaidEntries = d.cashbackEntries.filter(
    (e) => e.customerId === customerId && (e.status === "Accruing" || e.status === "Accrued"),
  );
  const cashback = Math.round(unpaidEntries.reduce((s, e) => s + e.amount, 0) * 100) / 100;
  const total = Math.round((balanceTotal + interest + cashback) * 100) / 100;
  if (total <= 0) return null;
  // Simulated processor references (demo only: a real Interac reference
  // comes from the processor, server-side). Re-rolled until unique so
  // two payouts can never share a reference.
  const usedRefs = new Set(d.transfers.map((t) => t.providerReference));
  let reference = "";
  do {
    reference = `INT-${Math.floor(10000000 + Math.random() * 89999999)}`;
  } while (usedRefs.has(reference));
  const usedTx = new Set(d.transactions.map((t) => t.transactionReference));
  let ref = "";
  do {
    ref = `TR-${Math.floor(510000 + Math.random() * 389999)}`;
  } while (usedTx.has(ref));
  const transferId = uid("trf");
  const saveAcc =
    payable.find((a) => a.accountType === "Sense Save") ??
    d.accounts.find((a) => a.customerId === customerId && a.accountType === "Sense Save");
  const spendAcc =
    payable.find((a) => a.accountType === "Smart Spend") ??
    d.accounts.find((a) => a.customerId === customerId && a.accountType === "Smart Spend");
  d.transfers.unshift({
    id: transferId,
    transferType: "Interac",
    senderCustomerId: customerId,
    recipientCustomerId: null,
    direction: "Outgoing",
    counterpartyLabel: `Closure payout to ${payoutEmail}`,
    sourceAccountId: payable[0]?.id ?? saveAcc?.id ?? spendAcc?.id ?? "",
    amount: total,
    currency: "CAD",
    status: "Completed",
    createdAt: now(),
    providerReference: reference,
    transactionReference: ref,
    returnRequest: null,
  });
  for (const a of payable) {
    const acc = d.accounts.find((y) => y.id === a.id)!;
    const amount = acc.availableBalance ?? 0;
    d.transactions.unshift({
      id: uid("txn"),
      customerId,
      accountId: acc.id,
      transactionReference: ref,
      transactionType: "Interac Sent",
      description: "Account closure payout",
      direction: "debit",
      amount,
      currency: "CAD",
      status: "Completed",
      timestamp: now(),
      completedAt: now(),
      providerReference: reference,
      paymentRail: "Interac",
      transferId,
      notes: [],
    });
    acc.availableBalance = 0;
    acc.ledgerBalance = 0;
  }
  // The earned components ride the same transfer as their own line
  // items: they were never part of the account balances, so they are
  // recorded against the account they accrued on without changing any
  // balance. The cashback entries themselves flip to Paid against this
  // payout's reference, which is what stops them being paid twice.
  const component = (accountId: string, description: string, amount: number) =>
    d.transactions.unshift({
      id: uid("txn"),
      customerId,
      accountId,
      transactionReference: ref,
      transactionType: "Interac Sent",
      description,
      direction: "debit",
      amount,
      currency: "CAD",
      status: "Completed",
      timestamp: now(),
      completedAt: now(),
      providerReference: reference,
      paymentRail: "Interac",
      transferId,
      notes: [],
    });
  if (interest > 0 && saveAcc)
    component(saveAcc.id, "Account closure payout: interest accrued", interest);
  if (cashback > 0 && spendAcc)
    component(spendAcc.id, "Account closure payout: cashback accrued", cashback);
  for (const e of unpaidEntries) {
    const entry = d.cashbackEntries.find((y) => y.id === e.id)!;
    entry.status = "Paid";
    entry.paidAt = now();
    entry.payoutReference = reference;
  }
  return { total, reference, interest, cashback };
}

/** Starts an employee-initiated closure (product rule, user,
 * 2026-11-29, superseding the direct admin close): closure is a
 * process, never an instant action. The Request closure action is
 * always available on the profile, whether or not the account is
 * restricted (user, 2026-11-29: the button is always there and
 * active; a freeze or hold is not a precondition), and this action
 * only documents the closure and forwards it to Closure Requests
 * as a Pending request with the employee recorded as the initiator.
 * Nothing is paid out and nothing closes here: processing (assign,
 * payout with its security answer, complete) happens on the
 * request, in steps. */
function createClosureRequest(customerId: string, input: { reason: string; note: string }) {
  const c = getCustomer(customerId);
  authorize(
    "customers.lifecycle",
    "Request account closure",
    "Customers",
    "Customer",
    customerId,
    name(c),
  );
  if (c.customerStatus === "Closed") throw new RuleError("This customer is already closed.");
  if (c.closureRequest?.status === "Pending" || c.closureRequest?.status === "In Progress")
    throw new RuleError(
      "This customer already has an open closure request. Process that one instead.",
    );
  if (!(CLOSURE_REASONS as readonly string[]).includes(input.reason))
    throw new RuleError(
      `"${input.reason}" is not a closure reason. Use one of: ${CLOSURE_REASONS.join(", ")}.`,
    );
  if (input.note.trim().length < 5)
    throw new RuleError("A note is required (at least 5 characters).");
  capText("Note", input.note, MAX_NOTE);
  const db = getState();
  const snapshot = closureBalanceSnapshot(db.accounts, db.goals, customerId);
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    x.closureRequest = {
      requestedAt: now(),
      initiatedBy: "Employee",
      initiatedByEmployeeId: d.currentEmployeeId,
      note: input.note.trim(),
      reason: input.reason,
      feedback: "",
      payoutEmail: x.email,
      balances: snapshot,
      interestAccrued: accruedInterest(db.transactions, customerId),
      cashbackAccrued: accruedCashback(db.cashbackEntries, customerId),
      payoutInterest: null,
      payoutCashback: null,
      status: "Pending",
      assignedTo: null,
      assignedAt: null,
      assignedBy: null,
      processingMethod: null,
      payoutReference: null,
      payoutSentAt: null,
      payoutSentBy: null,
      payoutAmount: null,
      payoutSecurityAnswer: null,
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: null,
    };
    x.updatedAt = now();
    pushAudit(d, {
      action: "Closure requested by employee",
      module: "Customers",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details: `${input.reason}. Closure requested from the admin and forwarded to Closure Requests for processing; the account itself is not closed yet. ${input.note.trim()}`,
      before: { closureRequestStatus: null },
      after: { closureRequestStatus: "Pending", initiatedBy: "Employee" },
    });
    activity(
      d,
      customerId,
      "Profile",
      `Closure requested by an employee (${input.reason}) and sent to Closure Requests`,
    );
  });
}

/** Completes a closure. Internal: the only caller is
 * processClosureRequest, and the guard below keeps it that way
 * (user, 2026-11-29): a closure can only complete as the final step
 * of an open closure request, so there is no path that closes a
 * customer instantly from their profile. Any remaining balance is
 * sent to the customer by Interac e-Transfer, to an Interac email
 * they chose or the one on their account, so balances reach zero as
 * part of the closure. Savings goals close and their funds are part
 * of the Sense Save balance paid out. The Plus subscription is
 * cancelled with no refund, and every card becomes inactive. */
function closeCustomer(
  customerId: string,
  input: { reason: string; note: string; payoutEmail: string },
  source: "Customer app request" | "Employee request",
  opts?: {
    payoutAlreadySent?: { amount: number; reference: string | null };
    processingMethod?: "Automated" | "None";
  },
) {
  const c = getCustomer(customerId);
  authorize("customers.lifecycle", "Close customer", "Customers", "Customer", customerId, name(c));
  if (c.customerStatus === "Closed") throw new RuleError("This customer is already closed.");
  // Closure is a process (user, 2026-11-29): it completes only as the
  // final step of an open closure request. There is no direct close.
  if (c.closureRequest?.status !== "Pending" && c.closureRequest?.status !== "In Progress")
    throw new RuleError(
      "This closure is not being processed from an open closure request. Closures complete through Closure Requests only.",
    );
  if (input.note.trim().length < 5)
    throw new RuleError("A note is required (at least 5 characters).");
  if (!(CLOSURE_REASONS as readonly string[]).includes(input.reason))
    throw new RuleError(
      `"${input.reason}" is not a closure reason. Use one of: ${CLOSURE_REASONS.join(", ")}.`,
    );
  // The status a later reactivation restores: where the customer stood
  // when closed, looking through a restriction to the status it would
  // itself have restored (mirrors how lifting a restriction works).
  const returnStatus =
    c.customerStatus === "Restricted"
      ? (c.restriction?.previousStatus ?? "Active")
      : c.customerStatus;
  const db = getState();
  const payable = db.accounts.filter(
    (a) =>
      a.customerId === customerId &&
      (a.accountStatus === "Active" || a.accountStatus === "Restricted") &&
      (a.availableBalance ?? 0) > 0,
  );
  const total = payable.reduce((sum, a) => sum + (a.availableBalance ?? 0), 0);
  // What the customer is owed is the balances plus accrued interest
  // and cashback (user, 2026-12-05); the email gate follows the full
  // amount, not just the balances.
  const owedTotal = closurePayableTotal(db, customerId);
  const payoutEmail = input.payoutEmail.trim() || c.email;
  if (owedTotal > 0 && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(payoutEmail))
    throw new RuleError(
      "A valid Interac email is required to pay out what the customer is owed before closing.",
    );
  // A payout already sent in step 2 of an open closure request is
  // adopted into the closure record (amount, email, reference): there
  // is no direct close, closure only completes through a request, and
  // the records must tell one story about the same payment, so the
  // step-2 reference must never be overwritten with nothing (audit
  // fix, user, 2026-11-28).
  const step2 =
    !opts?.payoutAlreadySent &&
    c.closureRequest &&
    (c.closureRequest.status === "Pending" || c.closureRequest.status === "In Progress") &&
    c.closureRequest.payoutSentAt
      ? c.closureRequest
      : null;
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    // The payout either happens here, as part of the closure, or was
    // already sent in step 2 of closure-request processing; in that
    // case the balances are already zero and the closure just adopts
    // the payout that was sent, never creating a second one.
    let payoutReference: string | null = null;
    let paidTotal = total;
    let effectivePayoutEmail = payoutEmail;
    if (opts?.payoutAlreadySent) {
      payoutReference = opts.payoutAlreadySent.reference;
      paidTotal = opts.payoutAlreadySent.amount;
    } else if (step2) {
      payoutReference = step2.payoutReference;
      paidTotal = step2.payoutAmount ?? 0;
      effectivePayoutEmail = step2.payoutEmail ?? payoutEmail;
    } else if (total > 0) {
      const sent = sendInteracPayout(d, customerId, payoutEmail);
      payoutReference = sent?.reference ?? null;
      if (sent) paidTotal = sent.total;
    }
    // Record every account's status as it stands, so a reactivation
    // can restore each account to its last known status.
    const accountStatuses: Record<string, AccountStatus> = {};
    for (const a of d.accounts) {
      if (a.customerId === customerId && a.accountStatus !== "Closed")
        accountStatuses[a.id] = a.accountStatus;
    }
    for (const a of d.accounts) {
      if (a.customerId === customerId && a.accountStatus !== "Closed") {
        a.accountStatus = "Closed";
        a.restrictions = a.restrictions.filter((r) => r !== RESTRICTION_MARKER);
        if (!a.restrictions.includes("Account closed")) a.restrictions.push("Account closed");
      }
    }
    let goalsClosed = 0;
    for (const g of d.goals) {
      if (g.customerId === customerId && (g.status === "Active" || g.status === "Paused")) {
        g.status = "Closed";
        goalsClosed += 1;
      }
    }
    // Cashback is settled by the closure payout, never forfeited
    // (user, 2026-12-05, reversing the 2026-11-29 forfeiture policy):
    // the payout already flipped the customer's unpaid entries to
    // Paid. Anything still open here (cashback earned between the
    // payout and this completion) is marked Paid against the closure
    // payout as a backstop, so no earned cashback is ever left
    // dangling on a closed customer; in production the payout is
    // computed at completion and includes everything accrued to that
    // moment.
    for (const e of d.cashbackEntries) {
      if (e.customerId === customerId && (e.status === "Accruing" || e.status === "Accrued")) {
        e.status = "Paid";
        e.paidAt = now();
        e.payoutReference = payoutReference;
      }
    }
    const sub = d.subscriptions.find((s) => s.customerId === customerId);
    if (sub && sub.subscriptionStatus !== "Canceled") {
      sub.subscriptionStatus = "Canceled";
      sub.nextBillingDate = null;
      sub.billingOutstandingSince = null;
      sub.billingRetryCount = 0;
      sub.cardSelectionRequired = false;
      sub.history.push({
        at: now(),
        from: sub.plan,
        to: sub.plan,
        by: d.currentEmployeeId,
        note: "Subscription cancelled on account closure. No refund for the unused period.",
      });
    }
    let cardsInactivated = 0;
    for (const card of d.cards) {
      if (
        card.customerId === customerId &&
        card.cardStatus !== "Canceled" &&
        card.cardStatus !== "Replaced"
      ) {
        card.cardStatus = "Canceled";
        card.notes.unshift({
          id: uid("note"),
          at: now(),
          by: d.currentEmployeeId,
          text: "Account closed: this card is inactive and can no longer be used.",
        });
        cardsInactivated += 1;
      }
    }
    for (const o of d.cardOrders) {
      if (
        o.customerId === customerId &&
        o.orderStatus !== "Activated" &&
        o.orderStatus !== "Canceled" &&
        o.orderStatus !== "Failed"
      ) {
        o.orderStatus = "Canceled";
        o.notes = (o.notes ? `${o.notes} ` : "") + "Canceled: account closed.";
      }
    }
    x.customerStatus = "Closed";
    x.restriction = null;
    x.closure = {
      reason: input.reason,
      note: input.note.trim(),
      closedBy: d.currentEmployeeId,
      closedAt: now(),
      payoutEmail: paidTotal > 0 ? effectivePayoutEmail : null,
      payoutAmount: Math.round(paidTotal * 100) / 100,
      source,
      previousStatus: returnStatus,
      accountStatuses,
    };
    // Completing the closure fulfils the open request it belongs to,
    // so the request can never be processed a second time afterwards.
    if (x.closureRequest?.status === "Pending" || x.closureRequest?.status === "In Progress") {
      x.closureRequest = {
        ...x.closureRequest,
        status: "Processed",
        resolvedAt: now(),
        resolvedBy: d.currentEmployeeId,
        processingMethod: opts?.processingMethod ?? (paidTotal > 0 ? "Automated" : "None"),
        payoutReference,
        // Keyed off what was actually paid (paidTotal), not the live
        // balances at completion: after a step-2 payout the balances
        // are zero, so keying off them misreported every adopted
        // payout as "no balance to pay out" (audit fix, 2026-12-05).
        resolutionNote:
          opts?.payoutAlreadySent || step2
            ? "The payout was already sent in step 2 of this request and is adopted into the closure record."
            : paidTotal > 0
              ? "Processed from the admin panel: balance paid out by Interac and account closed."
              : "Processed from the admin panel: no balance to pay out, account closed.",
      };
    }
    x.updatedAt = now();
    pushAudit(d, {
      action: "Customer closed",
      module: "Customers",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details:
        `${input.reason}. ` +
        (paidTotal > 0
          ? `Remaining balance of $${paidTotal.toFixed(2)} paid out by Interac to ${effectivePayoutEmail} (savings goal funds included via Sense Save). `
          : "Balances were already zero. ") +
        `${goalsClosed} goal(s) closed, ${cardsInactivated} card(s) inactivated, subscription cancelled without refund. ${input.note.trim()}`,
      before: { customerStatus: c.customerStatus },
      after: { customerStatus: "Closed", reason: input.reason },
    });
    activity(
      d,
      customerId,
      "Profile",
      paidTotal > 0
        ? `Account closed (${input.reason}); $${paidTotal.toFixed(2)} paid out by Interac to ${payoutEmail}`
        : `Account closed (${input.reason})`,
    );
  });
}

/** Step 1 of processing a closure request (product rule, user,
 * 2026-11-24): the request is picked up by an employee, either the one
 * clicking or someone they assign it to, and moves to In Progress.
 * Nothing is paid out at this step. */
function assignClosureRequest(customerId: string, employeeId: string, note: string) {
  const c = getCustomer(customerId);
  authorize(
    "customers.lifecycle",
    "Assign closure request",
    "Customers",
    "Customer",
    customerId,
    name(c),
  );
  const req = c.closureRequest;
  if (!req) throw new RuleError("This customer has no closure request.");
  if (req.status === "Processed" || req.status === "Cancelled")
    throw new RuleError(`This closure request is already ${req.status.toLowerCase()}.`);
  const assignee = getState().employees.find((e) => e.id === employeeId);
  if (!assignee || assignee.status !== "Active")
    throw new RuleError("The assignee must be an active employee.");
  // The assignee has to be able to finish the job: processing a closure
  // needs customers.lifecycle, so a request is never parked on someone
  // whose role can only look at it (same check updateCase makes).
  if (!can(assignee.role, "customers.lifecycle"))
    throw new RuleError(
      `${assignee.name}'s role (${assignee.role}) cannot process closure requests. Assign it to someone whose role can close customers.`,
    );
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    const was = x.closureRequest!;
    x.closureRequest = {
      ...was,
      status: "In Progress",
      assignedTo: employeeId,
      assignedAt: now(),
      assignedBy: d.currentEmployeeId,
    };
    x.updatedAt = now();
    pushAudit(d, {
      action: was.assignedTo ? "Closure request reassigned" : "Closure request assigned",
      module: "Customers",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details: `Closure request assigned to ${assignee.name} for processing.${note.trim() ? ` ${note.trim()}` : ""}`,
      before: { closureRequestStatus: was.status, assignedTo: was.assignedTo },
      after: { closureRequestStatus: "In Progress", assignedTo: employeeId },
    });
    activity(
      d,
      customerId,
      "Profile",
      `Closure request assigned to ${assignee.name} for processing`,
    );
  });
}

/** Step 2 of processing a closure request (product rule, user,
 * 2026-11-28): the payout is sent on its own, by Interac, always
 * automatically; there is no manual payout and no method to choose.
 * The employee confirms the payout email (correcting it if the
 * customer gave a wrong one; the correction is recorded) and always
 * sets a security answer (user, 2026-12-05: checking who has
 * autodeposit is not worth the time, so the answer is set for
 * everyone; a customer without autodeposit needs it to deposit the
 * payout, and for a customer with autodeposit it is simply unused).
 * Sending zeroes the balances but does NOT close the account: step 3
 * completes the closure, and it stays locked until the payout has
 * been sent. One-time: an already-sent payout is rejected, so the
 * customer can never be paid twice. */
function sendClosurePayout(
  customerId: string,
  input: { payoutEmail: string; securityAnswer?: string },
) {
  const c = getCustomer(customerId);
  authorize(
    "customers.lifecycle",
    "Send closure payout",
    "Customers",
    "Customer",
    customerId,
    name(c),
  );
  const req = c.closureRequest;
  if (!req) throw new RuleError("This customer has no closure request.");
  if (req.status === "Pending")
    throw new RuleError("Assign the request in step 1 before sending the payout.");
  if (req.status !== "In Progress")
    throw new RuleError(`This closure request is already ${req.status.toLowerCase()}.`);
  if (req.payoutSentAt)
    throw new RuleError(
      `The payout for this request was already sent${req.payoutReference ? ` (Interac reference ${req.payoutReference})` : ""}. It cannot be sent twice.`,
    );
  if (c.customerStatus === "Closed") throw new RuleError("This customer is already closed.");
  const payoutEmail = input.payoutEmail.trim() || req.payoutEmail;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(payoutEmail))
    throw new RuleError("A valid Interac email is required to send the payout.");
  const securityAnswer = input.securityAnswer?.trim() ?? "";
  if (!securityAnswer)
    throw new RuleError(
      "A security answer is required. Set one and make sure the customer knows it: a customer without autodeposit needs it to deposit the payout, and for a customer with autodeposit it is simply unused.",
    );
  if (securityAnswer.length < 3)
    throw new RuleError("The security answer needs at least 3 characters.");
  if (closurePayableTotal(getState(), customerId) <= 0.009)
    throw new RuleError(
      "There is no balance to pay out: no account balance, no accrued interest and no accrued cashback. A closure with nothing owed skips this step: complete it in step 3.",
    );
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    const sent = sendInteracPayout(d, customerId, payoutEmail);
    if (!sent) return;
    const corrected = payoutEmail !== req.payoutEmail;
    x.closureRequest = {
      ...x.closureRequest!,
      payoutEmail,
      payoutSentAt: now(),
      payoutSentBy: d.currentEmployeeId,
      payoutAmount: sent.total,
      payoutInterest: sent.interest,
      payoutCashback: sent.cashback,
      payoutReference: sent.reference,
      payoutSecurityAnswer: securityAnswer,
    };
    x.updatedAt = now();
    pushAudit(d, {
      action: "Closure payout sent",
      module: "Customers",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details:
        `Closure payout of $${sent.total.toFixed(2)} sent by Interac to ${payoutEmail} (reference ${sent.reference})` +
        (sent.interest > 0 || sent.cashback > 0
          ? `, including $${sent.interest.toFixed(2)} of interest accrued and $${sent.cashback.toFixed(2)} of cashback accrued`
          : "") +
        ", with a security answer set for the customer to deposit the payout" +
        (corrected ? `. Payout email corrected from ${req.payoutEmail} to ${payoutEmail}` : "") +
        ". The account is not closed yet: step 3 completes the closure.",
    });
    activity(
      d,
      customerId,
      "Profile",
      `Closure payout of $${sent.total.toFixed(2)} sent by Interac to ${payoutEmail}`,
    );
  });
}

/** Final step of processing a closure request, whoever initiated it
 * (product rule, user, 2026-11-23, stepped 2026-11-24, payout split
 * into its own step 2026-11-28). The closure completes only once the
 * payout has been sent in step 2, or straight away when the balance
 * is zero and there is nothing to pay out. The closure adopts the
 * step-2 payout and never creates a second one. One-time: the
 * request must still be open, and a closed customer cannot be closed
 * again. */
function processClosureRequest(customerId: string) {
  const c = getCustomer(customerId);
  authorize(
    "customers.lifecycle",
    "Process closure request",
    "Customers",
    "Customer",
    customerId,
    name(c),
  );
  const req = c.closureRequest;
  if (!req) throw new RuleError("This customer has no closure request.");
  if (req.status === "Processed")
    throw new RuleError(
      `This closure request was already processed${req.resolvedAt ? ` on ${fmtDay(req.resolvedAt)}` : ""}. A closure payout can only be made once.`,
    );
  if (req.status === "Cancelled")
    throw new RuleError("This closure request was cancelled and can no longer be processed.");
  if (req.status === "Pending")
    throw new RuleError("Assign the request in step 1 before completing the closure.");
  if (c.customerStatus === "Closed") throw new RuleError("This customer is already closed.");
  // The payout goes first (user, 2026-11-28): while anything is still
  // owed (balance, accrued interest or accrued cashback) and no payout
  // has been sent, step 3 stays locked. A closure with nothing owed
  // needs no payout at all and completes straight away.
  const livePayable = closurePayableTotal(getState(), customerId);
  if (!req.payoutSentAt && livePayable > 0.009)
    throw new RuleError(
      "Send the payout in step 2 before completing the closure. The closure stays locked until what the customer is owed has been paid out by Interac.",
    );
  const employeeInitiated = req.initiatedBy === "Employee";
  const initiatorName = req.initiatedByEmployeeId
    ? (getState().employees.find((e) => e.id === req.initiatedByEmployeeId)?.name ?? "an employee")
    : null;
  const note =
    (employeeInitiated
      ? `Processed the closure requested by ${initiatorName} in the admin on ${fmtDay(req.requestedAt)}. `
      : `Processed the closure requested in the app on ${fmtDay(req.requestedAt)}. `) +
    `Reason given: ${req.reason}.` +
    (req.feedback ? ` Feedback: "${req.feedback}"` : "") +
    (employeeInitiated && req.note ? ` Closure note: "${req.note}"` : "") +
    (req.payoutSentAt
      ? ` Payout of $${(req.payoutAmount ?? 0).toFixed(2)} sent by Interac to ${req.payoutEmail} in step 2 (reference ${req.payoutReference ?? "recorded"})` +
        (req.payoutInterest || req.payoutCashback
          ? `, including $${(req.payoutInterest ?? 0).toFixed(2)} of interest accrued and $${(req.payoutCashback ?? 0).toFixed(2)} of cashback accrued.`
          : ".")
      : " No payout was needed: nothing was owed when the closure was processed.");
  closeCustomer(
    customerId,
    {
      // An employee-initiated request closes under its own documented
      // reason; a customer exit reason maps to the closure record's
      // "Customer request", as before.
      reason: employeeInitiated ? req.reason : "Customer request",
      note,
      payoutEmail: req.payoutEmail,
    },
    employeeInitiated ? "Employee request" : "Customer app request",
    {
      processingMethod: req.payoutSentAt ? "Automated" : "None",
      payoutAlreadySent: req.payoutSentAt
        ? { amount: req.payoutAmount ?? 0, reference: req.payoutReference }
        : undefined,
    },
  );
}

/** Cancels an open closure request without closing the account, for
 * example when the customer changes their mind after talking to
 * support. The request stays on the record as Cancelled. */
function cancelClosureRequest(customerId: string, note: string) {
  const c = getCustomer(customerId);
  authorize(
    "customers.lifecycle",
    "Cancel closure request",
    "Customers",
    "Customer",
    customerId,
    name(c),
  );
  const req = c.closureRequest;
  if (!req) throw new RuleError("This customer has no closure request.");
  if (req.status !== "Pending" && req.status !== "In Progress")
    throw new RuleError("Only an open closure request can be cancelled.");
  if (note.trim().length < 5)
    throw new RuleError("Say why the request is being cancelled (at least 5 characters).");
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    // Cancelling stays allowed after the step-2 payout has been sent
    // (the customer took their money out and decided to stay; the
    // account simply continues at zero), but the record must say the
    // payout happened: Interac cannot be recalled, and a reader of
    // this request or the audit log should never have to guess
    // whether money left (audit fix, user, 2026-11-28).
    const payoutNote = req.payoutSentAt
      ? ` A payout of $${(req.payoutAmount ?? 0).toFixed(2)} was already sent by Interac on ${fmtDay(req.payoutSentAt)} (reference ${req.payoutReference ?? "not recorded"}) before this cancellation; it cannot be recalled, and the account continues at a zero balance.`
      : "";
    x.closureRequest = {
      ...req,
      status: "Cancelled",
      resolvedAt: now(),
      resolvedBy: d.currentEmployeeId,
      resolutionNote: note.trim() + payoutNote,
    };
    x.updatedAt = now();
    pushAudit(d, {
      action: "Closure request cancelled",
      module: "Customers",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details: `${req.initiatedBy === "Employee" ? "An employee requested this account closure in the admin" : "The customer asked to close their account in the app"} on ${fmtDay(req.requestedAt)} (reason: ${req.reason}); the request was cancelled without closing.${payoutNote} ${note.trim()}`,
      before: { closureRequestStatus: req.status },
      after: { closureRequestStatus: "Cancelled" },
    });
    activity(d, customerId, "Profile", `Closure request cancelled: ${note.trim()}${payoutNote}`);
  });
}

/** Reactivates a closed customer after a successful appeal (product
 * rule, user, 2026-11-17; reset agreed 2026-11-28): Compliance only,
 * and only inside the reactivation window. The customer and every
 * account return to the status held at closure (accounts recorded on
 * the closure), at zero balance. Old cards stay inactive, but the
 * start is a working one: the subscription resets to Active on the
 * free Everyday plan and card selection reopens, so the customer can
 * pick a card again (virtual on Everyday; physical only on a later
 * Plus upgrade, the usual issuance rule). After the window, closure
 * is permanent and a returning customer registers fresh. */
function reactivateCustomer(customerId: string, note: string) {
  const c = getCustomer(customerId);
  authorize(
    "customers.hold",
    "Reactivate closed customer",
    "Customers",
    "Customer",
    customerId,
    name(c),
  );
  if (c.customerStatus !== "Closed" || !c.closure)
    throw new RuleError("Only a closed customer can be reactivated.");
  if (!reactivationAvailable(c.closure, closureNow()))
    throw new RuleError(
      `The ${REACTIVATION_WINDOW_DAYS}-day reactivation window has passed, so this closure is permanent. A returning customer registers a new account with full KYC.`,
    );
  if (note.trim().length < 5)
    throw new RuleError("Record the appeal outcome (at least 5 characters).");
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    const closedAt = x.closure!.closedAt;
    const accountStatusesAtClose = x.closure!.accountStatuses;
    // Reactivation restores the status the customer held when they
    // were closed (recorded on the closure), so a customer closed
    // during setup goes back to finishing setup instead of skipping
    // it. Closures recorded before previousStatus existed were all
    // Active customers.
    const restored =
      x.closure!.previousStatus &&
      x.closure!.previousStatus !== "Closed" &&
      x.closure!.previousStatus !== "Restricted"
        ? x.closure!.previousStatus
        : "Active";
    x.customerStatus = restored;
    x.closure = null;
    x.restriction = null;
    x.updatedAt = now();
    for (const a of d.accounts) {
      if (a.customerId === customerId && a.accountStatus === "Closed") {
        // Restore each account to its last known status, recorded on
        // the closure. A restriction is not restored (the customer
        // record restores through it), so an account that was
        // Restricted at closure comes back Active; shells that never
        // finished issuance go back to their pre-closure state
        // instead of being blanket-activated.
        const was = accountStatusesAtClose?.[a.id];
        a.accountStatus = was && was !== "Restricted" ? was : "Active";
        a.restrictions = a.restrictions.filter((r) => r !== "Account closed");
      }
    }
    // A working fresh start: the cancelled subscription resets to
    // Active on Everyday (free, nothing to charge, no billing state
    // carried over) and card selection reopens. Old cards stay
    // cancelled; a physical card needs a Plus upgrade, as for anyone.
    const sub = d.subscriptions.find((s) => s.customerId === customerId);
    if (sub && sub.subscriptionStatus === "Canceled") {
      const fromPlan = sub.plan;
      sub.plan = "Everyday";
      sub.monthlyPrice = PLAN_PRICES.Everyday;
      sub.subscriptionStatus = "Active";
      sub.startDate = now();
      sub.nextBillingDate = null;
      sub.latestBillingStatus = "Not Applicable";
      sub.billingOutstandingSince = null;
      sub.billingRetryCount = 0;
      sub.lastBillingAttemptAt = null;
      sub.cardSelectionRequired = true;
      sub.history.push({
        at: now(),
        from: fromPlan,
        to: "Everyday",
        by: d.currentEmployeeId,
        note: "Subscription reset on reactivation: the customer starts clean on Everyday and can choose a card again.",
      });
    }
    pushAudit(d, {
      action: "Customer reactivated after appeal",
      module: "Customers",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details: `Closed ${fmtDay(closedAt)}, reactivated inside the ${REACTIVATION_WINDOW_DAYS}-day appeal window after passing policy checks. Customer returns to ${restored}; accounts reopen at zero balance in their pre-closure statuses; old cards stay inactive, the subscription resets to Everyday and card selection reopens. ${note.trim()}`,
      before: { customerStatus: "Closed" },
      after: { customerStatus: restored },
    });
    activity(
      d,
      customerId,
      "Profile",
      restored === "Active"
        ? "Account reactivated after a successful appeal"
        : "Account reactivated after a successful appeal: customer returns to finishing setup",
    );
  });
}

/* ---------------- KYC & lifecycle ---------------- */

/** Lifecycle actions must never move a Closed customer: closure ends
 * the onboarding case with the account, and the only ways back are
 * Compliance reactivation inside the window or a fresh registration.
 * Without this guard the KYC and issuance actions would silently
 * resurrect a closed customer, bypassing the reactivation rules
 * (audit fix, user, 2026-11-28). */
function assertNotClosed(c: Customer) {
  if (c.customerStatus === "Closed")
    throw new RuleError(
      "This customer is closed, so their onboarding case is closed too. A return goes through Compliance reactivation or a fresh registration.",
    );
}

/** Lifecycle actions that move customerStatus (the KYC and issuance
 * actions) must not run while a restriction stands: they would
 * overwrite the Restricted status while the restriction record
 * remains, orphaning it (the lift keys off the record and restores
 * the recorded previousStatus, so the record and the status must
 * never be allowed to disagree). Onboarding pauses until Compliance
 * lifts the restriction (audit fix, 2026-12-05). */
function assertNotRestricted(c: Customer) {
  if (c.restriction)
    throw new RuleError(
      "This customer is restricted, so onboarding actions are paused until the restriction is lifted.",
    );
}

function escalateKyc(customerId: string, reason: string) {
  const c = getCustomer(customerId);
  authorize(
    "kyc.decide",
    "Escalate KYC to manual review",
    "Onboarding & KYC",
    "Customer",
    customerId,
    name(c),
  );
  assertNotClosed(c);
  assertNotRestricted(c);
  if (c.kycStatus !== "Pending")
    throw new RuleError("Only pending KYC cases can be escalated to manual review.");
  if (reason.trim().length < 10)
    throw new RuleError("Provide a documented reason (at least 10 characters).");
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    x.kycStatus = "Under Review";
    x.customerStatus = "KYC Under Review";
    x.updatedAt = now();
    const k = d.kycCases.find((y) => y.customerId === customerId);
    if (k) {
      k.status = "Under Review";
      k.lastUpdated = now();
      k.outstandingRequirements = ["Manual compliance review"];
    }
    pushAudit(d, {
      action: "KYC escalated to manual review",
      module: "Onboarding & KYC",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details: reason,
      before: { kycStatus: "Pending" },
      after: { kycStatus: "Under Review" },
    });
    activity(d, customerId, "KYC", "KYC case escalated to manual review");
  });
}

/** Manual review decision, only for cases already in manual review. A failed provider result cannot be overturned here. */
function recordKycDecision(customerId: string, decision: "Approved" | "Failed", reason: string) {
  oneOf("KYC decision", decision, ["Approved", "Failed"]);
  const c = getCustomer(customerId);
  authorize(
    "kyc.decide",
    "Record KYC decision",
    "Onboarding & KYC",
    "Customer",
    customerId,
    name(c),
  );
  assertNotClosed(c);
  assertNotRestricted(c);
  if (c.kycStatus !== "Under Review")
    throw new RuleError(
      c.kycStatus === "Failed"
        ? "A failed KYC check cannot be marked as passed. Request resubmission instead."
        : "Decisions can only be recorded for cases under manual review.",
    );
  if (reason.trim().length < 10)
    throw new RuleError("Provide a documented reason (at least 10 characters).");
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    x.kycStatus = decision;
    x.customerStatus = decision === "Approved" ? "KYC Approved" : "KYC Failed";
    x.onboardingStatus = decision === "Approved" ? "Completed" : "Blocked";
    x.updatedAt = now();
    const k = d.kycCases.find((y) => y.customerId === customerId);
    if (k) {
      k.status = decision;
      k.completedAt = now();
      k.lastUpdated = now();
      k.decisionReason = reason;
      k.outstandingRequirements =
        decision === "Failed" ? ["Customer must resubmit identity documents"] : [];
    }
    pushAudit(d, {
      action: `KYC manual review: ${decision === "Approved" ? "approved" : "declined"}`,
      module: "Onboarding & KYC",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details: reason,
      before: { kycStatus: "Under Review" },
      after: { kycStatus: decision },
    });
    activity(
      d,
      customerId,
      "KYC",
      decision === "Approved"
        ? "KYC approved after manual review"
        : "KYC declined after manual review",
    );
  });
}

function requestKycResubmission(customerId: string) {
  const c = getCustomer(customerId);
  authorize(
    "kyc.decide",
    "Request KYC resubmission",
    "Onboarding & KYC",
    "Customer",
    customerId,
    name(c),
  );
  assertNotClosed(c);
  assertNotRestricted(c);
  if (c.kycStatus !== "Failed")
    throw new RuleError("Resubmission can only be requested for failed KYC checks.");
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    x.kycStatus = "Pending";
    x.customerStatus = "KYC Pending";
    x.onboardingStatus = "Completed";
    x.updatedAt = now();
    const k = d.kycCases.find((y) => y.customerId === customerId);
    if (k) {
      k.status = "Pending";
      k.completedAt = null;
      k.lastUpdated = now();
      k.outstandingRequirements = ["Awaiting customer resubmission and provider result"];
      k.providerMessages = [
        ...k.providerMessages,
        "Resubmission requested (simulated. No provider call made).",
      ];
    }
    pushAudit(d, {
      action: "KYC resubmission requested",
      module: "Onboarding & KYC",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Simulated",
      details: "Customer must upload new documents. No provider request sent in demo.",
      before: { kycStatus: "Failed" },
      after: { kycStatus: "Pending" },
    });
    activity(d, customerId, "KYC", "KYC resubmission requested");
  });
}

function requestAccountIssuance(customerId: string) {
  const c = getCustomer(customerId);
  authorize(
    "accounts.manage",
    "Request account issuance",
    "Banking & Accounts",
    "Customer",
    customerId,
    name(c),
  );
  assertNotClosed(c);
  assertNotRestricted(c);
  if (c.kycStatus !== "Approved")
    throw new RuleError(
      "Accounts cannot be issued because KYC verification has not been approved.",
    );
  if (!(c.accountIssuanceStatus === "Not Started" || c.accountIssuanceStatus === "Failed"))
    throw new RuleError(`Account issuance is already ${c.accountIssuanceStatus.toLowerCase()}.`);
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    const retry = x.accountIssuanceStatus === "Failed";
    x.accountIssuanceStatus = "Pending";
    x.customerStatus = "Account Issuance Pending";
    x.updatedAt = now();
    for (const type of ["Smart Spend", "Sense Save"] as const) {
      const accId = `acc_${customerId.slice(4)}_${type === "Smart Spend" ? "ss" : "sv"}`;
      const existing = d.accounts.find((a) => a.id === accId);
      if (existing) existing.accountStatus = "Pending Issuance";
      else
        d.accounts.push({
          id: accId,
          customerId,
          accountType: type,
          accountStatus: "Pending Issuance",
          maskedAccountIdentifier: null,
          openingDate: null,
          availableBalance: null,
          ledgerBalance: null,
          restrictions: [],
          lastActivity: null,
        });
    }
    pushAudit(d, {
      action: retry ? "Account issuance retried" : "Account issuance requested",
      module: "Banking & Accounts",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Simulated",
      details: "Queued with banking provider (simulated).",
    });
    activity(
      d,
      customerId,
      "Accounts",
      retry ? "Account issuance retried" : "Account issuance requested",
    );
  });
}

function simulateIssuanceResult(customerId: string, success: boolean) {
  const c = getCustomer(customerId);
  authorize(
    "accounts.manage",
    "Record issuance result",
    "Banking & Accounts",
    "Customer",
    customerId,
    name(c),
  );
  assertNotClosed(c);
  assertNotRestricted(c);
  if (c.accountIssuanceStatus !== "Pending")
    throw new RuleError("No issuance request is pending for this customer.");
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    x.accountIssuanceStatus = success ? "Issued" : "Failed";
    x.customerStatus = success ? "Setup In Progress" : "Account Issuance Failed";
    x.updatedAt = now();
    d.accounts
      .filter((a) => a.customerId === customerId)
      .forEach((a, i) => {
        a.accountStatus = success ? "Active" : "Issuance Failed";
        if (success) {
          a.maskedAccountIdentifier = `•••• ${String(4000 + ((customerId.charCodeAt(5) * 37 + i * 911) % 6000))}`;
          a.openingDate = now();
          a.availableBalance = 0;
          a.ledgerBalance = 0;
        }
      });
    pushAudit(d, {
      action: success ? "Accounts issued" : "Account issuance failed",
      module: "Banking & Accounts",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Simulated",
      details: "Demo provider response. No real banking system contacted.",
    });
    activity(
      d,
      customerId,
      "Accounts",
      success
        ? "Smart Spend and Sense Save accounts issued (simulated)"
        : "Account issuance failed: provider error (simulated)",
    );
  });
}

function completeSetup(customerId: string) {
  const c = getCustomer(customerId);
  authorize(
    "customers.lifecycle",
    "Activate customer",
    "Customers",
    "Customer",
    customerId,
    name(c),
  );
  const blocker = activationBlocker(c, getState().accounts);
  if (blocker) throw new RuleError(blocker);
  setState((d) => {
    const x = d.customers.find((y) => y.id === customerId)!;
    x.customerStatus = "Active";
    x.updatedAt = now();
    const sub = d.subscriptions.find((s) => s.customerId === customerId);
    if (sub && sub.plan === "Everyday" && sub.subscriptionStatus === "Pending")
      sub.subscriptionStatus = "Active";
    pushAudit(d, {
      action: "Customer activated",
      module: "Customers",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(x),
      outcome: "Success",
      details: "All onboarding, KYC, issuance and setup conditions satisfied.",
      before: { customerStatus: "Setup In Progress" },
      after: { customerStatus: "Active" },
    });
    activity(d, customerId, "Accounts", "Setup completed. Customer is now Active");
  });
}

/* ---------------- Transactions ---------------- */

function addTransactionNote(txId: string, text: string) {
  const t = getState().transactions.find((x) => x.id === txId);
  if (!t) throw new RuleError("Transaction not found.");
  authorize(
    "transactions.investigate",
    "Add transaction note",
    "Transactions",
    "Transaction",
    txId,
    t.transactionReference,
  );
  if (text.trim().length < 3) throw new RuleError("Note cannot be empty.");
  capText("Note", text, MAX_NOTE);
  setState((d) => {
    d.transactions
      .find((x) => x.id === txId)!
      .notes.unshift({ id: uid("note"), at: now(), by: d.currentEmployeeId, text: text.trim() });
    pushAudit(d, {
      action: "Transaction note added",
      module: "Transactions",
      entityType: "Transaction",
      entityId: txId,
      entityLabel: t.transactionReference,
      outcome: "Success",
      details: "Internal note recorded",
    });
  });
}

/* ---------------- Transfers ---------------- */

/** RenPay return requests are a NOTICE, not a money movement (user model,
 * clarified 2026-11-28): a completed RenPay transfer is instant and can
 * never be cancelled, reversed or returned by an admin. What Renda can do
 * is send the recipient a notice that the sender wants the money back.
 * The recipient decides; if they return it, they send it themselves in
 * the app. In the exceptional case where money has to be moved back
 * another way, engineers adjust the ledger directly, outside this admin. */
function requestTransferReturn(transferId: string, note: string) {
  const db = getState();
  const tr = db.transfers.find((x) => x.id === transferId);
  if (!tr) throw new RuleError("Transfer not found.");
  getCustomer(tr.senderCustomerId);
  authorize(
    "transactions.investigate",
    "Send RenPay return request notice",
    "Payments & Transfers",
    "Transfer",
    transferId,
    tr.transactionReference,
  );
  if (tr.transferType !== "RenPay")
    throw new RuleError("Return request notices apply to RenPay transfers only.");
  if (tr.status !== "Completed")
    throw new RuleError("Only a completed RenPay transfer can have a return requested.");
  if (!tr.recipientCustomerId)
    throw new RuleError("This transfer has no Renda recipient to notify.");
  if (tr.returnRequest && tr.returnRequest.status === "Requested")
    throw new RuleError("A return request is already open for this transfer.");
  if (note.trim().length < 5)
    throw new RuleError("Say why the return is being requested (at least 5 characters).");
  setState((d) => {
    const t = d.transfers.find((x) => x.id === transferId)!;
    t.returnRequest = {
      status: "Requested",
      requestedAt: now(),
      requestedBy: d.currentEmployeeId,
      note: note.trim(),
      resolvedAt: null,
      resolutionNote: null,
    };
    pushAudit(d, {
      action: "RenPay return notice sent",
      module: "Payments & Transfers",
      entityType: "Transfer",
      entityId: transferId,
      entityLabel: tr.transactionReference,
      outcome: "Success",
      details: `Notice sent to the recipient: the sender wants $${tr.amount.toFixed(2)} returned. A completed RenPay transfer cannot be cancelled, reversed or returned by an admin; the recipient decides whether to send it back. Reason: ${note.trim()}`,
    });
    activity(
      d,
      tr.senderCustomerId,
      "Transfers",
      `Return of RenPay payment ${tr.transactionReference} requested: the recipient has been notified`,
    );
    if (tr.recipientCustomerId)
      activity(
        d,
        tr.recipientCustomerId,
        "Transfers",
        `Renda notified you that the sender of RenPay payment ${tr.transactionReference} wants it returned`,
      );
  });
}

/** Records how a RenPay return request ended. This NEVER moves money:
 * recording "Returned" states that the recipient sent the money back
 * themselves (in the app, as their own new payment). Admins cannot
 * return an accepted transfer from here. */
function recordReturnOutcome(
  transferId: string,
  outcome: "Returned" | "Declined" | "No Response",
  note: string,
) {
  oneOf("return outcome", outcome, ["Returned", "Declined", "No Response"]);
  const db = getState();
  const tr = db.transfers.find((x) => x.id === transferId);
  if (!tr) throw new RuleError("Transfer not found.");
  authorize(
    "transactions.investigate",
    "Record RenPay return outcome",
    "Payments & Transfers",
    "Transfer",
    transferId,
    tr.transactionReference,
  );
  if (!tr.returnRequest || tr.returnRequest.status !== "Requested")
    throw new RuleError("There is no open return request for this transfer.");
  if (note.trim().length < 5)
    throw new RuleError("Record how the request ended (at least 5 characters).");
  setState((d) => {
    const t = d.transfers.find((x) => x.id === transferId)!;
    t.returnRequest = {
      ...t.returnRequest!,
      status: outcome,
      resolvedAt: now(),
      resolutionNote: note.trim(),
    };
    pushAudit(d, {
      action: `RenPay return ${outcome.toLowerCase()}`,
      module: "Payments & Transfers",
      entityType: "Transfer",
      entityId: transferId,
      entityLabel: tr.transactionReference,
      outcome: "Success",
      details:
        outcome === "Returned"
          ? `The recipient returned $${tr.amount.toFixed(2)} themselves, as their own payment. No money was moved by this admin action. ${note.trim()}`
          : `Return request closed: ${outcome}. No money moved. ${note.trim()}`,
    });
    activity(
      d,
      tr.senderCustomerId,
      "Transfers",
      outcome === "Returned"
        ? `RenPay payment ${tr.transactionReference} was returned by the recipient`
        : `Return request for RenPay payment ${tr.transactionReference} closed: ${outcome}`,
    );
  });
}

/** Interac e-Transfers can be cancelled while they are still pending
 * (sent but not yet accepted, which is the case when the recipient does
 * not have autodeposit). That is the one money action admins have on a
 * transfer: Interac transfers are never "refunded" from here, and once
 * one is accepted it can only be refused or returned by the recipient
 * through Interac, not by an admin. Cancelling flips the transfer and
 * its pending transactions to Canceled; releasing any hold the pending
 * send placed on the sender's available balance is the backend's job
 * (see the backend handoff), because balances here are ledger state,
 * not something this action recomputes. */
function cancelInteracTransfer(transferId: string, reason: string) {
  const db = getState();
  const tr = db.transfers.find((x) => x.id === transferId);
  if (!tr) throw new RuleError("Transfer not found.");
  authorize(
    "transactions.investigate",
    "Cancel pending Interac transfer",
    "Payments & Transfers",
    "Transfer",
    transferId,
    tr.transactionReference,
  );
  if (tr.transferType !== "Interac")
    throw new RuleError("Only Interac transfers can be cancelled, and only while pending.");
  if (tr.status !== "Pending")
    throw new RuleError(
      `This Interac transfer is ${tr.status.toLowerCase()} and can no longer be cancelled.`,
    );
  if (reason.trim().length < 5)
    throw new RuleError("Provide a reason for the cancellation (at least 5 characters).");
  setState((d) => {
    const t = d.transfers.find((x) => x.id === transferId)!;
    t.status = "Canceled";
    for (const tx of d.transactions) {
      if (tx.transferId === transferId && tx.status === "Pending") tx.status = "Canceled";
    }
    pushAudit(d, {
      action: "Pending Interac transfer cancelled",
      module: "Payments & Transfers",
      entityType: "Transfer",
      entityId: transferId,
      entityLabel: tr.transactionReference,
      outcome: "Success",
      details: `Cancelled while still pending, before acceptance or deposit. Reason: ${reason.trim()}`,
    });
    activity(
      d,
      tr.senderCustomerId,
      "Transfers",
      `Pending Interac transfer ${tr.transactionReference} cancelled`,
    );
  });
}

/* ---------------- Alfie events ---------------- */

/** Best practice for an operational event queue: resolving requires a
 * short note saying what happened, and records who resolved it and when,
 * so the queue can actually clear and stay auditable. Resolved events can
 * be reopened if the issue recurs. */
function resolveAlfieEvent(eventId: string, note: string) {
  const db = getState();
  const ev = db.alfieEvents.find((x) => x.id === eventId);
  if (!ev) throw new RuleError("Alfie event not found.");
  authorize(
    "alfie.manage",
    "Resolve Alfie event",
    "Alfie",
    "Alfie Event",
    eventId,
    ev.description.slice(0, 60),
  );
  if (ev.status === "Resolved") throw new RuleError("This event is already resolved.");
  if (note.trim().length < 5)
    throw new RuleError("Add a short resolution note (at least 5 characters).");
  setState((d) => {
    const e = d.alfieEvents.find((x) => x.id === eventId)!;
    e.status = "Resolved";
    e.resolvedAt = now();
    e.resolvedBy = d.currentEmployeeId;
    e.resolutionNote = note.trim();
    pushAudit(d, {
      action: "Alfie event resolved",
      module: "Alfie",
      entityType: "Alfie Event",
      entityId: eventId,
      entityLabel: ev.description.slice(0, 60),
      outcome: "Success",
      details: note.trim(),
    });
  });
}

function reopenAlfieEvent(eventId: string, note: string) {
  const db = getState();
  const ev = db.alfieEvents.find((x) => x.id === eventId);
  if (!ev) throw new RuleError("Alfie event not found.");
  authorize(
    "alfie.manage",
    "Reopen Alfie event",
    "Alfie",
    "Alfie Event",
    eventId,
    ev.description.slice(0, 60),
  );
  if (ev.status !== "Resolved") throw new RuleError("Only a resolved event can be reopened.");
  if (note.trim().length < 5)
    throw new RuleError("Say why the event is being reopened (at least 5 characters).");
  setState((d) => {
    const e = d.alfieEvents.find((x) => x.id === eventId)!;
    e.status = "Open";
    e.resolvedAt = null;
    e.resolvedBy = null;
    e.resolutionNote = null;
    pushAudit(d, {
      action: "Alfie event reopened",
      module: "Alfie",
      entityType: "Alfie Event",
      entityId: eventId,
      entityLabel: ev.description.slice(0, 60),
      outcome: "Success",
      details: note.trim(),
    });
  });
}

/* ---------------- Support ---------------- */

/** A record linked to a support case must exist and belong to the
 * case's customer; a linked transaction also takes
 * transactions.view. Shared by case creation and by linking to an
 * existing case, so the two paths can never drift (linkCaseRecord
 * originally skipped these checks; audit fix, 2026-12-05). */
function validateCaseLink(customerId: string, link: CaseLink) {
  const db = getState();
  if (link.type === "transaction") {
    const t = db.transactions.find((x) => x.id === link.id);
    if (!t || t.customerId !== customerId)
      throw new RuleError("A linked transaction must belong to this customer.");
    if (!can(currentEmployee().role, "transactions.view"))
      throw new RuleError("Your role cannot view transactions, so it cannot link one to a case.");
  } else if (link.type === "card") {
    const card = db.cards.find((x) => x.id === link.id);
    if (!card || card.customerId !== customerId)
      throw new RuleError("A linked card must belong to this customer.");
  } else if (link.type === "account") {
    const acct = db.accounts.find((x) => x.id === link.id);
    if (!acct || acct.customerId !== customerId)
      throw new RuleError("A linked account must belong to this customer.");
  } else {
    throw new RuleError(`Invalid link type: ${link.type}`);
  }
}

function createSupportCase(input: {
  customerId: string;
  subject: string;
  message: string;
  category: CaseCategory;
  priority: CasePriority;
  links?: CaseLink[];
  assignToMe?: boolean;
}) {
  const c = getCustomer(input.customerId);
  authorize("support.manage", "Create support case", "Customer Support", "Customer", c.id, name(c));
  if (input.subject.trim().length < 4)
    throw new RuleError("Subject must be at least 4 characters.");
  capText("Subject", input.subject, MAX_SUBJECT);
  if (input.message.trim().length < 10)
    throw new RuleError("Description must be at least 10 characters.");
  capText("Description", input.message, MAX_NOTE);
  oneOf("case category", input.category, [
    "Account Access",
    "Verification",
    "Banking Account",
    "Transaction",
    "Transfer",
    "Card",
    "Membership",
    "Savings",
    "Alfie",
    "General Inquiry",
  ]);
  oneOf("case priority", input.priority, ["Low", "Normal", "High", "Urgent"]);
  // Linked records must exist and belong to this customer
  // (validateCaseLink, shared with linking to an existing case).
  for (const link of input.links ?? []) validateCaseLink(c.id, link);
  const id = uid("case");
  let ref = "";
  setState((d) => {
    const maxRef = Math.max(...d.supportCases.map((s) => Number(s.caseReference.slice(3))), 20400);
    ref = `SC-${maxRef + 1}`;
    const me = d.currentEmployeeId;
    const t = now();
    d.supportCases.unshift({
      id,
      customerId: c.id,
      caseReference: ref,
      subject: input.subject.trim(),
      message: input.message.trim(),
      category: input.category,
      priority: input.priority,
      status: "Open",
      assignedEmployeeId: input.assignToMe ? me : null,
      createdAt: t,
      updatedAt: t,
      notes: [],
      links: input.links ?? [],
      resolution: null,
      timeline: [
        { at: t, by: me, text: "Case opened by employee" },
        ...(input.assignToMe
          ? [{ at: t, by: me, text: `Assigned to ${currentEmployee(d).name}` }]
          : []),
      ],
    });
    pushAudit(d, {
      action: "Support case created",
      module: "Customer Support",
      entityType: "Support Case",
      entityId: id,
      entityLabel: ref,
      outcome: "Success",
      details: `${input.category} · ${input.priority}`,
    });
    activity(d, c.id, "Support", `Support case ${ref} opened: ${input.subject.trim()}`, {
      to: "/support/$caseId",
      params: { caseId: id },
    });
  });
  return { id, ref };
}

function updateCase(
  id: string,
  patch: {
    status?: CaseStatus;
    priority?: CasePriority;
    assignedEmployeeId?: string | null;
    resolution?: string;
  },
) {
  const sc = getState().supportCases.find((x) => x.id === id);
  if (!sc) throw new RuleError("Support case not found.");
  authorize(
    "support.manage",
    "Update support case",
    "Customer Support",
    "Support Case",
    id,
    sc.caseReference,
  );
  if (
    (patch.status === "Resolved" || patch.status === "Closed") &&
    !(patch.resolution ?? sc.resolution)?.trim()
  )
    throw new RuleError("Record resolution details before resolving or closing a case.");
  if (patch.assignedEmployeeId) {
    const emp = getState().employees.find((e) => e.id === patch.assignedEmployeeId);
    if (!emp || emp.status !== "Active" || !can(emp.role, "support.manage"))
      throw new RuleError("That employee is not authorized to handle support cases.");
  }
  // A save that changes nothing must not write an audit entry or bump
  // the case's updated time: the audit log should only record updates
  // that actually happened (same rule as updateCustomer; audit fix,
  // user, 2026-11-28).
  const changed =
    (patch.status !== undefined && patch.status !== sc.status) ||
    (patch.priority !== undefined && patch.priority !== sc.priority) ||
    (patch.assignedEmployeeId !== undefined &&
      patch.assignedEmployeeId !== sc.assignedEmployeeId) ||
    (patch.resolution !== undefined && patch.resolution !== sc.resolution);
  if (!changed) throw new RuleError("No changes to save.");
  setState((d) => {
    const x = d.supportCases.find((y) => y.id === id)!;
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const t = now();
    const me = d.currentEmployeeId;
    if (patch.status && patch.status !== x.status) {
      before.status = x.status;
      after.status = patch.status;
      x.timeline.push({ at: t, by: me, text: `Status changed to ${patch.status}` });
      x.status = patch.status;
    }
    if (patch.priority && patch.priority !== x.priority) {
      before.priority = x.priority;
      after.priority = patch.priority;
      x.timeline.push({ at: t, by: me, text: `Priority changed to ${patch.priority}` });
      x.priority = patch.priority;
    }
    if (
      patch.assignedEmployeeId !== undefined &&
      patch.assignedEmployeeId !== x.assignedEmployeeId
    ) {
      before.assignedTo = x.assignedEmployeeId;
      after.assignedTo = patch.assignedEmployeeId;
      const emp = d.employees.find((e) => e.id === patch.assignedEmployeeId);
      x.timeline.push({ at: t, by: me, text: emp ? `Assigned to ${emp.name}` : "Unassigned" });
      x.assignedEmployeeId = patch.assignedEmployeeId;
    }
    if (patch.resolution !== undefined && patch.resolution !== x.resolution) {
      after.resolution = patch.resolution;
      x.resolution = patch.resolution;
    }
    x.updatedAt = t;
    const action =
      "assignedTo" in after
        ? "Support case assigned"
        : "status" in after
          ? "Support case status changed"
          : "Support case updated";
    pushAudit(d, {
      action,
      module: "Customer Support",
      entityType: "Support Case",
      entityId: id,
      entityLabel: x.caseReference,
      outcome: "Success",
      details: Object.keys(after).join(", "),
      before,
      after,
    });
  });
}

function addCaseNote(id: string, text: string) {
  const sc = getState().supportCases.find((x) => x.id === id);
  if (!sc) throw new RuleError("Support case not found.");
  authorize(
    "support.manage",
    "Add internal note",
    "Customer Support",
    "Support Case",
    id,
    sc.caseReference,
  );
  if (text.trim().length < 3) throw new RuleError("Note cannot be empty.");
  capText("Note", text, MAX_NOTE);
  setState((d) => {
    const x = d.supportCases.find((y) => y.id === id)!;
    x.notes.unshift({ id: uid("note"), at: now(), by: d.currentEmployeeId, text: text.trim() });
    x.updatedAt = now();
    pushAudit(d, {
      action: "Internal note added",
      module: "Customer Support",
      entityType: "Support Case",
      entityId: id,
      entityLabel: x.caseReference,
      outcome: "Success",
      details: "Internal note (not visible to customer)",
    });
  });
}

function linkCaseRecord(id: string, link: CaseLink) {
  const sc = getState().supportCases.find((x) => x.id === id);
  if (!sc) throw new RuleError("Support case not found.");
  authorize(
    "support.manage",
    "Link record to case",
    "Customer Support",
    "Support Case",
    id,
    sc.caseReference,
  );
  // The linked record must exist and belong to the case's customer,
  // exactly as at case creation; validateCaseLink also enforces the
  // transactions.view boundary for transaction links, so a role
  // without it (Card Operations, say) cannot reach transactions
  // through a case it manages (audit fixes, 2026-11-29 and 2026-12-05).
  validateCaseLink(sc.customerId, link);
  if (sc.links.some((l) => l.type === link.type && l.id === link.id))
    throw new RuleError("That record is already linked to this case.");
  setState((d) => {
    const x = d.supportCases.find((y) => y.id === id)!;
    x.links.push(link);
    x.timeline.push({ at: now(), by: d.currentEmployeeId, text: `Linked ${link.type} record` });
    x.updatedAt = now();
    pushAudit(d, {
      action: "Record linked to support case",
      module: "Customer Support",
      entityType: "Support Case",
      entityId: id,
      entityLabel: x.caseReference,
      outcome: "Success",
      details: `${link.type}: ${link.id}`,
    });
  });
}

/* ---------------- Cards ---------------- */

function lockCard(cardId: string, reason: string) {
  const card = getState().cards.find((x) => x.id === cardId);
  if (!card) throw new RuleError("Card not found.");
  authorize("cards.lock", "Lock card", "Cards", "Card", cardId, `•••• ${card.last4}`);
  if (card.cardStatus !== "Active")
    throw new RuleError(`Only active cards can be locked (current: ${card.cardStatus}).`);
  if (reason.trim().length < 5) throw new RuleError("A reason is required to lock a card.");
  setState((d) => {
    const x = d.cards.find((y) => y.id === cardId)!;
    x.cardStatus = "Locked";
    x.notes.unshift({
      id: uid("note"),
      at: now(),
      by: d.currentEmployeeId,
      text: `Locked: ${reason.trim()} (simulated. Card processor not contacted)`,
    });
    pushAudit(d, {
      action: "Card lock requested",
      module: "Cards",
      entityType: "Card",
      entityId: cardId,
      entityLabel: `•••• ${x.last4}`,
      outcome: "Simulated",
      details: reason.trim(),
      before: { cardStatus: "Active" },
      after: { cardStatus: "Locked" },
    });
    activity(d, x.customerId, "Cards", `Card •••• ${x.last4} locked by employee (simulated)`, {
      to: "/cards/$cardId",
      params: { cardId },
    });
  });
}

function unlockCard(cardId: string, reason: string) {
  const card = getState().cards.find((x) => x.id === cardId);
  if (!card) throw new RuleError("Card not found.");
  authorize("cards.lock", "Unlock card", "Cards", "Card", cardId, `•••• ${card.last4}`);
  if (card.cardStatus !== "Locked") throw new RuleError("Only locked cards can be unlocked.");
  const cust = getCustomer(card.customerId);
  if (cust.customerStatus === "Restricted")
    throw new RuleError("Card cannot be unlocked while the customer is restricted.");
  if (reason.trim().length < 5) throw new RuleError("A reason is required to unlock a card.");
  setState((d) => {
    const x = d.cards.find((y) => y.id === cardId)!;
    x.cardStatus = "Active";
    x.notes.unshift({
      id: uid("note"),
      at: now(),
      by: d.currentEmployeeId,
      text: `Unlocked: ${reason.trim()} (simulated)`,
    });
    pushAudit(d, {
      action: "Card unlock requested",
      module: "Cards",
      entityType: "Card",
      entityId: cardId,
      entityLabel: `•••• ${x.last4}`,
      outcome: "Simulated",
      details: reason.trim(),
      before: { cardStatus: "Locked" },
      after: { cardStatus: "Active" },
    });
  });
}

/**
 * Records a customer activation reported by the card processor. This is
 * the moment a manufactured card's journey completes: the manufacturer
 * printed it and mailed it to the customer directly, Renda never tracked
 * its delivery, and activation is the first confirmation it arrived.
 * Activating a replacement retires the card it replaces.
 */
function recordCardActivation(cardId: string) {
  const db = getState();
  const card = db.cards.find((x) => x.id === cardId);
  if (!card) throw new RuleError("Card not found.");
  authorize("cards.lock", "Record card activation", "Cards", "Card", cardId, `•••• ${card.last4}`);
  if (card.cardType !== "Physical")
    throw new RuleError("Virtual cards are active from issuance and need no activation.");
  if (card.cardStatus !== "In Production")
    throw new RuleError(
      `Only cards in production can be recorded as activated (current: ${card.cardStatus}).`,
    );
  const order = db.cardOrders.find((o) => o.cardId === cardId && o.orderStatus === "Submitted");
  if (!order) throw new RuleError("This card has no submitted manufacturing order.");
  setState((d) => {
    const x = d.cards.find((y) => y.id === cardId)!;
    const at = now();
    x.cardStatus = "Active";
    x.activatedAt = at;
    if (!x.issueDate) x.issueDate = at;
    x.notes.unshift({
      id: uid("note"),
      at,
      by: d.currentEmployeeId,
      text: "Activated by the customer (reported by the card processor, simulated). Activation is the first confirmation the card arrived; the manufacturer mailed it directly and delivery was not tracked.",
    });
    const o = d.cardOrders.find((y) => y.id === order.id)!;
    o.orderStatus = "Activated";
    o.activatedAt = at;
    if (x.replacesCardId) {
      const prev = d.cards.find((y) => y.id === x.replacesCardId);
      if (prev && prev.cardStatus !== "Canceled" && prev.cardStatus !== "Replaced")
        prev.cardStatus = "Replaced";
    }
    pushAudit(d, {
      action: "Card activation recorded",
      module: "Cards",
      entityType: "Card",
      entityId: cardId,
      entityLabel: `•••• ${x.last4}`,
      outcome: "Simulated",
      details:
        "Customer activated the card. The manufacturer delivered it directly; no delivery was tracked.",
      before: { cardStatus: "In Production" },
      after: { cardStatus: "Active" },
    });
    activity(d, x.customerId, "Cards", `Card •••• ${x.last4} activated by customer`, {
      to: "/cards/$cardId",
      params: { cardId },
    });
  });
}

function createReplacement(input: {
  cardId: string;
  design: CardDesign;
  reason: ReplacementReason;
  notes: string;
}) {
  const db = getState();
  const card = db.cards.find((x) => x.id === input.cardId);
  if (!card) throw new RuleError("Card not found.");
  authorize(
    "cards.replace",
    "Create replacement request",
    "Cards",
    "Card",
    card.id,
    `•••• ${card.last4}`,
  );
  oneOf("card design", input.design, CARD_DESIGNS);
  if (card.cardType !== "Physical")
    throw new RuleError(
      "Replacement manufacturing applies to physical cards only. Virtual cards are reissued by the card processor.",
    );
  if (!(card.cardStatus === "Active" || card.cardStatus === "Locked"))
    throw new RuleError(
      `A replacement cannot be requested for a card that is ${card.cardStatus.toLowerCase()}.`,
    );
  const open = db.cardOrders.find(
    (o) =>
      o.previousCardId === card.id && o.orderStatus !== "Canceled" && o.orderStatus !== "Failed",
  );
  if (open)
    throw new RuleError(
      `A replacement (${open.replacementReference}) already exists for this card.`,
    );
  if (input.reason === "Customer-requested design change" && input.design === card.cardDesign)
    throw new RuleError("Choose a different design for a design-change replacement.");
  const newCardId = uid("crd");
  setState((d) => {
    const old = d.cards.find((y) => y.id === card.id)!;
    const maxRpl = Math.max(
      ...d.cardOrders.map((o) => Number(o.replacementReference?.slice(9) ?? 0)),
      300,
    );
    const rpl = `RPL-2026-${String(maxRpl + 1).padStart(4, "0")}`;
    const maxOrd = Math.max(...d.cardOrders.map((o) => Number(o.orderReference.slice(8))), 1040);
    if (input.reason === "Lost card" || input.reason === "Suspected compromise")
      old.cardStatus = "Locked";
    old.replacedByCardId = newCardId;
    d.cards.push({
      id: newCardId,
      customerId: old.customerId,
      accountId: old.accountId,
      cardType: "Physical",
      cardDesign: input.design,
      cardStatus: "Awaiting Manufacturing",
      last4: String(1000 + ((maxOrd * 7919) % 9000)),
      issueDate: null,
      activatedAt: null,
      manufacturingBatchId: null,
      replacementReference: rpl,
      replacesCardId: old.id,
      replacedByCardId: null,
      notes: [],
    });
    d.cardOrders.unshift({
      id: uid("ord"),
      orderReference: `CO-2026-${maxOrd + 1}`,
      customerId: old.customerId,
      cardId: newCardId,
      previousCardId: old.id,
      orderType: "Replacement Card",
      requestedDesign: input.design,
      previousDesign: old.cardDesign,
      orderStatus: "Eligible",
      requestDate: now(),
      manufacturingBatchId: null,
      replacementReason: input.reason,
      replacementReference: rpl,
      activatedAt: null,
      notes: input.notes.trim(),
    });
    pushAudit(d, {
      action: "Replacement card request created",
      module: "Cards",
      entityType: "Card",
      entityId: newCardId,
      entityLabel: rpl,
      outcome: "Success",
      details: `${old.cardDesign} → ${input.design} · ${input.reason}`,
    });
    activity(
      d,
      old.customerId,
      "Cards",
      `Replacement card requested (${old.cardDesign} → ${input.design})`,
      { to: "/cards/$cardId", params: { cardId: newCardId } },
    );
  });
  return newCardId;
}

function cancelOrder(orderId: string, reason: string) {
  const o = getState().cardOrders.find((x) => x.id === orderId);
  if (!o) throw new RuleError("Order not found.");
  authorize("cards.replace", "Cancel card order", "Cards", "Card Order", orderId, o.orderReference);
  if (o.orderStatus === "Batched")
    throw new RuleError(
      "This order is in a draft batch. Remove it from the batch before canceling it.",
    );
  // Submitted orders can still be canceled while the card was never
  // activated (for example it never arrived): the manufactured card is
  // canceled with the order, and a replacement can then be issued.
  if (o.orderStatus !== "Eligible" && o.orderStatus !== "Submitted")
    throw new RuleError(`Orders with status ${o.orderStatus} cannot be canceled.`);
  if (reason.trim().length < 5) throw new RuleError("A reason is required.");
  setState((d) => {
    const x = d.cardOrders.find((y) => y.id === orderId)!;
    x.orderStatus = "Canceled";
    x.notes = `${x.notes ? x.notes + " " : ""}Canceled: ${reason.trim()}`;
    const card = d.cards.find((c) => c.id === x.cardId);
    if (card) card.cardStatus = "Canceled";
    if (x.previousCardId) {
      const prev = d.cards.find((c) => c.id === x.previousCardId);
      if (prev) prev.replacedByCardId = null;
    }
    if (x.orderType === "Initial Plus Card") {
      const sub = d.subscriptions.find((s) => s.customerId === x.customerId);
      if (sub?.plan === "Plus") sub.cardSelectionRequired = true;
    }
    pushAudit(d, {
      action: "Card order canceled",
      module: "Cards",
      entityType: "Card Order",
      entityId: orderId,
      entityLabel: x.orderReference,
      outcome: "Success",
      details: reason.trim(),
    });
  });
}

/* ---------------- Plans ---------------- */

const fmtDay = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString("en-CA", {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "-";

function smartSpendAccount(d: DB, customerId: string) {
  return d.accounts.find((a) => a.customerId === customerId && a.accountType === "Smart Spend");
}

/** Why the Plus fee cannot be collected from this customer's Smart Spend
 * right now, or null when it can. Plus is charged from Smart Spend and the
 * charge is all-or-nothing: no partial collection, no negative balance. */
function planFeeBlocker(d: DB, customerId: string): string | null {
  const acc = smartSpendAccount(d, customerId);
  if (!acc || acc.accountStatus !== "Active")
    return "The customer has no active Smart Spend account to charge.";
  if (acc.availableBalance === null || acc.availableBalance < PLAN_PRICES.Plus)
    return `Smart Spend cannot cover the $${PLAN_PRICES.Plus.toFixed(2)} Plus fee (available: ${
      acc.availableBalance === null ? "unknown" : `$${acc.availableBalance.toFixed(2)}`
    }).`;
  return null;
}

/** Collects the Plus fee from Smart Spend and posts the Plan Fee
 * transaction. The caller must have checked planFeeBlocker first. */
function collectPlanFee(d: DB, customerId: string) {
  const acc = smartSpendAccount(d, customerId)!;
  const fee = PLAN_PRICES.Plus;
  acc.availableBalance = (acc.availableBalance ?? 0) - fee;
  acc.ledgerBalance = (acc.ledgerBalance ?? 0) - fee;
  d.transactions.unshift({
    id: uid("txn"),
    customerId,
    accountId: acc.id,
    transactionReference: `TX-${Math.floor(700000 + Math.random() * 299999)}`,
    transactionType: "Plan Fee",
    description: "Renda Plus membership",
    direction: "debit",
    amount: fee,
    currency: "CAD",
    status: "Completed",
    timestamp: now(),
    completedAt: now(),
    providerReference: `BIL-${Math.floor(10000000 + Math.random() * 89999999)}`,
    paymentRail: "Renda Billing",
    notes: [],
  });
}

/* Product rule (user, 2026-11-28): a downgrade to Everyday, manual or
 * for non-payment, never touches a physical card that has already been
 * issued or an open card order. The customer paid for the card while on
 * a paid plan; it stays theirs, active, and keeps working on Everyday.
 * Everyday customers are still not NEWLY issued physical cards: this is
 * about keeping what they already have, not about issuance. */

function changePlan(customerId: string, to: Plan, note: string) {
  oneOf("plan", to, ["Everyday", "Plus"]);
  const db = getState();
  const c = getCustomer(customerId);
  authorize(
    "subscriptions.manage",
    "Change membership plan",
    "Plans & Subscriptions",
    "Customer",
    customerId,
    name(c),
  );
  const sub = db.subscriptions.find((s) => s.customerId === customerId);
  if (!sub)
    throw new RuleError("This customer has no subscription yet. A plan is selected during setup.");
  if (sub.subscriptionStatus === "Canceled" || c.customerStatus === "Closed")
    throw new RuleError("Plans cannot be changed for closed accounts.");
  if (c.customerStatus === "Restricted")
    throw new RuleError("Plans cannot be changed while the customer is restricted.");
  if (sub.plan === to) throw new RuleError(`Customer is already on Renda ${to}.`);
  // Product rule (user, 2026-11-17): an upgrade charges Smart Spend
  // immediately, and if the fee cannot be collected the upgrade simply
  // does not happen. There is no pending state.
  if (to === "Plus") {
    const blocker = planFeeBlocker(db, customerId);
    if (blocker)
      throw new RuleError(
        `${blocker} The upgrade does not go ahead and the customer stays on Everyday.`,
      );
  }
  const hasPhysical = db.cards.some(
    (x) =>
      x.customerId === customerId &&
      x.cardType === "Physical" &&
      x.cardStatus !== "Canceled" &&
      x.cardStatus !== "Replaced",
  );
  setState((d) => {
    const s = d.subscriptions.find((y) => y.id === sub.id)!;
    const from = s.plan;
    s.plan = to;
    s.monthlyPrice = PLAN_PRICES[to];
    s.history.push({
      at: now(),
      from,
      to,
      by: d.currentEmployeeId,
      note:
        note.trim() ||
        (to === "Plus"
          ? "Upgraded by employee; Plus fee collected from Smart Spend"
          : "Changed by employee (demo)"),
    });
    let downgradeEffects = "";
    if (to === "Plus") {
      collectPlanFee(d, customerId);
      s.subscriptionStatus = "Active";
      s.latestBillingStatus = "Paid";
      s.nextBillingDate = addMonths(now(), 1);
      s.billingOutstandingSince = null;
      s.billingRetryCount = 0;
      s.lastBillingAttemptAt = now();
      s.cardSelectionRequired = !hasPhysical;
    } else {
      const outstandingSince = s.billingOutstandingSince;
      s.subscriptionStatus = "Active";
      s.latestBillingStatus = "Not Applicable";
      s.nextBillingDate = null;
      s.billingOutstandingSince = null;
      s.billingRetryCount = 0;
      s.lastBillingAttemptAt = null;
      s.cardSelectionRequired = false;
      // A downgrade changes the plan only (user, 2026-11-28): an
      // already-issued physical card and any open card order are left
      // exactly as they are and keep working on Everyday.
      downgradeEffects = outstandingSince
        ? ` Outstanding Plus fee from ${fmtDay(outstandingSince)} written off on downgrade.`
        : "";
    }
    pushAudit(d, {
      action: to === "Plus" ? "Plan upgraded" : "Plan downgraded",
      module: "Plans & Subscriptions",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(c),
      outcome: "Success",
      details:
        to === "Plus"
          ? `Plus fee of $${PLAN_PRICES.Plus.toFixed(2)} collected from Smart Spend at upgrade.${!hasPhysical ? " Physical card selection required." : ""}`
          : `Downgraded to Everyday.${downgradeEffects} Any physical card already issued stays active on Everyday.`,
      before: { plan: from },
      after: { plan: to },
    });
    activity(
      d,
      customerId,
      "Membership",
      to === "Plus" ? "Upgraded from Everyday to Renda Plus" : "Downgraded to Renda Everyday",
    );
  });
}

/** Records one renewal charge attempt for a Plus subscription, the way the
 * billing system would report it. A failed attempt leaves the plan active
 * and starts (or continues) the retry window: the fee stays outstanding
 * and retries run until the new billing date. A successful attempt, at the
 * due date or on any retry, collects the fee and clears the window. */
function recordRenewalAttempt(customerId: string, success: boolean) {
  const db = getState();
  const c = getCustomer(customerId);
  authorize(
    "subscriptions.manage",
    "Record renewal charge attempt",
    "Plans & Subscriptions",
    "Customer",
    customerId,
    name(c),
  );
  const sub = db.subscriptions.find((s) => s.customerId === customerId);
  if (!sub || sub.plan !== "Plus" || sub.subscriptionStatus !== "Active")
    throw new RuleError("Renewal charges only apply to an active Renda Plus subscription.");
  // Product rule (user, 2026-11-24): Renda's own charges pause while a
  // customer is restricted, the Plus renewal included, and the retry
  // clock pauses with them. Attempts resume when the restriction lifts.
  if (c.customerStatus === "Restricted")
    throw new RuleError(
      "Billing is paused while the customer is restricted. Renewal attempts resume when the restriction is lifted.",
    );
  if (billingDowngradeDue(sub, billingNow()))
    throw new RuleError(
      "The retry window closed at the new billing date. Downgrade the plan for non-payment instead of recording another attempt.",
    );
  if (success) {
    const blocker = planFeeBlocker(db, customerId);
    if (blocker)
      throw new RuleError(
        `${blocker} Record a failed attempt instead; the fee stays outstanding and retries continue.`,
      );
  }
  setState((d) => {
    const s = d.subscriptions.find((y) => y.id === sub.id)!;
    s.lastBillingAttemptAt = now();
    if (success) {
      collectPlanFee(d, customerId);
      const wasRetry = !!s.billingOutstandingSince;
      s.latestBillingStatus = "Paid";
      s.billingOutstandingSince = null;
      s.billingRetryCount = 0;
      // On a normal renewal the cycle advances from the date that was due;
      // on a successful retry nextBillingDate already holds the new date.
      if (!wasRetry && s.nextBillingDate) s.nextBillingDate = addMonths(s.nextBillingDate, 1);
      pushAudit(d, {
        action: wasRetry ? "Plus fee collected on retry" : "Plus renewal charged",
        module: "Plans & Subscriptions",
        entityType: "Customer",
        entityId: customerId,
        entityLabel: name(c),
        outcome: "Success",
        details: `Plus fee of $${PLAN_PRICES.Plus.toFixed(2)} collected from Smart Spend.`,
      });
      activity(
        d,
        customerId,
        "Membership",
        wasRetry ? "Plus fee collected after retry" : "Plus renewal charged",
      );
    } else {
      const firstFailure = !s.billingOutstandingSince;
      if (firstFailure) {
        // The missed billing date becomes the outstanding date and the
        // next billing date becomes the end of the retry window.
        s.billingOutstandingSince = s.nextBillingDate ?? now();
        s.nextBillingDate = addMonths(s.billingOutstandingSince, 1);
      }
      s.latestBillingStatus = "Failed";
      s.billingRetryCount += 1;
      pushAudit(d, {
        action: "Plus renewal charge failed",
        module: "Plans & Subscriptions",
        entityType: "Customer",
        entityId: customerId,
        entityLabel: name(c),
        outcome: "Simulated",
        details: `Attempt ${s.billingRetryCount}. Fee outstanding since ${fmtDay(s.billingOutstandingSince)}; the billing system runs the retries until the new billing date, ${fmtDay(s.nextBillingDate)}, when the plan downgrades to Everyday if still unpaid.`,
      });
      activity(
        d,
        customerId,
        "Membership",
        `Plus renewal charge failed (attempt ${s.billingRetryCount}); fee outstanding, retries running`,
      );
    }
  });
}

/** Ends the retry window: the new billing date has arrived and the Plus
 * fee is still unpaid, so the plan downgrades to Everyday. Like a manual
 * downgrade, this changes the plan only: an already-issued physical card
 * and any open card order are left untouched (user, 2026-11-28). */
function downgradeForNonPayment(customerId: string) {
  const db = getState();
  const c = getCustomer(customerId);
  authorize(
    "subscriptions.manage",
    "Downgrade plan for non-payment",
    "Plans & Subscriptions",
    "Customer",
    customerId,
    name(c),
  );
  const sub = db.subscriptions.find((s) => s.customerId === customerId);
  if (!sub || sub.plan !== "Plus")
    throw new RuleError("Only a Renda Plus subscription can be downgraded for non-payment.");
  // The downgrade clock pauses during a restriction (charges pause,
  // user, 2026-11-24): a customer is never downgraded over a fee Renda
  // chose not to collect while they were restricted.
  if (c.customerStatus === "Restricted")
    throw new RuleError(
      "This customer is restricted, and the downgrade clock is paused for the duration of the restriction. The downgrade can run once the restriction is lifted and the retry window has closed.",
    );
  if (!sub.billingOutstandingSince)
    throw new RuleError("This subscription has no unpaid Plus fee outstanding.");
  if (!billingDowngradeDue(sub, billingNow()))
    throw new RuleError(
      `Retries are still open. The fee has been outstanding since ${fmtDay(sub.billingOutstandingSince)} and the plan downgrades at the new billing date, ${fmtDay(sub.nextBillingDate)}, if it is still unpaid.`,
    );
  setState((d) => {
    const s = d.subscriptions.find((y) => y.id === sub.id)!;
    const outstandingSince = s.billingOutstandingSince;
    const attempts = s.billingRetryCount;
    s.plan = "Everyday";
    s.monthlyPrice = PLAN_PRICES.Everyday;
    s.subscriptionStatus = "Active";
    s.latestBillingStatus = "Not Applicable";
    s.nextBillingDate = null;
    s.billingOutstandingSince = null;
    s.billingRetryCount = 0;
    s.cardSelectionRequired = false;
    s.history.push({
      at: now(),
      from: "Plus",
      to: "Everyday",
      by: d.currentEmployeeId,
      note: `Downgraded for non-payment: Plus fee unpaid since ${fmtDay(outstandingSince)} after ${attempts} failed attempt${attempts === 1 ? "" : "s"}; retry window closed at the new billing date.`,
    });
    pushAudit(d, {
      action: "Plan downgraded for non-payment",
      module: "Plans & Subscriptions",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(c),
      outcome: "Success",
      details: `Plus fee unpaid since ${fmtDay(outstandingSince)} (${attempts} failed attempts). Downgraded to Everyday at the new billing date. Any physical card already issued stays active on Everyday.`,
      before: { plan: "Plus" },
      after: { plan: "Everyday" },
    });
    activity(
      d,
      customerId,
      "Membership",
      "Downgraded to Everyday: Plus fee still unpaid at the new billing date",
    );
  });
}

function recordCardSelection(customerId: string, design: CardDesign) {
  const db = getState();
  const c = getCustomer(customerId);
  authorize(
    "cards.replace",
    "Record card design selection",
    "Cards",
    "Customer",
    customerId,
    name(c),
  );
  oneOf("card design", design, CARD_DESIGNS);
  const sub = db.subscriptions.find((s) => s.customerId === customerId);
  if (!sub || sub.plan !== "Plus")
    throw new RuleError("Physical card selection is only available on Renda Plus.");
  const dup = db.cardOrders.find(
    (o) =>
      o.customerId === customerId &&
      o.orderType === "Initial Plus Card" &&
      o.orderStatus !== "Canceled" &&
      o.orderStatus !== "Failed",
  );
  if (dup)
    throw new RuleError(
      `An initial Plus card order (${dup.orderReference}) already exists for this customer.`,
    );
  if (!sub.cardSelectionRequired)
    throw new RuleError("No card selection is outstanding for this customer.");
  const cardId = uid("crd");
  setState((d) => {
    const maxOrd = Math.max(...d.cardOrders.map((o) => Number(o.orderReference.slice(8))), 1040);
    d.cards.push({
      id: cardId,
      customerId,
      accountId: `acc_${customerId.slice(4)}_ss`,
      cardType: "Physical",
      cardDesign: design,
      cardStatus: "Awaiting Manufacturing",
      last4: String(1000 + ((maxOrd * 6151) % 9000)),
      issueDate: null,
      activatedAt: null,
      manufacturingBatchId: null,
      replacementReference: null,
      replacesCardId: null,
      replacedByCardId: null,
      notes: [],
    });
    d.cardOrders.unshift({
      id: uid("ord"),
      orderReference: `CO-2026-${maxOrd + 1}`,
      customerId,
      cardId,
      previousCardId: null,
      orderType: "Initial Plus Card",
      requestedDesign: design,
      previousDesign: null,
      orderStatus: "Eligible",
      requestDate: now(),
      manufacturingBatchId: null,
      replacementReason: null,
      replacementReference: null,
      activatedAt: null,
      notes: "Design selected by customer; recorded by employee.",
    });
    d.subscriptions.find((s) => s.id === sub.id)!.cardSelectionRequired = false;
    pushAudit(d, {
      action: "Physical card order created",
      module: "Cards",
      entityType: "Customer",
      entityId: customerId,
      entityLabel: name(c),
      outcome: "Success",
      details: `Initial Plus card · ${design}`,
    });
    activity(d, customerId, "Cards", `Physical ${design} card selected`, {
      to: "/cards/$cardId",
      params: { cardId },
    });
  });
  return cardId;
}

/* ---------------- Manufacturing ---------------- */

function batchLabel(id: string) {
  return getState().batches.find((b) => b.id === id)?.batchReference ?? id;
}

function createBatch(orderIds: string[]) {
  authorize(
    "manufacturing.manage",
    "Create manufacturing batch",
    "Card Manufacturing",
    "Batch",
    "-",
    "New batch",
  );
  if (!orderIds.length) throw new RuleError("Select at least one eligible order.");
  if (new Set(orderIds).size !== orderIds.length) throw new RuleError("Duplicate orders selected.");
  const db = getState();
  for (const id of orderIds) {
    const o = db.cardOrders.find((x) => x.id === id);
    if (!o) throw new RuleError("Order not found.");
    const why = batchIneligibility(o);
    if (why) throw new RuleError(`${o.orderReference}: ${why}`);
  }
  const id = uid("bat");
  let ref = "";
  setState((d) => {
    const today = new Date();
    const week = Math.ceil(
      ((+today - +new Date(today.getFullYear(), 0, 1)) / 864e5 +
        new Date(today.getFullYear(), 0, 1).getDay() +
        1) /
        7,
    );
    const base = `MB-${today.getFullYear()}-W${week}`;
    const count = d.batches.filter((b) => b.batchReference.startsWith(base)).length;
    ref = count ? `${base}-${String.fromCharCode(65 + count)}` : base;
    const me = d.currentEmployeeId;
    d.batches.unshift({
      id,
      batchReference: ref,
      createdAt: now(),
      createdBy: me,
      status: "Draft",
      orderIds: [...orderIds],
      orderCount: orderIds.length,
      pdfReference: null,
      exportedAt: null,
      exportedBy: null,
      reviewedBy: null,
      submittedAt: null,
      submittedBy: null,
      submissionNote: null,
      history: [
        {
          at: now(),
          by: me,
          action: `Batch created with ${orderIds.length} order${orderIds.length === 1 ? "" : "s"}`,
        },
      ],
    });
    for (const oid of orderIds) {
      const o = d.cardOrders.find((x) => x.id === oid)!;
      o.orderStatus = "Batched";
      o.manufacturingBatchId = id;
      const card = d.cards.find((c) => c.id === o.cardId);
      if (card) card.manufacturingBatchId = id;
    }
    pushAudit(d, {
      action: "Manufacturing batch created",
      module: "Card Manufacturing",
      entityType: "Batch",
      entityId: id,
      entityLabel: ref,
      outcome: "Success",
      details: `${orderIds.length} orders included`,
    });
  });
  return { id, ref };
}

function removeOrderFromBatch(batchId: string, orderId: string) {
  authorize(
    "manufacturing.manage",
    "Remove order from batch",
    "Card Manufacturing",
    "Batch",
    batchId,
    batchLabel(batchId),
  );
  const b = getState().batches.find((x) => x.id === batchId);
  if (!b) throw new RuleError("Batch not found.");
  if (b.status !== "Draft") throw new RuleError("Orders can only be removed from draft batches.");
  if (!b.orderIds.includes(orderId))
    throw new RuleError("That order is not in this batch, so it cannot be removed from it.");
  if (!getState().cardOrders.some((o) => o.id === orderId))
    throw new RuleError("Card order not found.");
  setState((d) => {
    const x = d.batches.find((y) => y.id === batchId)!;
    x.orderIds = x.orderIds.filter((o) => o !== orderId);
    x.orderCount = x.orderIds.length;
    x.pdfReference = null;
    x.exportedAt = null;
    const o = d.cardOrders.find((y) => y.id === orderId)!;
    o.orderStatus = "Eligible";
    o.manufacturingBatchId = null;
    const card = d.cards.find((c) => c.id === o.cardId);
    if (card) card.manufacturingBatchId = null;
    x.history.push({
      at: now(),
      by: d.currentEmployeeId,
      action: `Removed ${o.orderReference}; PDF must be regenerated`,
    });
    pushAudit(d, {
      action: "Order removed from batch",
      module: "Card Manufacturing",
      entityType: "Batch",
      entityId: batchId,
      entityLabel: x.batchReference,
      outcome: "Success",
      details: o.orderReference,
    });
  });
}

/** Cancels a draft batch (product rule, user, 2026-11-28). The batch
 * record is kept as Canceled for the audit trail; the card requests
 * themselves are NOT deleted: every order returns to the eligible
 * requests pool exactly as removeOrderFromBatch returns a single one,
 * ready to be picked into a future batch. Only drafts can be
 * cancelled; a batch that reached the manufacturer is a record of
 * work already sent. */
function cancelBatch(batchId: string, note: string) {
  authorize(
    "manufacturing.manage",
    "Cancel manufacturing batch",
    "Card Manufacturing",
    "Batch",
    batchId,
    batchLabel(batchId),
  );
  const b = getState().batches.find((x) => x.id === batchId);
  if (!b) throw new RuleError("Batch not found.");
  if (b.status !== "Draft")
    throw new RuleError("Only a draft batch can be cancelled. This batch has already moved on.");
  if (note.trim().length < 5) throw new RuleError("A note is required (at least 5 characters).");
  setState((d) => {
    const x = d.batches.find((y) => y.id === batchId)!;
    const released = x.orderIds.length;
    for (const oid of x.orderIds) {
      const o = d.cardOrders.find((y) => y.id === oid);
      if (o && o.orderStatus === "Batched") {
        o.orderStatus = "Eligible";
        o.manufacturingBatchId = null;
        const card = d.cards.find((c) => c.id === o.cardId);
        if (card) card.manufacturingBatchId = null;
      }
    }
    x.status = "Canceled";
    x.history.push({
      at: now(),
      by: d.currentEmployeeId,
      action: `Batch cancelled; ${released} order${released === 1 ? "" : "s"} returned to the eligible requests pool. ${note.trim()}`,
    });
    pushAudit(d, {
      action: "Manufacturing batch cancelled",
      module: "Card Manufacturing",
      entityType: "Batch",
      entityId: batchId,
      entityLabel: x.batchReference,
      outcome: "Success",
      details: `${released} order(s) returned to the eligible requests pool; the card requests were not deleted. ${note.trim()}`,
    });
  });
}

/** Records the export after the PDF file has been generated client-side. */
function recordPdfExport(batchId: string) {
  authorize(
    "manufacturing.manage",
    "Generate manufacturing PDF",
    "Card Manufacturing",
    "Batch",
    batchId,
    batchLabel(batchId),
  );
  const b = getState().batches.find((x) => x.id === batchId);
  if (!b) throw new RuleError("Batch not found.");
  if (!b.orderCount) throw new RuleError("This batch has no orders.");
  // The export belongs to the draft stage: once a batch is marked ready
  // or submitted, re-exporting would silently overwrite the export
  // record the review and submission were based on.
  if (b.status !== "Draft")
    throw new RuleError(
      "The manufacturing PDF can only be exported while the batch is a draft. This batch has already been marked ready or submitted.",
    );
  setState((d) => {
    const x = d.batches.find((y) => y.id === batchId)!;
    x.pdfReference = `${x.batchReference}.pdf`;
    x.exportedAt = now();
    x.exportedBy = d.currentEmployeeId;
    x.history.push({
      at: now(),
      by: d.currentEmployeeId,
      action: "Manufacturing PDF generated and downloaded",
    });
    pushAudit(d, {
      action: "Manufacturing PDF exported",
      module: "Card Manufacturing",
      entityType: "Batch",
      entityId: batchId,
      entityLabel: x.batchReference,
      outcome: "Success",
      details: x.pdfReference,
    });
  });
}

function markBatchReady(batchId: string) {
  authorize(
    "manufacturing.manage",
    "Mark batch ready",
    "Card Manufacturing",
    "Batch",
    batchId,
    batchLabel(batchId),
  );
  const b = getState().batches.find((x) => x.id === batchId);
  if (!b) throw new RuleError("Batch not found.");
  if (b.status !== "Draft") throw new RuleError("Only draft batches can be marked ready.");
  if (!b.pdfReference)
    throw new RuleError("Generate the manufacturing PDF before marking the batch ready.");
  setState((d) => {
    const x = d.batches.find((y) => y.id === batchId)!;
    x.status = "Ready for Submission";
    x.reviewedBy = d.currentEmployeeId;
    x.history.push({
      at: now(),
      by: d.currentEmployeeId,
      action: "Reviewed and marked ready for submission",
    });
    pushAudit(d, {
      action: "Batch marked ready for submission",
      module: "Card Manufacturing",
      entityType: "Batch",
      entityId: batchId,
      entityLabel: x.batchReference,
      outcome: "Success",
      details: "",
      before: { status: "Draft" },
      after: { status: "Ready for Submission" },
    });
  });
}

/** Employee confirms the PDF was actually sent to the manufacturer. Never automatic. */
function recordBatchSubmission(batchId: string, note: string) {
  authorize(
    "manufacturing.manage",
    "Record batch submission",
    "Card Manufacturing",
    "Batch",
    batchId,
    batchLabel(batchId),
  );
  const b = getState().batches.find((x) => x.id === batchId);
  if (!b) throw new RuleError("Batch not found.");
  if (b.status !== "Ready for Submission")
    throw new RuleError("Only batches marked ready can be recorded as submitted.");
  if (note.trim().length < 5)
    throw new RuleError("Describe how the batch was sent (e.g. emailed to production desk).");
  setState((d) => {
    const x = d.batches.find((y) => y.id === batchId)!;
    x.status = "Submitted";
    x.submittedAt = now();
    x.submittedBy = d.currentEmployeeId;
    x.submissionNote = note.trim();
    x.history.push({
      at: now(),
      by: d.currentEmployeeId,
      action: "Submission to manufacturer recorded",
    });
    for (const oid of x.orderIds) {
      const o = d.cardOrders.find((y) => y.id === oid)!;
      o.orderStatus = "Submitted";
      const card = d.cards.find((c) => c.id === o.cardId);
      if (card && card.cardStatus === "Awaiting Manufacturing") card.cardStatus = "In Production";
    }
    pushAudit(d, {
      action: "Batch submission recorded",
      module: "Card Manufacturing",
      entityType: "Batch",
      entityId: batchId,
      entityLabel: x.batchReference,
      outcome: "Success",
      details: note.trim(),
      before: { status: "Ready for Submission" },
      after: { status: "Submitted" },
    });
  });
}

/* ---------------- Settings ---------------- */

function updatePreferences(patch: Partial<PersonalSettings>) {
  // Self-scoped (no authorize): an employee only ever writes their own
  // preferences. The patch is still validated key by key, because a
  // real API receives it as untrusted JSON.
  for (const k of Object.keys(patch))
    if (!["density", "notifyKyc", "notifySupport", "notifyManufacturing"].includes(k))
      throw new RuleError(`Unknown preference: ${k}`);
  if (patch.density !== undefined) oneOf("density", patch.density, ["compact", "comfortable"]);
  for (const k of ["notifyKyc", "notifySupport", "notifyManufacturing"] as const)
    if (patch[k] !== undefined && typeof patch[k] !== "boolean")
      throw new RuleError(`${k} must be true or false.`);
  setState((d) => {
    // Per employee (user decision, 2026-11-28): density and notification
    // preferences are personal, stored under the signed-in employee's
    // id, never in the shared organization settings.
    const me = d.currentEmployeeId;
    if (!me) return;
    d.employeePreferences[me] = {
      ...DEFAULT_EMPLOYEE_PREFERENCES,
      ...d.employeePreferences[me],
      ...patch,
    };
  });
}

function updateOperationalSettings(patch: Partial<OperationalSettings>) {
  authorize(
    "settings.manage",
    "Change operational settings",
    "Settings",
    "Settings",
    "org",
    "Operational configuration",
  );
  if (
    patch.kycReviewSlaHours !== undefined &&
    (patch.kycReviewSlaHours < 1 || patch.kycReviewSlaHours > 720)
  )
    throw new RuleError("KYC review SLA must be between 1 and 720 hours.");
  if (
    patch.supportResponseSlaHours !== undefined &&
    (patch.supportResponseSlaHours < 1 || patch.supportResponseSlaHours > 168)
  )
    throw new RuleError("Support SLA must be between 1 and 168 hours.");
  // Whitelist: only the known organization settings can be written,
  // and the text ones are length-capped.
  for (const k of Object.keys(patch))
    if (
      ![
        "organizationName",
        "timezone",
        "kycReviewSlaHours",
        "supportResponseSlaHours",
        "batchProcessingDay",
        "manufacturerName",
      ].includes(k)
    )
      throw new RuleError(`Unknown setting: ${k}`);
  for (const k of ["organizationName", "timezone", "manufacturerName"] as const) {
    const v = patch[k];
    if (v !== undefined && (typeof v !== "string" || !v.trim() || v.length > 120))
      throw new RuleError(`${k} must be text of at most 120 characters.`);
  }
  if (patch.batchProcessingDay !== undefined)
    oneOf("batch processing day", patch.batchProcessingDay, ["Friday"]);
  setState((d) => {
    const before: Record<string, unknown> = {};
    for (const k of Object.keys(patch))
      before[k] = (d.settings as unknown as Record<string, unknown>)[k];
    Object.assign(d.settings, patch);
    pushAudit(d, {
      action: "Settings changed",
      module: "Settings",
      entityType: "Settings",
      entityId: "org",
      entityLabel: "Operational configuration",
      outcome: "Success",
      details: Object.keys(patch).join(", "),
      before,
      after: patch as Record<string, unknown>,
    });
  });
}

/** Friday cashback payout (post-launch feature, user 2026-11-28;
 * weekly timing, user 2026-12-05): pays every Accrued entry (its
 * accrual week has closed) into the customer's Smart Spend in one run.
 * One credit transaction per customer, the entries are marked Paid
 * with the run reference, and the run itself is recorded for the
 * Cashback screen. Entries still Accruing belong to the current week
 * and are not touched, and a run with nothing accrued is rejected, so
 * a payout can never be duplicated by running it twice. Crediting an
 * account is a Banking Operations action (accounts.manage).
 * A closed customer is never paid by a run: their earned cashback was
 * settled by their closure payout, so they hold no Accrued entries;
 * any that somehow remain are excluded here untouched, never paid
 * into a closed account and never forfeited. */
function runCashbackPayout() {
  const db = getState();
  authorize(
    "accounts.manage",
    "Run cashback payout",
    "Cashback",
    "Cashback payout",
    "friday",
    "Friday cashback payout",
  );
  const closedIds = new Set(
    db.customers.filter((c) => c.customerStatus === "Closed").map((c) => c.id),
  );
  const due = db.cashbackEntries.filter(
    (e) => e.status === "Accrued" && !closedIds.has(e.customerId),
  );
  if (!due.length)
    throw new RuleError(
      "There is no accrued cashback waiting to be paid. A payout can run once a week has closed (on Friday) and its cashback has accrued.",
    );
  const periods = [...new Set(due.map((e) => e.period))].sort();
  const reference = `CB-${periods[periods.length - 1]}`;
  const periodText = periods.map(cashbackPeriodLabel).join(", ");
  const round2 = (n: number) => Math.round(n * 100) / 100;
  setState((d) => {
    const byCustomer = new Map<string, string[]>();
    for (const e of due) {
      const ids = byCustomer.get(e.customerId) ?? [];
      ids.push(e.id);
      byCustomer.set(e.customerId, ids);
    }
    // Credit first, and only then mark entries Paid and count them:
    // run totals count only amounts actually credited (AGENTS.md),
    // so a customer whose Smart Spend cannot take the credit (missing
    // or balance-less) is skipped whole and their entries stay
    // Accrued for a later run (audit fix, 2026-12-05).
    let total = 0;
    let paidCustomers = 0;
    let paidEntries = 0;
    for (const [cid, ids] of byCustomer) {
      const entries = ids
        .map((id) => d.cashbackEntries.find((y) => y.id === id)!)
        .filter((e) => e.status === "Accrued");
      if (!entries.length) continue;
      const spend = d.accounts.find(
        (a) =>
          a.customerId === cid && a.accountType === "Smart Spend" && a.accountStatus !== "Closed",
      );
      if (!spend || spend.availableBalance === null) continue;
      const sum = round2(entries.reduce((s, e) => s + e.amount, 0));
      spend.availableBalance = round2(spend.availableBalance + sum);
      if (spend.ledgerBalance !== null) spend.ledgerBalance = round2(spend.ledgerBalance + sum);
      spend.lastActivity = now();
      d.transactions.unshift({
        id: uid("txn"),
        customerId: cid,
        accountId: spend.id,
        transactionReference: `TX-${Math.floor(700000 + Math.random() * 299999)}`,
        transactionType: "Cashback Payout",
        description: `Cashback payout for ${periodText}`,
        direction: "credit",
        amount: sum,
        currency: "CAD",
        status: "Completed",
        timestamp: now(),
        completedAt: now(),
        providerReference: reference,
        paymentRail: "Internal Ledger",
        notes: [],
      });
      activity(d, cid, "Accounts", `Cashback payout of $${sum.toFixed(2)} for ${periodText}`);
      for (const e of entries) {
        e.status = "Paid";
        e.paidAt = now();
        e.payoutReference = reference;
      }
      total = round2(total + sum);
      paidCustomers += 1;
      paidEntries += entries.length;
    }
    d.cashbackPayoutRuns.unshift({
      id: uid("cbr"),
      periods,
      runAt: now(),
      runBy: d.currentEmployeeId,
      totalAmount: total,
      customerCount: paidCustomers,
      entryCount: paidEntries,
      reference,
    });
    pushAudit(d, {
      action: "Cashback payout run",
      module: "Cashback",
      entityType: "Cashback payout",
      entityId: reference,
      entityLabel: `Cashback payout ${reference}`,
      outcome: "Success",
      details: `Paid $${total.toFixed(2)} to ${paidCustomers} customers (${paidEntries} accrued entries for ${periodText}), credited to Smart Spend.`,
    });
  });
}

/* ---------------- Service ---------------- */

/** Wraps a synchronous demo action so it resolves or rejects like a network call. */
const asAsync =
  <A extends unknown[], R>(fn: (...args: A) => R) =>
  (...args: A): Promise<R> =>
    Promise.resolve().then(() => fn(...args));

/** Resets the demo dataset. Destructive and dataset-wide, so it takes
 * the same permission as the rest of Settings. The actor is captured
 * before the reset replaces the dataset (and its audit log), and one
 * trace entry is left at the head of the fresh audit log naming who
 * reset it and when, so a reset never looks like the data was always
 * pristine (audit fix, user, 2026-11-28). Demo-only; the real backend
 * has no reset. Registered directly, not via asAsync, because
 * resetState is itself async. */
async function resetDemoData(): Promise<void> {
  authorize("settings.manage", "Reset demo data", "Settings", "Dataset", "demo", "Demo dataset");
  const actor = currentEmployee();
  await resetState();
  setState((d) => {
    d.audit.unshift({
      id: uid("aud"),
      timestamp: now(),
      employeeId: actor.id,
      action: "Demo data reset",
      module: "Settings",
      entityType: "Dataset",
      entityId: "demo",
      entityLabel: "Demo dataset",
      outcome: "Success",
      details: `Demo data was reset to the seeded state by ${actor.name}. This entry is the first record in the fresh dataset; everything before the reset was replaced.`,
      before: {},
      after: {},
    });
  });
}

export const localOperations: OperationsService = {
  updateCustomer: asAsync(updateCustomer),
  restrictCustomer: asAsync(restrictCustomer),
  liftRestriction: asAsync(liftRestriction),
  createClosureRequest: asAsync(createClosureRequest),
  assignClosureRequest: asAsync(assignClosureRequest),
  processClosureRequest: asAsync(processClosureRequest),
  cancelClosureRequest: asAsync(cancelClosureRequest),
  reactivateCustomer: asAsync(reactivateCustomer),
  escalateKyc: asAsync(escalateKyc),
  recordKycDecision: asAsync(recordKycDecision),
  requestKycResubmission: asAsync(requestKycResubmission),
  requestAccountIssuance: asAsync(requestAccountIssuance),
  simulateIssuanceResult: asAsync(simulateIssuanceResult),
  completeSetup: asAsync(completeSetup),
  sendClosurePayout: asAsync(sendClosurePayout),
  addTransactionNote: asAsync(addTransactionNote),
  requestTransferReturn: asAsync(requestTransferReturn),
  recordReturnOutcome: asAsync(recordReturnOutcome),
  cancelInteracTransfer: asAsync(cancelInteracTransfer),
  resolveAlfieEvent: asAsync(resolveAlfieEvent),
  reopenAlfieEvent: asAsync(reopenAlfieEvent),
  createSupportCase: asAsync(createSupportCase),
  updateCase: asAsync(updateCase),
  addCaseNote: asAsync(addCaseNote),
  linkCaseRecord: asAsync(linkCaseRecord),
  lockCard: asAsync(lockCard),
  unlockCard: asAsync(unlockCard),
  recordCardActivation: asAsync(recordCardActivation),
  createReplacement: asAsync(createReplacement),
  cancelOrder: asAsync(cancelOrder),
  changePlan: asAsync(changePlan),
  recordRenewalAttempt: asAsync(recordRenewalAttempt),
  downgradeForNonPayment: asAsync(downgradeForNonPayment),
  recordCardSelection: asAsync(recordCardSelection),
  runCashbackPayout: asAsync(runCashbackPayout),
  createBatch: asAsync(createBatch),
  removeOrderFromBatch: asAsync(removeOrderFromBatch),
  cancelBatch: asAsync(cancelBatch),
  recordPdfExport: asAsync(recordPdfExport),
  markBatchReady: asAsync(markBatchReady),
  recordBatchSubmission: asAsync(recordBatchSubmission),
  markNotificationsRead: asAsync(markNotificationsRead),
  updatePreferences: asAsync(updatePreferences),
  updateOperationalSettings: asAsync(updateOperationalSettings),
  resetDemoData,
};
