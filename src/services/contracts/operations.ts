// Operations contract: every change an employee can make to customer, banking, card and support records.
// The current implementation is the browser-persisted demo workspace (`src/services/actions.ts`).
// A backend implementation must enforce the same permissions and business rules and record audit events.
//
// Integration conventions (see docs/integration.md for the full guide):
// - Errors: every rejection carries a human-readable `message` (the UI
//   toasts it verbatim). PermissionError maps to 403, RuleError to 422
//   (409 where the conflict is state), and "not found" conditions to
//   404; the demo throws RuleError for not-found too, so split those
//   out when implementing.
// - Money: demo amounts are float dollars for display. The backend
//   MUST store and compute in integer minor units (cents) and convert
//   at the boundary; do not port the float arithmetic.
// - IDs and human references (case SC-, batch, transaction TR-,
//   Interac INT- references) are server-assigned in production. The
//   demo generates them in the browser only because there is no server.
// - Timestamps are UTC ISO 8601 strings everywhere.
// - markNotificationsRead and updatePreferences are self-scoped: they
//   take no permission because an employee can only ever touch their
//   own read-state and preferences. The backend must scope them to the
//   caller the same way.
// - Three methods record events that originate OUTSIDE the admin:
//   simulateIssuanceResult (issuance provider), recordCardActivation
//   (card processor) and recordRenewalAttempt (billing system). In
//   production these are system/webhook events, not employee actions;
//   they exist as methods here so the demo can drive the same state
//   changes. Do not expose them as employee endpoints.
import type {
  CardDesign,
  CaseCategory,
  CaseLink,
  CasePriority,
  CaseStatus,
  Customer,
  DB,
  EmployeePreferences,
  Plan,
  ReplacementReason,
  RestrictionKind,
  Settings,
} from "@/types/models";

export const EDITABLE_FIELDS = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "address",
  "city",
  "province",
  "postalCode",
  "maritalStatus",
  "employmentType",
  "occupation",
  "industry",
  "annualIncome",
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

/** Personal preferences belong to the signed-in employee and are stored
 * per employee; operational settings are organization-wide. */
export type PersonalSettings = EmployeePreferences;
export type OperationalSettings = Settings;

export interface NewSupportCase {
  customerId: string;
  subject: string;
  message: string;
  category: CaseCategory;
  priority: CasePriority;
  links?: CaseLink[];
  assignToMe?: boolean;
}

export interface CasePatch {
  status?: CaseStatus;
  priority?: CasePriority;
  assignedEmployeeId?: string | null;
  resolution?: string;
}

export interface NewReplacement {
  cardId: string;
  design: CardDesign;
  reason: ReplacementReason;
  notes: string;
}

/** Every method rejects with a readable message when the employee lacks permission or a rule blocks it. */
export interface OperationsService {
  // Customers & lifecycle
  updateCustomer(customerId: string, patch: Partial<Pick<Customer, EditableField>>): Promise<void>;
  escalateKyc(customerId: string, reason: string): Promise<void>;
  recordKycDecision(
    customerId: string,
    decision: "Approved" | "Failed",
    reason: string,
  ): Promise<void>;
  requestKycResubmission(customerId: string): Promise<void>;
  requestAccountIssuance(customerId: string): Promise<void>;
  simulateIssuanceResult(customerId: string, success: boolean): Promise<void>;
  completeSetup(customerId: string): Promise<void>;
  // Transactions
  addTransactionNote(transactionId: string, text: string): Promise<void>;
  restrictCustomer(
    customerId: string,
    kind: RestrictionKind,
    reason: string,
    note: string,
  ): Promise<void>;
  liftRestriction(customerId: string, note: string): Promise<void>;
  /** Starts an employee-initiated closure (user, 2026-11-29). Closure
   * is a process, never an instant action: the action is available
   * whether or not the account is restricted, and this only documents the closure (reason and
   * note, with the employee recorded as initiator) and forwards it to
   * Closure Requests as a Pending request. There is deliberately no
   * direct close endpoint: a closure completes only by processing a
   * request through assignClosureRequest, sendClosurePayout and
   * processClosureRequest. */
  createClosureRequest(customerId: string, input: { reason: string; note: string }): Promise<void>;
  /** Step 1 of processing: assigns a closure request to an
   * employee and moves it to In Progress. Pays out nothing. */
  assignClosureRequest(customerId: string, employeeId: string, note: string): Promise<void>;
  /** Step 2 of processing: sends the payout by Interac, on its own,
   * before the closure completes. Always automatic; there is no
   * manual payout. A security answer is always set (2026-12-05): a
   * customer without autodeposit needs it to deposit the payout, and
   * for a customer with autodeposit it is simply unused, so the
   * service requires one rather than checking who has autodeposit.
   * One-time: an already-sent payout is rejected, so the customer can
   * never be paid twice. */
  sendClosurePayout(
    customerId: string,
    input: { payoutEmail: string; securityAnswer: string },
  ): Promise<void>;
  /** Final step of processing a closure request, whether the customer
   * started it in the app or an employee started it in the admin.
   * Completes only once the payout has been sent in step 2, or
   * straight away when nothing is owed (no balance, no accrued
   * interest, no accrued cashback; a zero balance with unpaid cashback
   * still needs its step-2 payout). The closure adopts the step-2
   * payout and never creates a second one. One-time: rejects unless
   * the request is still open. */
  processClosureRequest(customerId: string): Promise<void>;
  /** Cancels an open closure request without closing the account. */
  cancelClosureRequest(customerId: string, note: string): Promise<void>;
  reactivateCustomer(customerId: string, note: string): Promise<void>;
  /** Sends the recipient of a completed RenPay transfer a notice that the
   * sender wants the money back. A notice only: admins cannot cancel,
   * reverse or return a completed transfer, and recording an outcome
   * never moves money. */
  requestTransferReturn(transferId: string, note: string): Promise<void>;
  recordReturnOutcome(
    transferId: string,
    outcome: "Returned" | "Declined" | "No Response",
    note: string,
  ): Promise<void>;
  /** Cancels an Interac transfer that is still pending (not yet accepted).
   * The only admin money action on a transfer; accepted Interac transfers
   * can only be refused or returned by the recipient, never refunded or
   * returned by an admin. */
  cancelInteracTransfer(transferId: string, reason: string): Promise<void>;
  resolveAlfieEvent(eventId: string, note: string): Promise<void>;
  reopenAlfieEvent(eventId: string, note: string): Promise<void>;
  // Support
  createSupportCase(input: NewSupportCase): Promise<{ id: string; ref: string }>;
  updateCase(caseId: string, patch: CasePatch): Promise<void>;
  addCaseNote(caseId: string, text: string): Promise<void>;
  linkCaseRecord(caseId: string, link: CaseLink): Promise<void>;
  // Cards
  lockCard(cardId: string, reason: string): Promise<void>;
  unlockCard(cardId: string, reason: string): Promise<void>;
  /** Records that the customer activated a manufactured card (reported by
   * the card processor in production). Activation completes the card
   * order and retires any card it replaces. There is no delivery step:
   * the manufacturer mails cards directly and delivery is not tracked. */
  recordCardActivation(cardId: string): Promise<void>;
  /** Returns the new replacement card ID. */
  createReplacement(input: NewReplacement): Promise<string>;
  cancelOrder(orderId: string, reason: string): Promise<void>;
  // Subscriptions
  changePlan(customerId: string, to: Plan, note: string): Promise<void>;
  recordRenewalAttempt(customerId: string, success: boolean): Promise<void>;
  downgradeForNonPayment(customerId: string): Promise<void>;
  /** Returns the new card ID. */
  recordCardSelection(customerId: string, design: CardDesign): Promise<string>;
  /** Friday cashback payout: pays every accrued (closed-week)
   * cashback entry into the customer's Smart Spend, one credit per
   * customer, and records the run. Rejects when nothing is accrued,
   * so a payout can never be duplicated. */
  runCashbackPayout(): Promise<void>;
  // Card manufacturing
  createBatch(orderIds: string[]): Promise<{ id: string; ref: string }>;
  removeOrderFromBatch(batchId: string, orderId: string): Promise<void>;
  cancelBatch(batchId: string, note: string): Promise<void>;
  recordPdfExport(batchId: string): Promise<void>;
  markBatchReady(batchId: string): Promise<void>;
  recordBatchSubmission(batchId: string, note: string): Promise<void>;
  // Workspace
  markNotificationsRead(ids: string[]): Promise<void>;
  updatePreferences(patch: Partial<PersonalSettings>): Promise<void>;
  updateOperationalSettings(patch: Partial<OperationalSettings>): Promise<void>;
  /** Demo only: discards local changes and restores the sample dataset. */
  resetDemoData(): Promise<void>;
}

/** DEMO ONLY. Loads and persists the whole operations dataset in the
 * browser. There is no production equivalent: production reads go
 * through the query contract in `contracts/reads.ts` and writes
 * through OperationsService. Do not implement this interface in a
 * backend. */
export interface OperationsRepository {
  load(): Promise<DB>;
  save(db: DB): Promise<void>;
  /** Restores the initial dataset and returns it. */
  reset(): Promise<DB>;
}
