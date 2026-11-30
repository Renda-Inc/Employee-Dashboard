import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { BadgePercent, CalendarClock, Coins, HandCoins, Undo2, Users } from "lucide-react";
import { useDB } from "@/services/store";
import { operations } from "@/services/api";
import { cashbackSummary } from "@/services/selectors";
import { CASHBACK_RATE_PCT, cashbackPeriodLabel } from "@/services/rules";
import { CustomerCell, NoAccess, PageHeader, Panel, usePermission } from "@/components/common";
import { DataTable, SearchInput, type Column } from "@/components/tables/DataTable";
import { StatusBadge } from "@/components/status/StatusBadge";
import { ActionDialog } from "@/components/dialogs/ActionDialog";
import { Button } from "@/components/ui/button";
import { fmtDate, fmtDateTime, fmtMoney, fullName, lookup } from "@/lib/format";
import type { CashbackEntry } from "@/types/models";

export const Route = createFileRoute("/_authenticated/cashback")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { title: "Cashback | Renda Admin" },
      {
        name: "description",
        content: "Cashback accrued on customer card purchases and the month-end payout runs.",
      },
      { property: "og:title", content: "Cashback | Renda Admin" },
      { property: "og:description", content: "Cashback accruals and payouts." },
    ],
  }),
  component: CashbackPage,
});

interface CustomerRow {
  customerId: string;
  awaiting: number;
  accruing: number;
  paidTotal: number;
  forfeited: number;
  lastPaidAt: string | null;
}

function CashbackPage() {
  const db = useDB();
  const navigate = useNavigate();
  const L = lookup(db);
  const allowed = usePermission("transactions.view");
  const canPayOut = usePermission("accounts.manage");
  const [q, setQ] = useState("");
  const [entryQ, setEntryQ] = useState("");
  if (!allowed) return <NoAccess what="cashback" />;

  const s = cashbackSummary(db);
  const awaitingText = s.awaitingPeriods.map(cashbackPeriodLabel).join(", ");
  const stats = [
    {
      label: "Awaiting payout",
      value: fmtMoney(s.awaitingTotal),
      note: s.awaitingEntries
        ? `${s.awaitingEntries} entries from ${awaitingText}, across ${s.awaitingCustomers} customers`
        : "Nothing accrued and waiting right now",
      icon: CalendarClock,
    },
    {
      label: "Accruing this month",
      value: fmtMoney(s.accruingTotal),
      note: `${s.accruingEntries} entries so far; the month closes before it can be paid`,
      icon: Coins,
    },
    {
      label: "Paid out to date",
      value: fmtMoney(s.paidTotal),
      note: s.lastRun
        ? `Last run ${fmtDate(s.lastRun.runAt)}: ${fmtMoney(s.lastRun.totalAmount)} to ${s.lastRun.customerCount} customers (${s.lastRun.reference})`
        : "No payout run yet",
      icon: HandCoins,
    },
    {
      label: "Customers earning",
      value: String(s.earnerCount),
      note: `Everyday earns ${CASHBACK_RATE_PCT.Everyday}% and Plus earns ${CASHBACK_RATE_PCT.Plus}% on card purchases`,
      icon: Users,
    },
    ...(s.forfeitedTotal > 0
      ? [
          {
            label: "Forfeited on closure",
            value: fmtMoney(s.forfeitedTotal),
            note: `${s.forfeitedEntries} entries returned to Renda when accounts closed`,
            icon: Undo2,
            // A fifth tile wraps under the four standard ones; span
            // the full row so it reads as a deliberate strip, not a
            // leftover quarter tile (UI audit, 2026-11-30).
            className: "sm:col-span-2 xl:col-span-4",
          },
        ]
      : []),
  ];

  const customerRows: CustomerRow[] = s.byCustomer.filter((r) => {
    const c = L.customer(r.customerId);
    return (
      !q || `${c ? fullName(c) : ""} ${c?.userId ?? ""}`.toLowerCase().includes(q.toLowerCase())
    );
  });
  const customerCols: Column<CustomerRow>[] = [
    {
      key: "customer",
      header: "Customer",
      className: "align-top",
      cell: (r) => <CustomerCell customer={L.customer(r.customerId)} />,
      sort: (r) => {
        const c = L.customer(r.customerId);
        return c ? fullName(c) : "";
      },
    },
    {
      key: "plan",
      header: "Plan",
      className: "align-top",
      cell: (r) => db.subscriptions.find((s) => s.customerId === r.customerId)?.plan ?? "None",
      sort: (r) => db.subscriptions.find((s) => s.customerId === r.customerId)?.plan ?? "",
    },
    {
      key: "awaiting",
      header: "Awaiting payout",
      className: "align-top",
      cell: (r) => (r.awaiting > 0 ? fmtMoney(r.awaiting) : "None"),
      sort: (r) => r.awaiting,
    },
    {
      key: "accruing",
      header: "Accruing this month",
      className: "align-top",
      cell: (r) => (r.accruing > 0 ? fmtMoney(r.accruing) : "None"),
      sort: (r) => r.accruing,
    },
    {
      key: "paid",
      header: "Paid to date",
      className: "align-top",
      cell: (r) => (r.paidTotal > 0 ? fmtMoney(r.paidTotal) : "None"),
      sort: (r) => r.paidTotal,
    },
    {
      key: "forfeited",
      header: "Forfeited on closure",
      className: "align-top",
      cell: (r) => (r.forfeited > 0 ? fmtMoney(r.forfeited) : "None"),
      sort: (r) => r.forfeited,
    },
    {
      key: "last",
      header: "Last payout",
      className: "align-top",
      cell: (r) =>
        r.lastPaidAt ? fmtDate(r.lastPaidAt) : <span className="text-muted-foreground">Never</span>,
      sort: (r) => r.lastPaidAt ?? "",
    },
  ];

  const entries = [...db.cashbackEntries]
    .sort((a, b) => b.earnedAt.localeCompare(a.earnedAt))
    .filter((e) => {
      const c = L.customer(e.customerId);
      return (
        !entryQ ||
        `${c ? fullName(c) : ""} ${e.description} ${e.payoutReference ?? ""}`
          .toLowerCase()
          .includes(entryQ.toLowerCase())
      );
    });
  const entryCols: Column<CashbackEntry>[] = [
    {
      key: "earned",
      header: "Earned",
      className: "align-top",
      cell: (e) => fmtDate(e.earnedAt),
      sort: (e) => e.earnedAt,
    },
    {
      key: "customer",
      header: "Customer",
      className: "align-top",
      cell: (e) => {
        const c = L.customer(e.customerId);
        return c ? fullName(c) : e.customerId;
      },
      sort: (e) => {
        const c = L.customer(e.customerId);
        return c ? fullName(c) : "";
      },
    },
    {
      key: "source",
      header: "Source",
      className: "align-top",
      cell: (e) => e.description,
      sort: (e) => e.description,
    },
    {
      key: "spend",
      header: "Spend",
      className: "align-top",
      cell: (e) => fmtMoney(e.spendAmount),
      sort: (e) => e.spendAmount,
    },
    {
      key: "rate",
      header: "Rate",
      className: "align-top",
      cell: (e) => `${e.ratePct}%`,
      sort: (e) => e.ratePct,
    },
    {
      key: "amount",
      header: "Cashback",
      className: "align-top",
      cell: (e) => fmtMoney(e.amount),
      sort: (e) => e.amount,
    },
    {
      key: "period",
      header: "Period",
      className: "align-top",
      cell: (e) => cashbackPeriodLabel(e.period),
      sort: (e) => e.period,
    },
    {
      key: "status",
      header: "Status",
      className: "align-top",
      cell: (e) => <StatusBadge status={e.status} />,
      sort: (e) => e.status,
    },
  ];

  return (
    <>
      <PageHeader
        title="Cashback"
        subtitle="Cashback accrues on card purchases through the month and is paid into Smart Spend in one payout at month end. Rates are set by the program, not in this admin. Cashback that is still unpaid when an account closes is forfeited to Renda and is never paid out."
      />
      <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((k) => (
          <div
            key={k.label}
            className={`panel min-w-0 px-5 py-5 ${"className" in k ? k.className : ""}`}
          >
            <div className="flex items-center justify-between gap-2 text-[14px] text-muted-foreground">
              <span>{k.label}</span>
              <k.icon className="size-4 shrink-0" />
            </div>
            <div className="mt-1 text-[32px] font-semibold tabular tracking-normal">{k.value}</div>
            <div className="mt-2 text-[13px] text-muted-foreground">{k.note}</div>
          </div>
        ))}
      </div>

      <Panel title="Month-end payout" className="mb-6">
        {s.awaitingEntries > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="max-w-2xl text-[14px]">
              <strong>{fmtMoney(s.awaitingTotal)}</strong> of cashback from {awaitingText} has
              accrued and is waiting to be paid to {s.awaitingCustomers} customers. Running the
              payout credits each customer's Smart Spend once and marks those entries paid; it
              cannot be run twice for the same entries.
            </p>
            {canPayOut ? (
              <ActionDialog
                trigger={<Button>Run payout for {awaitingText}</Button>}
                title="Run the month-end cashback payout"
                description={`This pays ${fmtMoney(s.awaitingTotal)} of accrued cashback from ${awaitingText} into the Smart Spend accounts of ${s.awaitingCustomers} customers, as one credit each. Entries still accruing this month are not included. This cannot be undone from the admin.`}
                confirmLabel="Run payout"
                onConfirm={() => operations.runCashbackPayout()}
                success="Cashback payout complete"
              />
            ) : (
              <p className="text-[13px] text-muted-foreground">
                Your role can view cashback but not run the payout.
              </p>
            )}
          </div>
        ) : (
          <p className="text-[14px] text-muted-foreground">
            Nothing is waiting to be paid. Cashback from the current month is still accruing and
            becomes payable when the month closes.
            {s.lastRun
              ? ` The last payout ran on ${fmtDateTime(s.lastRun.runAt)} (${s.lastRun.reference}).`
              : ""}
          </p>
        )}
      </Panel>

      <div className="mb-6">
        <DataTable
          rows={customerRows}
          columns={customerCols}
          rowKey={(r) => r.customerId}
          onRowClick={(r) =>
            navigate({ to: "/customers/$customerId", params: { customerId: r.customerId } })
          }
          emptyTitle="No cashback customers"
          emptyDescription="No customer has earned cashback yet, or the search matches none of them."
          toolbar={
            <>
              <SearchInput value={q} onChange={setQ} placeholder="Search customers..." />
              <span className="text-[13px] text-muted-foreground">
                Balances by customer: what the next payout will pay, what is accruing now, and what
                has been paid.
              </span>
            </>
          }
        />
      </div>

      <DataTable
        rows={entries}
        columns={entryCols}
        rowKey={(e) => e.id}
        emptyTitle="No cashback entries"
        emptyDescription="No accrual matches the search."
        toolbar={
          <>
            <SearchInput value={entryQ} onChange={setEntryQ} placeholder="Search accruals..." />
            <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
              <BadgePercent className="size-4" /> Every accrual, newest first: accruing this month,
              accrued and awaiting payout, or paid.
            </span>
          </>
        }
      />
    </>
  );
}
