// Pure business rules. No UI, no storage, easy to test and to move server-side later.
import type {
  Account,
  CardOrder,
  CashbackEntry,
  Customer,
  DB,
  Plan,
  Transaction,
} from "@/types/models";

export const PLAN_PRICES: Record<Plan, number> = { Everyday: 0, Plus: 9.96 };

/** Next Friday processing date (today if today is Friday), local time. */
export function nextFriday(from: Date = new Date()): Date {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const diff = (5 - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + diff);
  return d;
}

/** Days a customer can sit in Setup In Progress (accounts issued, app
 * setup unfinished: plan choice, biometrics, card design) before the
 * attention queue flags them as not fully live yet. */
export const SETUP_FOLLOWUP_DAYS = 2;

export function setupIncomplete(c: Customer, now: number = Date.now()): boolean {
  if (c.customerStatus !== "Setup In Progress") return false;
  return now - new Date(c.updatedAt).getTime() >= SETUP_FOLLOWUP_DAYS * 864e5;
}

/** Returns null when the customer can be activated, otherwise the blocking reason. */
export function activationBlocker(c: Customer, accounts: Account[]): string | null {
  if (c.restriction)
    return "This customer is restricted. The restriction must be lifted before setup can be completed.";
  if (!c.emailVerified)
    return "This customer cannot be activated because the email address has not been verified.";
  if (!c.phoneVerified)
    return "This customer cannot be activated because the phone number has not been verified.";
  if (c.kycStatus !== "Approved")
    return "This customer cannot be activated because KYC verification has not been completed.";
  if (c.accountIssuanceStatus !== "Issued")
    return "This customer cannot be activated because their banking accounts have not been issued.";
  const mine = accounts.filter((a) => a.customerId === c.id);
  if (!mine.some((a) => a.accountType === "Smart Spend" && a.accountStatus === "Active"))
    return "This customer cannot be activated because no active Smart Spend account exists.";
  if (c.customerStatus !== "Setup In Progress")
    return `Activation is only possible from Setup In Progress (current: ${c.customerStatus}).`;
  return null;
}

/** Why an order cannot be added to a new batch, or null if it can. */
export function batchIneligibility(o: CardOrder): string | null {
  if (o.orderStatus === "Submitted" || o.orderStatus === "Activated")
    return "This card order has already been included in a submitted manufacturing batch.";
  if (o.manufacturingBatchId)
    return "This card order is already part of another manufacturing batch.";
  if (o.orderStatus !== "Eligible") return `Orders with status ${o.orderStatus} cannot be batched.`;
  return null;
}

/** Days a card may sit In Production before the missing activation is
 * worth an employee's attention. The manufacturer mails cards directly
 * and delivery is not tracked, so a card that was submitted long ago and
 * never activated is the only "where is my card" signal Renda gets. */
export const ACTIVATION_FOLLOWUP_DAYS = 14;

/** True when a manufactured card was submitted at least
 * ACTIVATION_FOLLOWUP_DAYS ago and the customer still has not activated it. */
export function activationOverdue(
  card: { cardStatus: string },
  submittedAt: string | null,
  now: number = Date.now(),
): boolean {
  if (card.cardStatus !== "In Production" || !submittedAt) return false;
  return now - new Date(submittedAt).getTime() >= ACTIVATION_FOLLOWUP_DAYS * 864e5;
}

/** ISO timestamp one or more calendar months after the given one, with the
 * day clamped to the target month's length (Jan 31 + 1 month is Feb 28/29). */
export function addMonths(iso: string, months: number): string {
  const d = new Date(iso);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + months);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay));
  return d.toISOString();
}

/** Restriction and closure (product rule, user, 2026-11-17): two kinds of
 * restriction, an operational freeze (Support or Banking Operations) and a
 * compliance hold (Compliance only). Restriction blocks outbound activity
 * only; inbound payments and login still work, and cards stop working
 * because spending is outbound, not because the card itself is blocked.
 * Only Compliance can lift a restriction from the admin. */
/** Restriction reasons: ONE shared list for freezes and holds
 * (user decision, 2026-11-30, settling the split with the backend:
 * the list the user originally gave is used for both kinds, with
 * "Other" added; the mandatory note carries the explanation when
 * "Other" is picked). What still differs by kind is WHO places it:
 * freezes are Support and Banking Operations, holds are Compliance,
 * and the buttons follow the permissions so there is no confusion. */
export const RESTRICTION_REASONS = [
  "Suspect Fraud",
  "Customer Request",
  "Lost or Stolen Device",
  "AML Review",
  "Sanctions",
  "Abuse",
  "Others",
] as const;

/** Reasons for an operational freeze (Support or Banking Operations). */
export const FREEZE_REASONS = RESTRICTION_REASONS;

/** Reasons for a compliance hold (Compliance only). */
export const HOLD_REASONS = RESTRICTION_REASONS;

export const CLOSURE_REASONS = [
  "Customer request",
  "Inactivity",
  "Abuse",
  "Failed KYC",
  "Suspected fraud",
  "AML review",
  "Deceased",
] as const;

/** Exit reasons offered to the customer in the app when they ask to
 * close their account. Their pick, plus any feedback, lands on the
 * customer record as a closure request for the admin to process. */
export const CLOSURE_REQUEST_REASONS = [
  "Moving to another bank",
  "Fees and pricing",
  "Not using it enough",
  "Missing a feature I need",
  "Moving abroad",
  "Customer service experience",
  "Other",
] as const;

/** Balance snapshot for a closure request or closure preview: what sits
 * in each account, how much of Sense Save is held in savings goals, and
 * the payable total. Goal funds are part of the Sense Save balance, so
 * the total is Smart Spend + Sense Save, never plus goals again. */
export function closureBalanceSnapshot(
  accounts: Pick<Account, "customerId" | "accountType" | "availableBalance">[],
  goals: { customerId: string; currentAmount: number | null; status: string }[],
  customerId: string,
): { smartSpend: number; senseSave: number; goals: number; total: number } {
  const mine = accounts.filter((a) => a.customerId === customerId);
  const smartSpend = mine
    .filter((a) => a.accountType === "Smart Spend")
    .reduce((s, a) => s + (a.availableBalance ?? 0), 0);
  const senseSave = mine
    .filter((a) => a.accountType === "Sense Save")
    .reduce((s, a) => s + (a.availableBalance ?? 0), 0);
  const goalsTotal = goals
    .filter((g) => g.customerId === customerId && (g.status === "Active" || g.status === "Paused"))
    .reduce((s, g) => s + (g.currentAmount ?? 0), 0);
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    smartSpend: round(smartSpend),
    senseSave: round(senseSave),
    goals: round(goalsTotal),
    total: round(smartSpend + senseSave),
  };
}

/** The balance a closure actually pays out: positive balances on Active
 * or Restricted accounts. The snapshot above is a display figure that
 * sums every account; this is the definition the money follows, used by
 * the closure itself and by the zero-balance check on a closure
 * request, so the two can never disagree. */
export function payableBalance(
  accounts: Pick<Account, "customerId" | "accountStatus" | "availableBalance">[],
  customerId: string,
): number {
  const total = accounts
    .filter(
      (a) =>
        a.customerId === customerId &&
        (a.accountStatus === "Active" || a.accountStatus === "Restricted") &&
        (a.availableBalance ?? 0) > 0,
    )
    .reduce((sum, a) => sum + (a.availableBalance ?? 0), 0);
  return Math.round(total * 100) / 100;
}

/** A card's current order: the one that has not been canceled. Used by
 * the cards list, the card detail page and the shared card table. */
export function currentOrderForCard(orders: CardOrder[], cardId: string): CardOrder | undefined {
  return orders.find((o) => o.cardId === cardId && o.orderStatus !== "Canceled");
}

/** Days after closure during which a customer can appeal and, if they
 * pass the reactivation policy checks, have the same account reactivated.
 * After the window the closure is permanent; returning customers then
 * register fresh (Revolut's model: the same email and phone can be reused
 * for a new account, with full KYC again). */
export const REACTIVATION_WINDOW_DAYS = 90;

export function reactivationAvailable(
  closure: { closedAt: string } | null,
  now: number = Date.now(),
): boolean {
  if (!closure) return false;
  return now - new Date(closure.closedAt).getTime() < REACTIVATION_WINDOW_DAYS * 864e5;
}

/** Plus billing (product rule, user, 2026-11-17): a failed renewal charge is
 * retried at intervals for the rest of the billing month while the plan
 * stays active. The retry window closes at the new billing date, which is
 * the subscription's nextBillingDate (advanced past the missed date when
 * the first attempt failed). If the fee is still outstanding then, the
 * plan is downgraded to Everyday. There is no "billing issue" state. */
export function billingDowngradeDue(
  sub: { billingOutstandingSince: string | null; nextBillingDate: string | null },
  now: number = Date.now(),
): boolean {
  if (!sub.billingOutstandingSince || !sub.nextBillingDate) return false;
  return now >= new Date(sub.nextBillingDate).getTime();
}

/** Cashback program parameters (post-launch feature, user 2026-11-28;
 * payout timing changed by the user 2026-12-05). Cashback accrues on
 * completed card purchases at the customer's plan rate through the
 * week and is paid into Smart Spend every Friday: an entry is Accruing
 * during its accrual week, Accrued once that week has closed, and Paid
 * by the Friday payout run. These rates are the demo program
 * parameters: they live in code, not in Settings, so the admin has no
 * control over them (the same pattern as the Plus retry schedule). */
export const CASHBACK_RATE_PCT: Record<Plan, number> = { Everyday: 1, Plus: 2 };
export const CASHBACK_ELIGIBLE_TYPE = "Card Purchase";

/** The period a timestamp's cashback belongs to: the payout Friday
 * ("YYYY-MM-DD") of its accrual week. Accrual weeks run Saturday
 * through Friday and are paid on the Friday that ends them, so a
 * purchase on a Friday belongs to that same Friday, and a purchase on
 * a Saturday belongs to the Friday six days later. */
export function cashbackPeriodOf(timestamp: string): string {
  const d = new Date(timestamp);
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const untilFriday = (5 - day.getUTCDay() + 7) % 7;
  day.setUTCDate(day.getUTCDate() + untilFriday);
  return day.toISOString().slice(0, 10);
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** "2026-10-30" -> "week ending Fri, Oct 30, 2026", for display. */
export function cashbackPeriodLabel(period: string): string {
  const [y, m, d] = period.split("-").map(Number);
  const month = MONTH_NAMES[(m ?? 1) - 1] ?? String(m);
  return `week ending Fri, ${month.slice(0, 3)} ${d}, ${y}`;
}

/** Cashback a customer has earned and not yet been paid: entries still
 * Accruing (this week) or Accrued (their week has closed, the Friday
 * payout has not run yet). Earned cashback is the customer's money: a
 * closure payout includes it (user, 2026-12-05) and it is never
 * forfeited. */
export function accruedCashback(
  entries: Pick<CashbackEntry, "customerId" | "status" | "amount">[],
  customerId: string,
): number {
  const total = entries
    .filter(
      (e) => e.customerId === customerId && (e.status === "Accruing" || e.status === "Accrued"),
    )
    .reduce((s, e) => s + e.amount, 0);
  return Math.round(total * 100) / 100;
}

/** Interest accrued for a customer, owed on top of the account
 * balances at closure (user, 2026-12-05: interest earned up to the
 * closure date is paid out, not kept). Demo definition: interest is
 * credited monthly in arrears as Interest transactions, so the accrued
 * figure is the customer's Interest credits in their most recent
 * credit month, counting only credits posted after any earlier
 * closure payout (a payout settles the interest it included, and a
 * later closure must never pay the same interest twice). In
 * production this is the core banking system's accrued-interest
 * figure at the closure date. */
export function accruedInterest(
  transactions: Pick<
    Transaction,
    | "customerId"
    | "transactionType"
    | "status"
    | "direction"
    | "amount"
    | "timestamp"
    | "description"
  >[],
  customerId: string,
): number {
  const mine = transactions.filter((t) => t.customerId === customerId);
  const lastPayoutAt = mine
    .filter((t) => t.description.startsWith("Account closure payout"))
    .reduce<string | null>(
      (max, t) => (max === null || t.timestamp > max ? t.timestamp : max),
      null,
    );
  const credits = mine.filter(
    (t) =>
      t.transactionType === "Interest" &&
      t.status === "Completed" &&
      t.direction === "credit" &&
      (!lastPayoutAt || t.timestamp > lastPayoutAt),
  );
  if (!credits.length) return 0;
  const latestMonth = credits.reduce(
    (m, t) => (t.timestamp.slice(0, 7) > m ? t.timestamp.slice(0, 7) : m),
    "",
  );
  const total = credits
    .filter((t) => t.timestamp.slice(0, 7) === latestMonth)
    .reduce((s, t) => s + t.amount, 0);
  return Math.round(total * 100) / 100;
}

/** Everything a closure pays out: the payable account balances plus
 * the interest and cashback accrued up to the closure (user,
 * 2026-12-05). Every closure guard (the send-payout check, the step 3
 * lock, the zero-payout skip) uses this one total so they can never
 * disagree about what is owed. */
export function closurePayableTotal(
  state: Pick<DB, "accounts" | "transactions" | "cashbackEntries">,
  customerId: string,
): number {
  const total =
    payableBalance(state.accounts, customerId) +
    accruedInterest(state.transactions, customerId) +
    accruedCashback(state.cashbackEntries, customerId);
  return Math.round(total * 100) / 100;
}
