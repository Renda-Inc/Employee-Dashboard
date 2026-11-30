import { useMemo } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, XAxis, YAxis } from "recharts";
import { TrendingDown, TrendingUp } from "lucide-react";
import { NoAccess, PageHeader, usePermission } from "@/components/common";
import { useDB } from "@/services/store";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { fmtMoney } from "@/lib/format";
import { computeAnalytics, INTERCHANGE_RATE_PCT, type SegmentRow } from "@/services/analytics";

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

function Delta({ pct, invert = false }: { pct: number | null; invert?: boolean }) {
  if (pct === null)
    return <span className="text-[12px] text-muted-foreground">no prior month</span>;
  const good = invert ? pct < 0 : pct >= 0;
  const Icon = pct >= 0 ? TrendingUp : TrendingDown;
  return (
    <span
      className={`inline-flex items-center gap-1 text-[12px] font-medium ${good ? "text-emerald-600" : "text-red-600"}`}
    >
      <Icon className="size-3.5" />
      {Math.abs(pct)}% vs last month
    </span>
  );
}

function Kpi({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="panel px-5 py-4">
      <div className="text-[13px] text-muted-foreground">{label}</div>
      <div className="mt-1 text-[22px] font-semibold tabular">{value}</div>
      {children && <div className="mt-1">{children}</div>}
    </div>
  );
}

function SectionTitle({ children, note }: { children: string; note?: string }) {
  return (
    <div className="mb-3 mt-8 flex flex-wrap items-baseline gap-x-3">
      <h2 className="text-[15px] font-semibold">{children}</h2>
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
                  <span className={r.growthPct >= 0 ? "text-emerald-600" : "text-red-600"}>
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
  if (!allowed) return <NoAccess what="analytics" />;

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
      />

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <Kpi label={`Card spend, ${a.anchorLabel}`} value={fmtMoney(a.spendNow)}>
          <Delta pct={a.spendDeltaPct} />
        </Kpi>
        <Kpi label="Active customers" value={String(a.activeCustomers)}>
          <span className="text-[12px] text-muted-foreground">
            {a.newCustomersThisMonth} new in {a.anchorLabel} ({a.newCustomersLastMonth} last month)
          </span>
        </Kpi>
        <Kpi
          label="Avg monthly spend per customer"
          value={fmtMoney(a.activeCustomers ? a.spendNow / a.activeCustomers : 0)}
        >
          <span className="text-[12px] text-muted-foreground">across active customers</span>
        </Kpi>
        <Kpi label="Revenue, net (modeled)" value={fmtMoney(a.revenue.netModeled)}>
          <span className="text-[12px] text-muted-foreground">
            MRR {fmtMoney(a.revenue.mrr)} from {a.revenue.activePlus} Plus members
          </span>
        </Kpi>
      </div>

      {a.insights.length > 0 && (
        <>
          <SectionTitle note="computed from the data, ready to quote in reports and campaigns">
            Highlights
          </SectionTitle>
          <div className="panel px-5 py-4">
            <ul className="list-disc space-y-1.5 pl-5 text-[13.5px]">
              {a.insights.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </>
      )}

      <SectionTitle>Monthly card spend</SectionTitle>
      <div className="grid gap-3 xl:grid-cols-2">
        <div className="panel px-5 py-4">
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
        <div className="panel px-5 py-4">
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

      <SectionTitle note={`segments for ${a.anchorLabel}, growth vs the month before`}>
        Customer segmentation
      </SectionTitle>
      <div className="grid gap-3 xl:grid-cols-2">
        <div className="panel px-5 py-4">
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
          <div className="panel px-5 py-4">
            <div className="mb-2 text-[13px] font-medium">By plan</div>
            <SegmentTable rows={a.byPlan} firstCol="Plan" />
          </div>
          <div className="panel px-5 py-4">
            <div className="mb-2 text-[13px] font-medium">By age band</div>
            <SegmentTable rows={a.byAgeBand} firstCol="Age" />
          </div>
          <div className="panel px-5 py-4">
            <div className="mb-2 text-[13px] font-medium">By income band</div>
            <SegmentTable rows={a.byIncomeBand} firstCol="Annual income" />
          </div>
        </div>
      </div>

      <div className="grid gap-3 xl:grid-cols-2">
        <div>
          <SectionTitle>Top cities</SectionTitle>
          <div className="panel px-5 py-4">
            <SegmentTable rows={a.topCities} firstCol="City" />
          </div>
        </div>
        <div>
          <SectionTitle>Top merchants</SectionTitle>
          <div className="panel px-5 py-4">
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
                  {a.topMerchants.map((m) => (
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
          </div>
        </div>
      </div>

      <SectionTitle note="completed transactions, last 30 days of activity">
        Transaction mix
      </SectionTitle>
      <div className="panel px-5 py-4">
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
            <div key={r.label} className="flex items-center gap-4">
              <div className="w-64 shrink-0 text-[13px]">{r.label}</div>
              <div className="h-2.5 flex-1 rounded bg-secondary">
                <div
                  className={`h-2.5 rounded ${r.cost ? "bg-red-400" : "bg-emerald-500"}`}
                  style={{ width: `${Math.max(2, (Math.abs(r.value) / maxRevenue) * 100)}%` }}
                />
              </div>
              <div className="w-28 shrink-0 text-right text-[13px] font-medium tabular">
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
