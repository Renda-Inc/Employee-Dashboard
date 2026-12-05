import type { Customer, DB } from "@/types/models";

/** Customer analytics (user, 2026-11-29): the data behind the
 * Analytics page, for Admin and Banking Operations. Everything is
 * computed from the records the admin already holds:
 *
 * - Spend history comes from the card spend ledger (the cashback
 *   entries, which exist for every completed card purchase with the
 *   spend amount and its month). That ledger is what makes monthly
 *   aggregates and month-over-month movement honest: it covers the
 *   current month and the months before it.
 * - Segmentation uses the customer record itself: plan, province,
 *   city, age from date of birth, income band.
 * - Revenue is part actual, part modeled, and says so: plan fees are
 *   the collected Plan Fee transactions; interchange is ESTIMATED at
 *   INTERCHANGE_RATE_PCT of card spend until processor settlement
 *   data replaces it; interest paid and cashback accrued are costs
 *   shown against revenue, not hidden.
 *
 * Periods are anchored to the data (the latest month present in the
 * ledger), never to the wall clock, so a snapshot reads the same
 * whenever it is opened. In production the backend computes the same
 * shapes server-side (see contracts/reads.ts, AnalyticsSummary). */

export const INTERCHANGE_RATE_PCT = 1.5;

export const PROVINCE_NAMES: Record<string, string> = {
  ON: "Ontario",
  QC: "Quebec",
  BC: "British Columbia",
  AB: "Alberta",
  MB: "Manitoba",
  SK: "Saskatchewan",
  NS: "Nova Scotia",
  NB: "New Brunswick",
  NL: "Newfoundland and Labrador",
  PE: "Prince Edward Island",
  YT: "Yukon",
  NT: "Northwest Territories",
  NU: "Nunavut",
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const pctChange = (now: number, before: number): number | null =>
  before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null;

export interface MonthSpend {
  period: string; // yyyy-mm
  label: string; // e.g. "Oct 2026"
  spend: number;
  transactions: number;
  customers: number;
}

export interface SegmentRow {
  key: string;
  customers: number;
  spend: number; // anchor month
  avgSpend: number; // per customer in the segment, anchor month
  sharePct: number; // of anchor-month spend
  growthPct: number | null; // vs previous month
}

export interface Analytics {
  anchorPeriod: string;
  anchorLabel: string;
  monthlySpend: MonthSpend[];
  spendNow: number;
  spendDeltaPct: number | null;
  activeCustomers: number;
  avgSpendPerActiveCustomer: number;
  newCustomersThisMonth: number;
  newCustomersLastMonth: number;
  byPlan: SegmentRow[];
  byProvince: SegmentRow[];
  byAgeBand: SegmentRow[];
  byIncomeBand: SegmentRow[];
  topCities: SegmentRow[];
  topMerchants: { merchant: string; spend: number; transactions: number; sharePct: number }[];
  txnMix: { type: string; count: number; volume: number; sharePct: number }[];
  registrations: { period: string; label: string; count: number }[];
  cumulativeCustomers: { period: string; label: string; total: number }[];
  balancesHeld: number;
  alfie: {
    byMonth: { period: string; label: string; events: number; resolved: number }[];
    total: number;
    open: number;
    resolvedRatePct: number;
    customersTouched: number;
    byWorkflow: { workflow: string; count: number }[];
  };
  retention: {
    closedTotal: number;
    openRequests: number;
    reasons: { reason: string; count: number }[];
  };
  revenue: {
    planFeesCollected: number;
    mrr: number;
    activePlus: number;
    interchangeEst: number;
    interestPaid: number;
    cashbackAccrued: number;
    netModeled: number;
  };
  insights: string[];
}

const monthLabel = (period: string) =>
  new Date(`${period}-02T00:00:00Z`).toLocaleDateString("en-CA", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

const shiftPeriod = (period: string, delta: number) => {
  const d = new Date(`${period}-02T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return d.toISOString().slice(0, 7);
};

const AGE_BANDS = ["18-24", "25-34", "35-44", "45-54", "55+"];
const ageBand = (dob: string, at: Date): string => {
  const birth = new Date(`${dob}T00:00:00Z`);
  let age = at.getUTCFullYear() - birth.getUTCFullYear();
  const m = at.getUTCMonth() - birth.getUTCMonth();
  if (m < 0 || (m === 0 && at.getUTCDate() < birth.getUTCDate())) age--;
  if (age < 25) return "18-24";
  if (age < 35) return "25-34";
  if (age < 45) return "35-44";
  if (age < 55) return "45-54";
  return "55+";
};

const INCOME_BANDS = ["Under $40k", "$40k-$75k", "$75k-$120k", "$120k+"];
const incomeBand = (income: number): string =>
  income < 40000
    ? INCOME_BANDS[0]
    : income < 75000
      ? INCOME_BANDS[1]
      : income < 120000
        ? INCOME_BANDS[2]
        : INCOME_BANDS[3];

export function computeAnalytics(db: DB): Analytics {
  const live = db.customers.filter((c) => c.customerStatus !== "Closed");
  const liveIds = new Set(live.map((c) => c.id));
  // The ledger view is the current customer base: a closed customer's
  // entries are excluded everywhere, so segment spend always sums to
  // the headline totals (audit fix, 2026-11-29).
  const entries = db.cashbackEntries.filter((e) => liveIds.has(e.customerId));
  // Analytics buckets the ledger by the month cashback was EARNED; the
  // entry's own period is its payout Friday (weekly payouts, user
  // 2026-12-05), not a month.
  const entryMonth = (e: DB["cashbackEntries"][number]) => e.earnedAt.slice(0, 7);
  const present = [...new Set(entries.map((e) => entryMonth(e)))].sort();
  const anchorPeriod = present[present.length - 1] ?? new Date().toISOString().slice(0, 7);
  const prevPeriod = shiftPeriod(anchorPeriod, -1);
  const anchorDate = new Date(`${anchorPeriod}-28T00:00:00Z`);
  // The monthly series runs over calendar months ending at the
  // anchor, so month-over-month deltas and segment growth compare
  // the same pair of months everywhere.
  const periods = [shiftPeriod(anchorPeriod, -2), prevPeriod, anchorPeriod];

  const planOf = new Map(db.subscriptions.map((s) => [s.customerId, s.plan] as const));

  // Monthly spend series from the ledger (oldest to newest).
  const monthlySpend: MonthSpend[] = periods.map((period) => {
    const rows = entries.filter((e) => entryMonth(e) === period);
    return {
      period,
      label: monthLabel(period),
      spend: round2(rows.reduce((s, e) => s + e.spendAmount, 0)),
      transactions: rows.length,
      customers: new Set(rows.map((e) => e.customerId)).size,
    };
  });
  const spendNow = monthlySpend[monthlySpend.length - 1]?.spend ?? 0;
  const spendPrev = monthlySpend[monthlySpend.length - 2]?.spend ?? 0;

  // Per-customer spend for a period.
  const spendByCustomer = (period: string) => {
    const map = new Map<string, number>();
    for (const e of entries) {
      if (entryMonth(e) !== period) continue;
      map.set(e.customerId, round2((map.get(e.customerId) ?? 0) + e.spendAmount));
    }
    return map;
  };
  const nowSpend = spendByCustomer(anchorPeriod);
  const prevSpend = spendByCustomer(prevPeriod);

  const segment = (
    keyOf: (c: Customer) => string | null,
    order?: string[],
    limit?: number,
  ): SegmentRow[] => {
    const groups = new Map<string, { customers: number; spend: number; prev: number }>();
    for (const c of live) {
      const key = keyOf(c);
      if (!key) continue;
      const g = groups.get(key) ?? { customers: 0, spend: 0, prev: 0 };
      g.customers += 1;
      g.spend += nowSpend.get(c.id) ?? 0;
      g.prev += prevSpend.get(c.id) ?? 0;
      groups.set(key, g);
    }
    let rows: SegmentRow[] = [...groups.entries()].map(([key, g]) => ({
      key,
      customers: g.customers,
      spend: round2(g.spend),
      avgSpend: g.customers ? round2(g.spend / g.customers) : 0,
      sharePct: spendNow > 0 ? Math.round((g.spend / spendNow) * 1000) / 10 : 0,
      growthPct: pctChange(g.spend, g.prev),
    }));
    rows.sort((a, b) => (order ? order.indexOf(a.key) - order.indexOf(b.key) : b.spend - a.spend));
    if (limit) rows = rows.slice(0, limit);
    return rows;
  };

  const byPlan = segment((c) => planOf.get(c.id) ?? "Everyday", ["Everyday", "Plus"]);
  const byProvince = segment((c) => PROVINCE_NAMES[c.province] ?? c.province);
  const byAgeBand = segment((c) => ageBand(c.dateOfBirth, anchorDate), AGE_BANDS);
  const byIncomeBand = segment((c) => incomeBand(c.annualIncome), INCOME_BANDS);
  const topCities = segment((c) => c.city, undefined, 50);

  // Top merchants in the anchor month, from the same ledger.
  const merchantMap = new Map<string, { spend: number; transactions: number }>();
  for (const e of entries) {
    if (entryMonth(e) !== anchorPeriod) continue;
    const m = merchantMap.get(e.description) ?? { spend: 0, transactions: 0 };
    m.spend += e.spendAmount;
    m.transactions += 1;
    merchantMap.set(e.description, m);
  }
  const topMerchants = [...merchantMap.entries()]
    .map(([merchant, m]) => ({
      merchant,
      spend: round2(m.spend),
      transactions: m.transactions,
      sharePct: spendNow > 0 ? Math.round((m.spend / spendNow) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 50);

  // Transaction mix over the most recent 30 days of transaction data.
  const txnTimes = db.transactions.map((t) => new Date(t.timestamp).getTime());
  const latest = txnTimes.length ? Math.max(...txnTimes) : Date.now();
  const windowStart = latest - 30 * 24 * 3600_000;
  const mixMap = new Map<string, { count: number; volume: number }>();
  let mixTotal = 0;
  for (const t of db.transactions) {
    if (t.status !== "Completed") continue;
    if (new Date(t.timestamp).getTime() < windowStart) continue;
    const m = mixMap.get(t.transactionType) ?? { count: 0, volume: 0 };
    m.count += 1;
    m.volume += t.amount;
    mixTotal += t.amount;
    mixMap.set(t.transactionType, m);
  }
  const txnMix = [...mixMap.entries()]
    .map(([type, m]) => ({
      type,
      count: m.count,
      volume: round2(m.volume),
      sharePct: mixTotal > 0 ? Math.round((m.volume / mixTotal) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.volume - a.volume);

  // New customers by registration month (last 6 months present).
  const regMap = new Map<string, number>();
  for (const c of db.customers) {
    const p = c.registrationDate.slice(0, 7);
    regMap.set(p, (regMap.get(p) ?? 0) + 1);
  }
  const regPeriods = [...regMap.keys()].sort().slice(-6);
  const registrations = regPeriods.map((period) => ({
    period,
    label: monthLabel(period),
    count: regMap.get(period) ?? 0,
  }));
  const newCustomersThisMonth = regMap.get(anchorPeriod) ?? 0;
  const newCustomersLastMonth = regMap.get(prevPeriod) ?? 0;

  // Total customers at each month end (the growth line): everyone
  // registered on or before that month, whatever their status now.
  const cumulativeCustomers = regPeriods.map((period) => ({
    period,
    label: monthLabel(period),
    total: db.customers.filter((c) => c.registrationDate.slice(0, 7) <= period).length,
  }));

  // Money held for customers: live account balances (issued accounts
  // that are not closed).
  const balancesHeld = round2(
    db.accounts
      .filter((x) => x.accountStatus === "Active" || x.accountStatus === "Restricted")
      .reduce((s, x) => s + (x.ledgerBalance ?? x.availableBalance ?? 0), 0),
  );

  // Alfie engagement: the events Alfie raised, by month and workflow,
  // with the resolution rate. This is Alfie's activity on customer
  // accounts, the engagement the admin can see.
  const alfieMap = new Map<string, { events: number; resolved: number }>();
  for (const e of db.alfieEvents) {
    const p = e.timestamp.slice(0, 7);
    const m = alfieMap.get(p) ?? { events: 0, resolved: 0 };
    m.events += 1;
    if (e.status === "Resolved") m.resolved += 1;
    alfieMap.set(p, m);
  }
  const alfieByMonth = [...alfieMap.keys()].sort().map((period) => ({
    period,
    label: monthLabel(period),
    events: alfieMap.get(period)!.events,
    resolved: alfieMap.get(period)!.resolved,
  }));
  const alfieResolved = db.alfieEvents.filter((e) => e.status === "Resolved").length;
  const workflowMap = new Map<string, number>();
  for (const e of db.alfieEvents)
    workflowMap.set(e.workflow, (workflowMap.get(e.workflow) ?? 0) + 1);
  const alfie = {
    byMonth: alfieByMonth,
    total: db.alfieEvents.length,
    open: db.alfieEvents.length - alfieResolved,
    resolvedRatePct: db.alfieEvents.length
      ? Math.round((alfieResolved / db.alfieEvents.length) * 1000) / 10
      : 0,
    customersTouched: new Set(db.alfieEvents.map((e) => e.customerId).filter(Boolean)).size,
    byWorkflow: [...workflowMap.entries()]
      .map(([workflow, count]) => ({ workflow, count }))
      .sort((x, y) => y.count - x.count),
  };

  // Retention: who actually left, and the reasons on their completed
  // closures. Open or cancelled requests are not leavers and do not
  // count toward the reasons (audit fix, 2026-11-29). Legacy closures
  // that predate the request flow carry their reason on the closure
  // record itself; count those too, or the panel shows leavers with
  // no reasons (audit fix, 2026-11-30).
  const reasonMap = new Map<string, number>();
  for (const c of db.customers) {
    if (c.closureRequest?.status === "Processed")
      reasonMap.set(c.closureRequest.reason, (reasonMap.get(c.closureRequest.reason) ?? 0) + 1);
    else if (c.customerStatus === "Closed" && c.closure?.reason)
      reasonMap.set(c.closure.reason, (reasonMap.get(c.closure.reason) ?? 0) + 1);
  }
  const retention = {
    closedTotal: db.customers.filter((c) => c.customerStatus === "Closed").length,
    openRequests: db.customers.filter(
      (c) =>
        c.closureRequest &&
        (c.closureRequest.status === "Pending" || c.closureRequest.status === "In Progress"),
    ).length,
    reasons: [...reasonMap.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((x, y) => y.count - x.count)
      .slice(0, 8),
  };

  // Revenue for the anchor month.
  const inAnchor = (iso: string) => iso.slice(0, 7) === anchorPeriod;
  const planFeesCollected = round2(
    db.transactions
      .filter(
        (t) =>
          t.transactionType === "Plan Fee" && t.status === "Completed" && inAnchor(t.timestamp),
      )
      .reduce((s, t) => s + t.amount, 0),
  );
  const activePlusSubs = db.subscriptions.filter(
    (s) => s.plan === "Plus" && s.subscriptionStatus === "Active",
  );
  const mrr = round2(activePlusSubs.reduce((s, x) => s + x.monthlyPrice, 0));
  const interchangeEst = round2((spendNow * INTERCHANGE_RATE_PCT) / 100);
  const interestPaid = round2(
    db.transactions
      .filter(
        (t) =>
          t.transactionType === "Interest" && t.status === "Completed" && inAnchor(t.timestamp),
      )
      .reduce((s, t) => s + t.amount, 0),
  );
  const cashbackAccrued = round2(
    entries.filter((e) => entryMonth(e) === anchorPeriod).reduce((s, e) => s + e.amount, 0),
  );

  // Computed takeaways for marketing and publishing.
  const insights: string[] = [];
  const plusRow = byPlan.find((r) => r.key === "Plus");
  const everydayRow = byPlan.find((r) => r.key === "Everyday");
  if (plusRow && everydayRow && everydayRow.avgSpend > 0 && plusRow.avgSpend > 0) {
    insights.push(
      `Plus members spend ${Math.round((plusRow.avgSpend / everydayRow.avgSpend) * 10) / 10}x what Everyday members spend per month on average (${fmt(plusRow.avgSpend)} vs ${fmt(everydayRow.avgSpend)}).`,
    );
  }
  const growing = byProvince
    .filter((r) => r.growthPct !== null)
    .sort((a, b) => (b.growthPct ?? 0) - (a.growthPct ?? 0))[0];
  if (growing && growing.growthPct !== null && growing.growthPct > 0) {
    insights.push(
      `${growing.key} is the fastest-growing province for card spend, up ${growing.growthPct}% month over month.`,
    );
  }
  const topCity = topCities[0];
  if (topCity) {
    insights.push(
      `${topCity.key} is the largest city market: ${topCity.customers} customers and ${topCity.sharePct}% of card spend.`,
    );
  }
  if (topMerchants[0]) {
    insights.push(
      `${topMerchants[0].merchant} is the top merchant by spend at ${fmt(topMerchants[0].spend)} (${topMerchants[0].sharePct}% of card spend).`,
    );
  }
  const delta = pctChange(spendNow, spendPrev);
  if (delta !== null) {
    insights.push(
      `Total card spend ${delta >= 0 ? "grew" : "fell"} ${Math.abs(delta)}% month over month to ${fmt(spendNow)}.`,
    );
  }

  return {
    anchorPeriod,
    anchorLabel: monthLabel(anchorPeriod),
    monthlySpend,
    spendNow,
    spendDeltaPct: pctChange(spendNow, spendPrev),
    activeCustomers: live.filter((c) => c.customerStatus === "Active").length,
    // Numerator and denominator are the same population: spend by
    // Active customers only, divided by Active customers (audit fix,
    // 2026-11-29; the first version divided all ledger spend by the
    // active count and overstated the average).
    avgSpendPerActiveCustomer: (() => {
      const actives = live.filter((c) => c.customerStatus === "Active");
      if (!actives.length) return 0;
      const sum = actives.reduce((s, c) => s + (nowSpend.get(c.id) ?? 0), 0);
      return round2(sum / actives.length);
    })(),
    newCustomersThisMonth,
    newCustomersLastMonth,
    byPlan,
    byProvince,
    byAgeBand,
    byIncomeBand,
    topCities,
    topMerchants,
    txnMix,
    registrations,
    cumulativeCustomers,
    balancesHeld,
    alfie,
    retention,
    revenue: {
      planFeesCollected,
      mrr,
      activePlus: activePlusSubs.length,
      interchangeEst,
      interestPaid,
      cashbackAccrued,
      netModeled: round2(planFeesCollected + interchangeEst - interestPaid - cashbackAccrued),
    },
    insights,
  };
}

const fmt = (n: number) =>
  n.toLocaleString("en-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 });

/** Downloadable report: a flat CSV of every figure on the page. */
export function analyticsCsv(a: Analytics): string {
  const rows: string[][] = [
    ["Renda Analytics", a.anchorLabel],
    [],
    ["Metric", "Value"],
    ["Card spend (month)", String(a.spendNow)],
    [
      "Card spend change vs last month (%)",
      a.spendDeltaPct === null ? "" : String(a.spendDeltaPct),
    ],
    ["Active customers", String(a.activeCustomers)],
    ["New customers (month)", String(a.newCustomersThisMonth)],
    ["Customer balances held", String(a.balancesHeld)],
    ["MRR", String(a.revenue.mrr)],
    ["Plan fees collected", String(a.revenue.planFeesCollected)],
    ["Interchange (estimated)", String(a.revenue.interchangeEst)],
    ["Interest paid", String(a.revenue.interestPaid)],
    ["Cashback accrued", String(a.revenue.cashbackAccrued)],
    ["Net revenue (modeled)", String(a.revenue.netModeled)],
    [],
    ["Monthly spend", "Period", "Spend", "Transactions", "Customers"],
    ...a.monthlySpend.map((m) => [
      "",
      m.label,
      String(m.spend),
      String(m.transactions),
      String(m.customers),
    ]),
    [],
    ["Segment", "Name", "Customers", "Spend", "Avg per customer", "Share %", "Growth %"],
    ...[
      ["Plan", a.byPlan],
      ["Province", a.byProvince],
      ["Age band", a.byAgeBand],
      ["Income band", a.byIncomeBand],
      ["City", a.topCities],
    ].flatMap(([dim, rows]) =>
      (rows as SegmentRow[]).map((r) => [
        String(dim),
        r.key,
        String(r.customers),
        String(r.spend),
        String(r.avgSpend),
        String(r.sharePct),
        r.growthPct === null ? "" : String(r.growthPct),
      ]),
    ),
    [],
    ["Top merchants", "Merchant", "Spend", "Transactions", "Share %"],
    ...a.topMerchants.map((m) => [
      "",
      m.merchant,
      String(m.spend),
      String(m.transactions),
      String(m.sharePct),
    ]),
    [],
    ["Transaction mix (30 days)", "Type", "Count", "Volume", "Share %"],
    ...a.txnMix.map((t) => ["", t.type, String(t.count), String(t.volume), String(t.sharePct)]),
    [],
    ["Alfie", "Events total", "Open", "Resolved %", "Customers touched"],
    [
      "",
      String(a.alfie.total),
      String(a.alfie.open),
      String(a.alfie.resolvedRatePct),
      String(a.alfie.customersTouched),
    ],
    [],
    ["Retention", "Customers closed", "Open closure requests"],
    ["", String(a.retention.closedTotal), String(a.retention.openRequests)],
    ...a.retention.reasons.map((r) => ["Closure reason", r.reason, String(r.count)]),
  ];
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.map((r) => r.map(esc).join(",")).join("\n");
}

/** Downloadable report: a self-contained HTML summary that opens in
 * any browser and prints cleanly to PDF. */
export function analyticsReportHtml(a: Analytics, generatedAt: string): string {
  const money = (n: number) => fmt(n);
  const segTable = (title: string, rows: SegmentRow[]) => `
    <h2>${title}</h2>
    <table><thead><tr><th>Segment</th><th>Customers</th><th>Card spend</th><th>Avg per customer</th><th>Share</th><th>Growth</th></tr></thead>
    <tbody>${rows
      .map(
        (r) =>
          `<tr><td>${r.key}</td><td>${r.customers}</td><td>${money(r.spend)}</td><td>${money(r.avgSpend)}</td><td>${r.sharePct}%</td><td>${r.growthPct === null ? "-" : `${r.growthPct}%`}</td></tr>`,
      )
      .join("")}</tbody></table>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Renda Analytics, ${a.anchorLabel}</title>
<style>
  body { font-family: -apple-system, "Segoe UI", Roboto, sans-serif; color: #16181d; margin: 40px auto; max-width: 880px; padding: 0 20px; }
  h1 { font-size: 24px; margin-bottom: 2px; } h2 { font-size: 16px; margin-top: 28px; }
  .sub { color: #5b6068; font-size: 13px; }
  .kpis { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 18px; }
  .kpi { border: 1px solid #e3e4e6; border-radius: 10px; padding: 12px 16px; min-width: 160px; }
  .kpi .v { font-size: 20px; font-weight: 600; } .kpi .l { color: #5b6068; font-size: 12px; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th, td { border-bottom: 1px solid #e3e4e6; padding: 6px 8px; text-align: left; }
  td:not(:first-child), th:not(:first-child) { text-align: right; }
  li { margin: 4px 0; font-size: 14px; }
  .foot { color: #5b6068; font-size: 12px; margin-top: 32px; }
</style></head><body>
<h1>Renda Analytics</h1>
<div class="sub">${a.anchorLabel} · Generated ${generatedAt} · Confidential, internal use</div>
<div class="kpis">
  <div class="kpi"><div class="v">${money(a.spendNow)}</div><div class="l">Card spend (${a.spendDeltaPct === null ? "no prior month" : `${a.spendDeltaPct}% vs last month`})</div></div>
  <div class="kpi"><div class="v">${a.activeCustomers}</div><div class="l">Active customers (${a.newCustomersThisMonth} new)</div></div>
  <div class="kpi"><div class="v">${money(a.balancesHeld)}</div><div class="l">Customer balances held</div></div>
  <div class="kpi"><div class="v">${money(a.revenue.mrr)}</div><div class="l">MRR (${a.revenue.activePlus} Plus members)</div></div>
  <div class="kpi"><div class="v">${money(a.revenue.netModeled)}</div><div class="l">Net revenue, modeled</div></div>
</div>
<h2>Highlights</h2>
<ul>${a.insights.map((i) => `<li>${i}</li>`).join("")}</ul>
${segTable("Segmentation by plan", a.byPlan)}
${segTable("Segmentation by province", a.byProvince)}
${segTable("Segmentation by age band", a.byAgeBand)}
${segTable("Segmentation by income band", a.byIncomeBand)}
<h2>Revenue, ${a.anchorLabel}</h2>
<table><tbody>
<tr><td>Plan fees collected</td><td>${money(a.revenue.planFeesCollected)}</td></tr>
<tr><td>Interchange (estimated at ${INTERCHANGE_RATE_PCT}% of card spend)</td><td>${money(a.revenue.interchangeEst)}</td></tr>
<tr><td>Interest paid to customers</td><td>-${money(a.revenue.interestPaid)}</td></tr>
<tr><td>Cashback accrued</td><td>-${money(a.revenue.cashbackAccrued)}</td></tr>
<tr><td><strong>Net revenue (modeled)</strong></td><td><strong>${money(a.revenue.netModeled)}</strong></td></tr>
</tbody></table>
<h2>Alfie engagement</h2>
<p style="font-size:14px">${a.alfie.total} events, ${a.alfie.open} open, ${a.alfie.resolvedRatePct}% resolved, across ${a.alfie.customersTouched} customers.</p>
<h2>Retention</h2>
<p style="font-size:14px">${a.retention.closedTotal} customers closed to date, ${a.retention.openRequests} closure requests open. Top reasons: ${a.retention.reasons.map((r) => `${r.reason} (${r.count})`).join(", ") || "none recorded"}.</p>
<p class="foot">Spend history is the card spend ledger. Interchange is estimated until processor settlement data replaces it. Figures are computed from Renda Admin records at generation time.</p>
</body></html>`;
}
