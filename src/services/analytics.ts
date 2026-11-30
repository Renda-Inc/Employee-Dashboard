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
  const entries = db.cashbackEntries;
  const periods = [...new Set(entries.map((e) => e.period))].sort();
  const anchorPeriod = periods[periods.length - 1] ?? new Date().toISOString().slice(0, 7);
  const prevPeriod = shiftPeriod(anchorPeriod, -1);
  const anchorDate = new Date(`${anchorPeriod}-28T00:00:00Z`);

  const planOf = new Map(db.subscriptions.map((s) => [s.customerId, s.plan] as const));
  const live = db.customers.filter((c) => c.customerStatus !== "Closed");

  // Monthly spend series from the ledger (oldest to newest).
  const monthlySpend: MonthSpend[] = periods.map((period) => {
    const rows = entries.filter((e) => e.period === period);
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
      if (e.period !== period) continue;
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
  const topCities = segment((c) => c.city, undefined, 5);

  // Top merchants in the anchor month, from the same ledger.
  const merchantMap = new Map<string, { spend: number; transactions: number }>();
  for (const e of entries) {
    if (e.period !== anchorPeriod) continue;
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
    .slice(0, 8);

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
    entries.filter((e) => e.period === anchorPeriod).reduce((s, e) => s + e.amount, 0),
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
