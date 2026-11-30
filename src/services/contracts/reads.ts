// Read/query contract for operations data (backend integration target).
//
// Today every page reads from a synchronous whole-dataset snapshot in
// the browser (`useDB` in `src/services/store.ts`, computations in
// `src/services/selectors.ts`). That is the demo's biggest gap from
// production: reads have no contract and no server-side permission
// enforcement. This file is the contract the backend implements FIRST,
// before the write endpoints in `contracts/operations.ts` can be
// swapped in: one query per screen need, each enforcing its view
// permission on the server, each list paginated.
//
// The selectors in `src/services/selectors.ts` are the behavioural
// spec for the computed queries (attention queue rules, cashback
// summary, search): same inputs, same outputs, computed server-side.
// Money follows the convention in `contracts/operations.ts`: integer
// minor units on the wire in production, never float dollars.
// Timestamps are UTC ISO 8601. List endpoints take a limit and an
// opaque cursor and return the page plus the total count.
import type {
  Account,
  ActivityEvent,
  AlfieEvent,
  AuditEvent,
  Card,
  CardOrder,
  CashbackEntry,
  Customer,
  ManufacturingBatch,
  Subscription,
  SupportCase,
  Transaction,
  Transfer,
} from "@/types/models";
import type { CashbackSummary, QueueItem } from "../selectors";

export interface Page<T> {
  items: T[];
  total: number;
  nextCursor: string | null;
}

export interface ListQuery {
  limit?: number;
  cursor?: string;
  search?: string;
}

/** One attention-queue entry: exactly the `QueueItem` shape the
 * selectors compute today. Its `perm` field names the permission
 * needed to open the target; the server must ALSO filter by the
 * caller's permissions rather than trusting the client to hide
 * items. */
export type AttentionItem = QueueItem;

/** The Overview dashboard's aggregates, replacing the client-side
 * counts in `src/routes/_authenticated/index.tsx`. Each field group
 * is only included when the caller holds the matching view
 * permission (the client filters its tiles the same way today).
 * Exception (user, 2026-11-29): the company-wide totals inside
 * `customers` (total, active, byLifecycleStage) and `subscriptions`
 * (activePlus) are company information, gated on `dashboard.company`
 * (Admin and Banking Operations), not on the area view permissions;
 * the server omits them for everyone else. The workload counts
 * (onboardingInProgress, kyc, support, cards) follow their area
 * permissions as usual. */
export interface DashboardSummary {
  customers?: {
    total: number;
    active: number;
    onboardingInProgress: number;
    byLifecycleStage: { label: string; count: number }[];
  };
  kyc?: { pending: number; underReview: number };
  subscriptions?: { activePlus: number; awaitingCardSelection: number };
  support?: { open: number; escalated: number };
  cards?: { ordersByStage: { label: string; count: number }[] };
  recentActivity: ActivityEvent[];
}

export interface SearchResults {
  customers: Customer[];
  transactions: Transaction[];
  transfers: Transfer[];
  cards: Card[];
  supportCases: SupportCase[];
}

export interface OperationsQueries {
  /** customers.view */
  listCustomers(q: ListQuery & { status?: string }): Promise<Page<Customer>>;
  /** customers.view */
  getCustomer(customerId: string): Promise<Customer>;
  /** accounts.view */
  listAccounts(q: ListQuery & { customerId?: string }): Promise<Page<Account>>;
  /** transactions.view */
  listTransactions(
    q: ListQuery & { customerId?: string; type?: string; status?: string },
  ): Promise<Page<Transaction>>;
  /** transactions.view */
  listTransfers(q: ListQuery & { customerId?: string; status?: string }): Promise<Page<Transfer>>;
  /** cards.view */
  listCards(q: ListQuery & { customerId?: string }): Promise<Page<Card>>;
  /** cards.view */
  listCardOrders(q: ListQuery & { status?: string }): Promise<Page<CardOrder>>;
  /** cards.view */
  listManufacturingBatches(q: ListQuery): Promise<Page<ManufacturingBatch>>;
  /** support.view */
  listSupportCases(q: ListQuery & { status?: string }): Promise<Page<SupportCase>>;
  /** customers.view (processing itself takes customers.lifecycle) */
  listClosureRequests(q: ListQuery): Promise<Page<Customer>>;
  /** subscriptions.view */
  listSubscriptions(q: ListQuery & { customerId?: string }): Promise<Page<Subscription>>;
  /** audit.view */
  listAuditEntries(q: ListQuery & { customerId?: string }): Promise<Page<AuditEvent>>;
  /** alfie.view */
  listAlfieEvents(q: ListQuery): Promise<Page<AlfieEvent>>;
  /** transactions.view */
  getCashbackSummary(): Promise<CashbackSummary>;
  /** transactions.view */
  listCashbackEntries(
    q: ListQuery & { customerId?: string; status?: string },
  ): Promise<Page<CashbackEntry>>;
  /** The dashboard aggregates; per-section permissions as documented
   * on DashboardSummary. */
  getDashboardSummary(): Promise<DashboardSummary>;
  /** Attention items for the caller's role, already filtered by the
   * caller's permissions server-side. Rules (14-day card activation
   * follow-up, 2-day setup follow-up, billing downgrade due, and the
   * rest) are specified by `attentionQueue` in selectors.ts. */
  listAttentionItems(): Promise<AttentionItem[]>;
  /** Global search across entities; each group is only returned when
   * the caller holds that area's view permission. */
  search(query: string): Promise<SearchResults>;
}
