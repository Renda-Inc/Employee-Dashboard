import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Download,
  FileText,
  Gauge,
  PiggyBank,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Users,
} from "lucide-react";
import { NoAccess, PageHeader, usePermission } from "@/components/common";
import { useDB } from "@/services/store";
import { Button } from "@/components/ui/button";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { fmtMoney } from "@/lib/format";
import {
  analyticsCsv,
  analyticsReportHtml,
  computeAnalytics,
  INTERCHANGE_RATE_PCT,
  type SegmentRow,
} from "@/services/analytics";

export const Route = createFileRoute("/_authenticated/analytics")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { title: "Analytics | Renda Admin" },
      { name: "description", content: "Customer insight, segmentation, spend and revenue." },
      { property: "og:title", content: "Analytics | Renda Admin" },
      { property: "og:description", content: "Customer insight, segmentation, spend and revenue." },
    ],
  }),
  component: Analytics,
});

const CHART_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

const spendConfig = {
  spend: { label: "Card spend", color: "var(--chart-1)" },
} satisfies ChartConfig;
const growthConfig = {
  count: { label: "New customers", color: "var(--chart-2)" },
} satisfies ChartConfig;
const mixConfig = {
  volume: { label: "Volume" },
} satisfies ChartConfig;
const totalConfig = {
  total: { label: "Total customers", color: "var(--chart-3)" },
} satisfies ChartConfig;
const txnConfig = {
  transactions: { label: "Transactions", color: "var(--chart-4)" },
} satisfies ChartConfig;
const alfieConfig = {
  events: { label: "Alfie events", color: "var(--chart-5)" },
  resolved: { label: "Resolved", color: "var(--chart-2)" },
} satisfies ChartConfig;

const PAGE_SIZE = 10;

function Pager({
  page,
  pages,
  onChange,
}: {
  page: number;
  pages: number;
  onChange: (p: number) => void;
}) {
  if (pages <= 1) return null;
  return (
    <div className="mt-3 flex items-center justify-end gap-2">
      <span className="text-[12px] text-muted-foreground">
        Page {page + 1} of {pages}
      </span>
      <Button
        variant="outline"
        size="icon"
        className="size-7"
        disabled={page === 0}
        onClick={() => onChange(page - 1)}
        aria-label="Previous page"
      >
        <ChevronLeft className="size-4" />
      </Button>
      <Button
        variant="outline"
        size="icon"
        className="size-7"
        disabled={page >= pages - 1}
        onClick={() => onChange(page + 1)}
        aria-label="Next page"
      >
        <ChevronRight className="size-4" />
      </Button>
    </div>
  );
}

function download(filename: string, content: string, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function Delta({ pct, invert = false }: { pct: number | null; invert?: boolean }) {
  if (pct === null)
    return <span className="text-[13px] text-muted-foreground">no prior month</span>;
  const good = invert ? pct < 0 : pct >= 0;
  const Icon = pct >= 0 ? TrendingUp : TrendingDown;
  return (
    <span
      className={`inline-flex items-center gap-1 text-[13px] font-medium ${good ? "text-success" : "text-destructive"}`}
    >
      <Icon className="size-3.5" />
      {Math.abs(pct)}% vs last month
    </span>
  );
}

function Kpi({
  label,
  value,
  icon: Icon,
  children,
}: {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string }>;
  children?: React.ReactNode;
}) {
  // Same tile treatment as Overview and Cashback (UI audit fix,
  // 2026-11-29): px-5 py-5, 14px label with icon, 32px value, 13px note.
  return (
    <div className="panel px-5 py-5">
      <div className="flex items-center justify-between gap-2 text-[14px] text-muted-foreground">
        <span>{label}</span>
        <Icon className="size-4 shrink-0" />
      </div>
      <div className="mt-1 text-[32px] font-semibold tabular tracking-normal">{value}</div>
      {children && <div className="mt-2 text-[13px] text-muted-foreground">{children}</div>}
    </div>
  );
}

function SectionTitle({ children, note }: { children: string; note?: string }) {
  return (
    <div className="mb-3 mt-8 flex flex-wrap items-baseline gap-x-3">
      <h2 className="text-[17px] font-semibold">{children}</h2>
      {note && <span className="text-[12px] text-muted-foreground">{note}</span>}
    </div>
  );
}

function SegmentTable({ rows, firstCol }: { rows: SegmentRow[]; firstCol: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="py-2 pr-3 font-medium">{firstCol}</th>
            <th className="py-2 pr-3 text-right font-medium">Customers</th>
            <th className="py-2 pr-3 text-right font-medium">Card spend</th>
            <th className="py-2 pr-3 text-right font-medium">Avg per customer</th>
            <th className="py-2 pr-3 text-right font-medium">Share</th>
            <th className="py-2 text-right font-medium">Growth</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td className="py-2 text-muted-foreground" colSpan={6}>
                No data for this period.
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={r.key} className="border-b last:border-0">
              <td className="py-2 pr-3 font-medium">{r.key}</td>
              <td className="py-2 pr-3 text-right tabular">{r.customers}</td>
              <td className="py-2 pr-3 text-right tabular">{fmtMoney(r.spend)}</td>
              <td className="py-2 pr-3 text-right tabular">{fmtMoney(r.avgSpend)}</td>
              <td className="py-2 pr-3 text-right tabular">{r.sharePct}%</td>
              <td className="py-2 text-right">
                {r.growthPct === null ? (
                  <span className="text-muted-foreground">-</span>
                ) : (
                  <span className={r.growthPct >= 0 ? "text-success" : "text-destructive"}>
                    {r.growthPct >= 0 ? "+" : ""}
                    {r.growthPct}%
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Analytics() {
  const db = useDB();
  const allowed = usePermission("analytics.view");
  const a = useMemo(() => computeAnalytics(db), [db]);
  const [cityPage, setCityPage] = useState(0);
  const [merchantPage, setMerchantPage] = useState(0);
  if (!allowed) return <NoAccess what="analytics" />;

  const cityPages = Math.max(1, Math.ceil(a.topCities.length / PAGE_SIZE));
  const merchantPages = Math.max(1, Math.ceil(a.topMerchants.length / PAGE_SIZE));
  // Clamp the held page if the list shrank underneath it.
  const cityPageNow = Math.min(cityPage, cityPages - 1);
  const merchantPageNow = Math.min(merchantPage, merchantPages - 1);
  const citiesShown = a.topCities.slice(cityPageNow * PAGE_SIZE, (cityPageNow + 1) * PAGE_SIZE);
  const merchantsShown = a.topMerchants.slice(
    merchantPageNow * PAGE_SIZE,
    (merchantPageNow + 1) * PAGE_SIZE,
  );

  const revenueRows = [
    { label: "Plan fees collected", value: a.revenue.planFeesCollected, cost: false },
    {
      label: `Interchange (est. ${INTERCHANGE_RATE_PCT}% of card spend)`,
      value: a.revenue.interchangeEst,
      cost: false,
    },
    { label: "Interest paid to customers", value: -a.revenue.interestPaid, cost: true },
    { label: "Cashback accrued", value: -a.revenue.cashbackAccrued, cost: true },
  ];
  const maxRevenue = Math.max(...revenueRows.map((r) => Math.abs(r.value)), 1);

  return (
    <div>
      <PageHeader
        title="Analytics"
        subtitle={`Customer insight, segmentation, spend and revenue for ${a.anchorLabel}. Spend history is the card spend ledger; interchange is estimated until processor settlement data replaces it.`}
        actions={
          <>
            <Button
              variant="outline"
              onClick={() =>
                download(`renda-analytics-${a.anchorPeriod}.csv`, analyticsCsv(a), "text/csv")
              }
            >
              <Download className="size-4" /> Download CSV
            </Button>
            <Button
              onClick={() =>
                download(
                  `renda-analytics-${a.anchorPeriod}.html`,
                  analyticsReportHtml(a, new Date().toLocaleDateString("en-CA")),
                  "text/html",
                )
              }
            >
              <FileText className="size-4" /> Generate report
            </Button>
          </>
        }
      />

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <Kpi label={`Card spend, ${a.anchorLabel}`} value={fmtMoney(a.spendNow)} icon={CreditCard}>
          <Delta pct={a.spendDeltaPct} />
        </Kpi>
        <Kpi label="Active customers" value={String(a.activeCustomers)} icon={Users}>
          {a.newCustomersThisMonth} new in {a.anchorLabel} ({a.newCustomersLastMonth} last month)
        </Kpi>
        <Kpi
          label="Avg monthly spend per customer"
          value={fmtMoney(a.avgSpendPerActiveCustomer)}
          icon={Gauge}
        >
          across active customers
        </Kpi>
        <Kpi label="Customer balances held" value={fmtMoney(a.balancesHeld)} icon={PiggyBank}>
          across live Smart Spend and Sense Save accounts
        </Kpi>
        <Kpi
          label="Revenue, net (modeled)"
          value={fmtMoney(a.revenue.netModeled)}
          icon={TrendingUp}
        >
          MRR {fmtMoney(a.revenue.mrr)} from {a.revenue.activePlus} Plus members
        </Kpi>
        <Kpi label="Alfie events" value={String(a.alfie.total)} icon={Sparkles}>
          {a.alfie.resolvedRatePct}% resolved · {a.alfie.customersTouched} customers touched ·{" "}
          {a.alfie.open} open
        </Kpi>
      </div>

      {a.insights.length > 0 && (
        <>
          <SectionTitle note="computed from the data, ready to quote in reports and campaigns">
            Highlights
          </SectionTitle>
          <div className="panel px-6 py-5">
            <ul className="list-disc space-y-1.5 pl-5 text-[14px]">
              {a.insights.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </>
      )}

      <SectionTitle>Monthly card spend</SectionTitle>
      <div className="grid gap-3 xl:grid-cols-2">
        <div className="panel px-6 py-5">
          <div className="mb-2 text-[13px] font-medium">Spend by month</div>
          <ChartContainer config={spendConfig} className="h-[210px] w-full">
            <BarChart data={a.monthlySpend}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={70}
                tickFormatter={(v: number) => fmtMoney(v)}
              />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Bar dataKey="spend" fill="var(--color-spend)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ChartContainer>
        </div>
        <div className="panel px-6 py-5">
          <div className="mb-2 text-[13px] font-medium">New customers by month</div>
          <ChartContainer config={growthConfig} className="h-[210px] w-full">
            <BarChart data={a.registrations}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis tickLine={false} axisLine={false} width={30} allowDecimals={false} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Bar dataKey="count" fill="var(--color-count)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ChartContainer>
        </div>
      </div>

      <SectionTitle note="direction of travel across the months on record">Trends</SectionTitle>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <div className="panel px-6 py-5">
          <div className="mb-2 text-[13px] font-medium">Card spend</div>
          <ChartContainer config={spendConfig} className="h-[150px] w-full">
            <LineChart data={a.monthlySpend}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis hide />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Line
                type="monotone"
                dataKey="spend"
                stroke="var(--color-spend)"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ChartContainer>
        </div>
        <div className="panel px-6 py-5">
          <div className="mb-2 text-[13px] font-medium">Total customers</div>
          <ChartContainer config={totalConfig} className="h-[150px] w-full">
            <LineChart data={a.cumulativeCustomers}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis hide domain={["dataMin - 2", "dataMax + 2"]} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Line
                type="monotone"
                dataKey="total"
                stroke="var(--color-total)"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ChartContainer>
        </div>
        <div className="panel px-6 py-5">
          <div className="mb-2 text-[13px] font-medium">Card transactions per month</div>
          <ChartContainer config={txnConfig} className="h-[150px] w-full">
            <LineChart data={a.monthlySpend}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis hide />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Line
                type="monotone"
                dataKey="transactions"
                stroke="var(--color-transactions)"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ChartContainer>
        </div>
        <div className="panel px-6 py-5">
          <div className="mb-2 text-[13px] font-medium">Alfie events and resolutions</div>
          <ChartContainer config={alfieConfig} className="h-[150px] w-full">
            <LineChart data={a.alfie.byMonth}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis hide />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Line
                type="monotone"
                dataKey="events"
                stroke="var(--color-events)"
                strokeWidth={2}
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="resolved"
                stroke="var(--color-resolved)"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ChartContainer>
        </div>
      </div>

      <SectionTitle note={`segments for ${a.anchorLabel}, growth vs the month before`}>
        Customer segmentation
      </SectionTitle>
      <div className="grid gap-3 xl:grid-cols-2">
        <div className="panel px-6 py-5">
          <div className="mb-2 text-[13px] font-medium">Spend by province</div>
          <ChartContainer config={spendConfig} className="h-[210px] w-full">
            <BarChart data={a.byProvince} layout="vertical">
              <CartesianGrid horizontal={false} />
              <XAxis
                type="number"
                tickFormatter={(v: number) => fmtMoney(v)}
                tickLine={false}
                axisLine={false}
              />
              <YAxis type="category" dataKey="key" tickLine={false} axisLine={false} width={110} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Bar dataKey="spend" fill="var(--color-spend)" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ChartContainer>
          <SegmentTable rows={a.byProvince} firstCol="Province" />
        </div>
        <div className="space-y-3">
          <div className="panel px-6 py-5">
            <div className="mb-2 text-[13px] font-medium">By plan</div>
            <SegmentTable rows={a.byPlan} firstCol="Plan" />
          </div>
          <div className="panel px-6 py-5">
            <div className="mb-2 text-[13px] font-medium">By age band</div>
            <SegmentTable rows={a.byAgeBand} firstCol="Age" />
          </div>
          <div className="panel px-6 py-5">
            <div className="mb-2 text-[13px] font-medium">By income band</div>
            <SegmentTable rows={a.byIncomeBand} firstCol="Annual income" />
          </div>
        </div>
      </div>

      <div className="grid gap-3 xl:grid-cols-2">
        <div>
          <SectionTitle>Top cities</SectionTitle>
          <div className="panel px-6 py-5">
            <SegmentTable rows={citiesShown} firstCol="City" />
            <Pager page={cityPageNow} pages={cityPages} onChange={setCityPage} />
          </div>
        </div>
        <div>
          <SectionTitle>Top merchants</SectionTitle>
          <div className="panel px-6 py-5">
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Merchant</th>
                    <th className="py-2 pr-3 text-right font-medium">Spend</th>
                    <th className="py-2 pr-3 text-right font-medium">Transactions</th>
                    <th className="py-2 text-right font-medium">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {merchantsShown.map((m) => (
                    <tr key={m.merchant} className="border-b last:border-0">
                      <td className="py-2 pr-3 font-medium">{m.merchant}</td>
                      <td className="py-2 pr-3 text-right tabular">{fmtMoney(m.spend)}</td>
                      <td className="py-2 pr-3 text-right tabular">{m.transactions}</td>
                      <td className="py-2 text-right tabular">{m.sharePct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={merchantPageNow} pages={merchantPages} onChange={setMerchantPage} />
          </div>
        </div>
      </div>

      <div className="grid gap-3 xl:grid-cols-2">
        <div>
          <SectionTitle note="what Alfie worked on, and how much of it landed">
            Alfie engagement
          </SectionTitle>
          <div className="panel px-6 py-5">
            <div className="mb-3 flex flex-wrap gap-x-8 gap-y-2 text-[13px]">
              <span>
                <span className="font-semibold tabular">{a.alfie.total}</span> events
              </span>
              <span>
                <span className="font-semibold tabular">{a.alfie.resolvedRatePct}%</span> resolved
              </span>
              <span>
                <span className="font-semibold tabular">{a.alfie.open}</span> open
              </span>
              <span>
                <span className="font-semibold tabular">{a.alfie.customersTouched}</span> customers
                touched
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Workflow</th>
                    <th className="py-2 text-right font-medium">Events</th>
                  </tr>
                </thead>
                <tbody>
                  {a.alfie.byWorkflow.length === 0 && (
                    <tr>
                      <td className="py-2 text-muted-foreground" colSpan={2}>
                        No Alfie events on record.
                      </td>
                    </tr>
                  )}
                  {a.alfie.byWorkflow.map((w) => (
                    <tr key={w.workflow} className="border-b last:border-0">
                      <td className="py-2 pr-3 font-medium">{w.workflow}</td>
                      <td className="py-2 text-right tabular">{w.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        <div>
          <SectionTitle note="who left, and the reasons on their completed closures">
            Retention
          </SectionTitle>
          <div className="panel px-6 py-5">
            <div className="mb-3 flex flex-wrap gap-x-8 gap-y-2 text-[13px]">
              <span>
                <span className="font-semibold tabular">{a.retention.closedTotal}</span> customers
                closed
              </span>
              <span>
                <span className="font-semibold tabular">{a.retention.openRequests}</span> closure
                requests open
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Closure reason</th>
                    <th className="py-2 text-right font-medium">Closures</th>
                  </tr>
                </thead>
                <tbody>
                  {a.retention.reasons.map((r) => (
                    <tr key={r.reason} className="border-b last:border-0">
                      <td className="py-2 pr-3 font-medium">{r.reason}</td>
                      <td className="py-2 text-right tabular">{r.count}</td>
                    </tr>
                  ))}
                  {a.retention.reasons.length === 0 && (
                    <tr>
                      <td className="py-2 text-muted-foreground" colSpan={2}>
                        No completed closures on record.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <SectionTitle note="completed transactions, last 30 days of activity">
        Transaction mix
      </SectionTitle>
      <div className="panel px-6 py-5">
        {a.txnMix.length === 0 && (
          <p className="text-[13px] text-muted-foreground">
            No completed transactions in the last 30 days of activity.
          </p>
        )}
        <div className="grid items-center gap-6 md:grid-cols-2">
          <ChartContainer config={mixConfig} className="mx-auto h-[220px] w-full max-w-[320px]">
            <PieChart>
              <ChartTooltip content={<ChartTooltipContent />} />
              <Pie
                data={a.txnMix}
                dataKey="volume"
                nameKey="type"
                innerRadius={55}
                outerRadius={85}
              >
                {a.txnMix.map((row, i) => (
                  <Cell key={row.type} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                ))}
              </Pie>
            </PieChart>
          </ChartContainer>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Type</th>
                  <th className="py-2 pr-3 text-right font-medium">Count</th>
                  <th className="py-2 pr-3 text-right font-medium">Volume</th>
                  <th className="py-2 text-right font-medium">Share</th>
                </tr>
              </thead>
              <tbody>
                {a.txnMix.map((row, i) => (
                  <tr key={row.type} className="border-b last:border-0">
                    <td className="py-2 pr-3 font-medium">
                      <span
                        className="mr-2 inline-block size-2.5 rounded-sm align-middle"
                        style={{ background: CHART_COLORS[i % CHART_COLORS.length] }}
                      />
                      {row.type}
                    </td>
                    <td className="py-2 pr-3 text-right tabular">{row.count}</td>
                    <td className="py-2 pr-3 text-right tabular">{fmtMoney(row.volume)}</td>
                    <td className="py-2 text-right tabular">{row.sharePct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <SectionTitle note={`${a.anchorLabel}; interchange is an estimate, the rest is actual`}>
        Revenue
      </SectionTitle>
      <div className="panel mb-10 px-5 py-4">
        <div className="space-y-3">
          {revenueRows.map((r) => (
            <div key={r.label} className="flex items-center gap-3 sm:gap-4">
              <div className="w-36 shrink-0 text-[13px] sm:w-64">{r.label}</div>
              <div className="h-2.5 min-w-8 flex-1 rounded bg-secondary">
                <div
                  className={`h-2.5 rounded ${r.cost ? "bg-destructive" : "bg-success"}`}
                  style={{ width: `${Math.max(2, (Math.abs(r.value) / maxRevenue) * 100)}%` }}
                />
              </div>
              <div className="w-24 shrink-0 text-right text-[13px] font-medium tabular sm:w-28">
                {r.value < 0 ? `-${fmtMoney(-r.value)}` : fmtMoney(r.value)}
              </div>
            </div>
          ))}
          <div className="flex items-center justify-between border-t pt-3">
            <div className="text-[13px] font-semibold">Net revenue (modeled)</div>
            <div className="text-[15px] font-semibold tabular">
              {fmtMoney(a.revenue.netModeled)}
            </div>
          </div>
          <p className="text-[12px] text-muted-foreground">
            Plan fees are the membership fees actually collected in the month. Interchange is
            estimated at {INTERCHANGE_RATE_PCT}% of card spend until processor settlement reports
            replace the estimate. Interest paid and cashback are shown as costs of the month, not
            netted away silently.
          </p>
        </div>
      </div>
    </div>
  );
}
