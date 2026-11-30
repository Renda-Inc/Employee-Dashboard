// Derived views over the shared dataset (queues, notifications, search).
import { DEFAULT_EMPLOYEE_PREFERENCES, type DB, type EmployeePreferences } from "@/types/models";
import type { Permission } from "./permissions";
import { fmtDate, fullName } from "@/lib/format";
import {
  ACTIVATION_FOLLOWUP_DAYS,
  activationOverdue,
  billingDowngradeDue,
  setupIncomplete,
} from "./rules";

export interface QueueItem {
  id: string;
  /** Permission needed to open the item's target, so the dashboard and
   * the notification bell only show items the signed-in role can act on. */
  perm: Permission;
  type: string;
  record: string;
  detail: string;
  at: string;
  action: string;
  to: string;
  params?: Record<string, string>;
  tone: "warning" | "danger" | "info";
}

export function attentionQueue(db: DB): QueueItem[] {
  const name = (id: string) => {
    const c = db.customers.find((x) => x.id === id);
    return c ? fullName(c) : id;
  };
  const items: QueueItem[] = [];
  for (const k of db.kycCases) {
    if (k.status === "Under Review" || k.status === "Pending")
      items.push({
        id: `q_kyc_${k.id}`,
        perm: "kyc.view",
        type: k.status === "Under Review" ? "KYC manual review" : "KYC awaiting result",
        record: name(k.customerId),
        detail: k.outstandingRequirements[0] ?? "",
        at: k.lastUpdated,
        action: "Review",
        to: "/onboarding/$customerId",
        params: { customerId: k.customerId },
        tone: k.status === "Under Review" ? "warning" : "info",
      });
  }
  for (const c of db.customers) {
    if (c.customerStatus === "Account Issuance Failed")
      items.push({
        id: `q_iss_${c.id}`,
        perm: "kyc.view",
        type: "Account issuance failed",
        record: fullName(c),
        detail: "Banking provider returned an error",
        at: c.updatedAt,
        action: "Investigate",
        to: "/onboarding/$customerId",
        params: { customerId: c.id },
        tone: "danger",
      });
    if (setupIncomplete(c))
      items.push({
        id: `q_setup_${c.id}`,
        perm: "customers.view",
        type: "Setup incomplete",
        record: fullName(c),
        detail:
          "Accounts issued and active, but the customer has not finished app setup (plan choice, biometrics, card design), so they are not fully live yet",
        at: c.updatedAt,
        action: "Open",
        to: "/customers/$customerId",
        params: { customerId: c.id },
        tone: "warning",
      });
    if (c.closureRequest?.status === "Pending" || c.closureRequest?.status === "In Progress") {
      const assignee = c.closureRequest.assignedTo
        ? db.employees.find((e) => e.id === c.closureRequest!.assignedTo)
        : undefined;
      items.push({
        id: `q_close_${c.id}`,
        perm: "customers.view",
        type:
          c.closureRequest.status === "In Progress"
            ? "Closure being processed"
            : "Closure requested",
        record: fullName(c),
        detail: `${c.closureRequest.initiatedBy === "Employee" ? "Closure requested by an employee" : "Asked to close from the app"} · reason: ${c.closureRequest.reason} · ${c.closureRequest.balances.total > 0 ? `$${c.closureRequest.balances.total.toFixed(2)} to pay out to ${c.closureRequest.payoutEmail}` : "no balance to pay out"}${assignee ? ` · assigned to ${assignee.name}` : ""}`,
        at: c.closureRequest.requestedAt,
        action: "Review",
        to: "/closure-requests/$customerId",
        params: { customerId: c.id },
        tone: "warning",
      });
    }
    if (
      c.onboardingStatus === "Blocked" ||
      (c.customerStatus === "Onboarding In Progress" && !c.phoneVerified)
    )
      items.push({
        id: `q_onb_${c.id}`,
        perm: "kyc.view",
        type: "Onboarding blocked",
        record: fullName(c),
        detail:
          c.kycStatus === "Failed"
            ? "KYC failed: resubmission needed"
            : "Phone verification incomplete",
        at: c.updatedAt,
        action: "Open",
        to: "/onboarding/$customerId",
        params: { customerId: c.id },
        tone: "warning",
      });
  }
  for (const o of db.cardOrders) {
    if (o.orderType === "Replacement Card" && o.orderStatus === "Eligible")
      items.push({
        id: `q_rpl_${o.id}`,
        perm: "cards.view",
        type: "Card replacement awaiting batch",
        record: name(o.customerId),
        detail: `${o.replacementReference} · ${o.previousDesign} → ${o.requestedDesign}`,
        at: o.requestDate,
        action: "View card",
        to: "/cards/$cardId",
        params: { cardId: o.cardId },
        tone: "info",
      });
  }
  for (const card of db.cards) {
    if (card.cardStatus !== "In Production") continue;
    const batch = db.batches.find((b) => b.id === card.manufacturingBatchId);
    if (!activationOverdue(card, batch?.submittedAt ?? null)) continue;
    const days = batch?.submittedAt
      ? Math.floor((Date.now() - new Date(batch.submittedAt).getTime()) / 864e5)
      : ACTIVATION_FOLLOWUP_DAYS;
    items.push({
      id: `q_act_${card.id}`,
      perm: "cards.view",
      type: "Card not activated",
      record: name(card.customerId),
      detail: `•••• ${card.last4} · sent to manufacturer ${days} days ago in ${batch?.batchReference ?? "a submitted batch"} · no activation yet (delivery is not tracked)`,
      at: batch?.submittedAt ?? card.issueDate ?? "",
      action: "View card",
      to: "/cards/$cardId",
      params: { cardId: card.id },
      tone: "warning",
    });
  }
  for (const b of db.batches) {
    if (b.status === "Draft" || b.status === "Ready for Submission")
      items.push({
        id: `q_bat_${b.id}`,
        perm: "cards.view",
        type: b.status === "Draft" ? "Draft manufacturing batch" : "Batch awaiting submission",
        record: b.batchReference,
        detail: `${b.orderCount} orders · ${b.pdfReference ? "PDF generated" : "PDF not generated"}`,
        at: b.createdAt,
        action: "Open batch",
        to: "/cards/manufacturing/$batchId",
        params: { batchId: b.id },
        tone: "warning",
      });
  }
  for (const s of db.subscriptions) {
    if (s.cardSelectionRequired)
      items.push({
        id: `q_sel_${s.id}`,
        perm: "customers.view",
        type: "Plus card selection outstanding",
        record: name(s.customerId),
        detail: "Upgraded to Plus; no physical card selected",
        at: s.history[s.history.length - 1].at,
        action: "Open",
        to: "/customers/$customerId",
        params: { customerId: s.customerId },
        tone: "info",
      });
    if (s.billingOutstandingSince) {
      const due = billingDowngradeDue(s);
      items.push({
        id: `q_bil_${s.id}`,
        perm: "customers.view",
        type: due ? "Plus downgrade due" : "Plus payment retrying",
        record: name(s.customerId),
        detail: due
          ? `Plus fee unpaid since ${fmtDate(s.billingOutstandingSince)} after ${s.billingRetryCount} failed attempt${s.billingRetryCount === 1 ? "" : "s"} · retry window closed at the new billing date`
          : `Plus fee unpaid since ${fmtDate(s.billingOutstandingSince)} · attempt ${s.billingRetryCount} · retries run by the billing system · downgrades ${fmtDate(s.nextBillingDate)} if unpaid`,
        at: s.lastBillingAttemptAt ?? s.billingOutstandingSince,
        action: "Open",
        to: "/customers/$customerId",
        params: { customerId: s.customerId },
        tone: due ? "danger" : "warning",
      });
    }
  }
  for (const sc of db.supportCases) {
    if ((sc.status === "Open" && !sc.assignedEmployeeId) || sc.status === "Escalated")
      items.push({
        id: `q_sc_${sc.id}`,
        perm: "support.view",
        type: sc.status === "Escalated" ? "Escalated support case" : "Unassigned support case",
        record: `${sc.caseReference} · ${name(sc.customerId)}`,
        detail: sc.subject,
        at: sc.createdAt,
        action: "Open case",
        to: "/support/$caseId",
        params: { caseId: sc.id },
        tone: sc.priority === "Urgent" || sc.status === "Escalated" ? "danger" : "warning",
      });
  }
  for (const t of db.transactions) {
    if (
      t.status === "Failed" &&
      db.supportCases.some(
        (sc) =>
          sc.links.some((l) => l.id === t.id) && sc.status !== "Resolved" && sc.status !== "Closed",
      )
    )
      items.push({
        id: `q_tx_${t.id}`,
        perm: "transactions.view",
        type: "Transaction under investigation",
        record: t.transactionReference,
        detail: `${t.description} · ${t.errorMessage ?? "Failed"}`,
        at: t.timestamp,
        action: "Investigate",
        to: "/transactions/$transactionId",
        params: { transactionId: t.id },
        tone: "danger",
      });
  }
  return items.sort((a, b) => b.at.localeCompare(a.at));
}

/** The signed-in employee's own preferences, with defaults for any
 * employee who has never changed one. Per employee by design (user
 * decision, 2026-11-28): preferences and notification read-state are
 * never shared across employees. */
export function employeePreferences(db: DB): EmployeePreferences {
  return { ...DEFAULT_EMPLOYEE_PREFERENCES, ...db.employeePreferences[db.currentEmployeeId] };
}

/** Notification ids the signed-in employee has already read. */
export function readNotificationIds(db: DB): string[] {
  return db.readNotificationIdsByEmployee[db.currentEmployeeId] ?? [];
}

export function notifications(db: DB) {
  const s = employeePreferences(db);
  return attentionQueue(db)
    .filter((q) => {
      if (q.id.startsWith("q_kyc") || q.id.startsWith("q_onb") || q.id.startsWith("q_iss"))
        return s.notifyKyc;
      if (q.id.startsWith("q_sc") || q.id.startsWith("q_tx")) return s.notifySupport;
      if (
        q.id.startsWith("q_bat") ||
        q.id.startsWith("q_rpl") ||
        q.id.startsWith("q_sel") ||
        q.id.startsWith("q_act")
      )
        return s.notifyManufacturing;
      return true;
    })
    .slice(0, 12);
}

export interface SearchResult {
  group: "Customers" | "Accounts" | "Transactions" | "Cards" | "Support Cases";
  id: string;
  title: string;
  subtitle: string;
  to: string;
  params: Record<string, string>;
}

export function globalSearch(
  db: DB,
  q: string,
  allowed: (g: SearchResult["group"]) => boolean,
): SearchResult[] {
  const t = q.trim().toLowerCase();
  if (t.length < 2) return [];
  const has = (...v: (string | null | undefined)[]) => v.some((x) => x?.toLowerCase().includes(t));
  const cname = (id: string) => {
    const c = db.customers.find((x) => x.id === id);
    return c ? fullName(c) : "";
  };
  const out: SearchResult[] = [];
  if (allowed("Customers"))
    db.customers
      .filter((c) => has(fullName(c), c.userId, c.email, c.phone))
      .slice(0, 6)
      .forEach((c) =>
        out.push({
          group: "Customers",
          id: c.id,
          title: fullName(c),
          subtitle: `${c.userId} · ${c.email}`,
          to: "/customers/$customerId",
          params: { customerId: c.id },
        }),
      );
  if (allowed("Accounts"))
    db.accounts
      .filter((a) => has(a.maskedAccountIdentifier, a.id, cname(a.customerId)))
      .slice(0, 5)
      .forEach((a) =>
        out.push({
          group: "Accounts",
          id: a.id,
          title: `${a.accountType} ${a.maskedAccountIdentifier ?? "(pending)"}`,
          subtitle: cname(a.customerId),
          to: "/accounts/$accountId",
          params: { accountId: a.id },
        }),
      );
  if (allowed("Transactions"))
    db.transactions
      .filter((x) => has(x.transactionReference, x.providerReference, x.description))
      .slice(0, 5)
      .forEach((x) =>
        out.push({
          group: "Transactions",
          id: x.id,
          title: x.transactionReference,
          subtitle: `${x.description} · ${cname(x.customerId)}`,
          to: "/transactions/$transactionId",
          params: { transactionId: x.id },
        }),
      );
  if (allowed("Cards"))
    db.cards
      .filter((c) => has(c.last4, c.cardDesign, c.replacementReference, cname(c.customerId)))
      .slice(0, 5)
      .forEach((c) =>
        out.push({
          group: "Cards",
          id: c.id,
          title: `${c.cardDesign} •••• ${c.last4}`,
          subtitle: `${cname(c.customerId)} · ${c.cardStatus}`,
          to: "/cards/$cardId",
          params: { cardId: c.id },
        }),
      );
  if (allowed("Support Cases"))
    db.supportCases
      .filter((s) => has(s.caseReference, s.subject, cname(s.customerId)))
      .slice(0, 5)
      .forEach((s) =>
        out.push({
          group: "Support Cases",
          id: s.id,
          title: `${s.caseReference} · ${s.subject}`,
          subtitle: `${cname(s.customerId)} · ${s.status}`,
          to: "/support/$caseId",
          params: { caseId: s.id },
        }),
      );
  return out;
}

export interface CashbackCustomerRow {
  customerId: string;
  awaiting: number;
  accruing: number;
  paidTotal: number;
  forfeited: number;
  lastPaidAt: string | null;
}
export interface CashbackSummary {
  awaitingTotal: number;
  awaitingEntries: number;
  awaitingCustomers: number;
  awaitingPeriods: string[];
  accruingTotal: number;
  accruingEntries: number;
  paidTotal: number;
  forfeitedTotal: number;
  forfeitedEntries: number;
  earnerCount: number;
  byCustomer: CashbackCustomerRow[];
  lastRun: DB["cashbackPayoutRuns"][number] | null;
}

/** Cashback rollup for the Cashback screen: what is waiting for the
 * month-end payout, what is still accruing this month, and what has
 * been paid, overall and per customer. */
export function cashbackSummary(db: DB): CashbackSummary {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  // Forfeiture (user, 2026-11-29): a closed customer's unpaid cashback
  // belongs to the company. Entries are marked Forfeited at closure;
  // a closed customer's still-open entries (state saved before that)
  // count as forfeited here too, so the customer shows zero awaiting
  // and zero accruing either way.
  const closedIds = new Set(
    db.customers.filter((c) => c.customerStatus === "Closed").map((c) => c.id),
  );
  const isForfeited = (e: DB["cashbackEntries"][number]) =>
    e.status === "Forfeited" ||
    (closedIds.has(e.customerId) && (e.status === "Accrued" || e.status === "Accruing"));
  const accrued = db.cashbackEntries.filter((e) => e.status === "Accrued" && !isForfeited(e));
  const accruing = db.cashbackEntries.filter((e) => e.status === "Accruing" && !isForfeited(e));
  const paid = db.cashbackEntries.filter((e) => e.status === "Paid");
  const forfeited = db.cashbackEntries.filter(isForfeited);
  const byId = new Map<string, CashbackCustomerRow>();
  const row = (cid: string): CashbackCustomerRow => {
    let r = byId.get(cid);
    if (!r) {
      r = {
        customerId: cid,
        awaiting: 0,
        accruing: 0,
        paidTotal: 0,
        forfeited: 0,
        lastPaidAt: null,
      };
      byId.set(cid, r);
    }
    return r;
  };
  for (const e of db.cashbackEntries) {
    const r = row(e.customerId);
    if (isForfeited(e)) r.forfeited = round2(r.forfeited + e.amount);
    else if (e.status === "Accrued") r.awaiting = round2(r.awaiting + e.amount);
    else if (e.status === "Accruing") r.accruing = round2(r.accruing + e.amount);
    else {
      r.paidTotal = round2(r.paidTotal + e.amount);
      if (e.paidAt && (!r.lastPaidAt || e.paidAt > r.lastPaidAt)) r.lastPaidAt = e.paidAt;
    }
  }
  const runs = [...db.cashbackPayoutRuns].sort((a, b) => b.runAt.localeCompare(a.runAt));
  return {
    awaitingTotal: round2(accrued.reduce((s, e) => s + e.amount, 0)),
    awaitingEntries: accrued.length,
    awaitingCustomers: new Set(accrued.map((e) => e.customerId)).size,
    awaitingPeriods: [...new Set(accrued.map((e) => e.period))].sort(),
    accruingTotal: round2(accruing.reduce((s, e) => s + e.amount, 0)),
    accruingEntries: accruing.length,
    forfeitedTotal: round2(forfeited.reduce((s, e) => s + e.amount, 0)),
    forfeitedEntries: forfeited.length,
    paidTotal: round2(paid.reduce((s, e) => s + e.amount, 0)),
    earnerCount: byId.size,
    byCustomer: [...byId.values()].sort(
      (a, b) => b.awaiting + b.accruing - (a.awaiting + a.accruing),
    ),
    lastRun: runs[0] ?? null,
  };
}
