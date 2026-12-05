import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useDB } from "@/services/store";
import { Avatar, NoAccess, PageHeader, usePermission } from "@/components/common";
import { DataTable, FilterSelect, SearchInput, type Column } from "@/components/tables/DataTable";
import { StatusBadge } from "@/components/status/StatusBadge";
import { fmtDate, fmtMoney, fullName, lookup } from "@/lib/format";
import type { Customer } from "@/types/models";

export const Route = createFileRoute("/_authenticated/closure-requests/")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { title: "Closure Requests | Renda Admin" },
      {
        name: "description",
        content:
          "Account closures requested by customers from the app and by employees, waiting to be processed.",
      },
      { property: "og:title", content: "Closure Requests | Renda Admin" },
      { property: "og:description", content: "Closure requests and their processing." },
    ],
  }),
  component: ClosureRequests,
});

const STATUS_ORDER = { Pending: 0, "In Progress": 1, Processed: 2, Cancelled: 3 } as const;

function ClosureRequests() {
  const db = useDB();
  const navigate = useNavigate();
  const allowed = usePermission("customers.view");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [initiator, setInitiator] = useState("all");
  const L = lookup(db);

  const all = useMemo(
    () =>
      db.customers
        .filter((c) => c.closureRequest)
        .sort((a, b) => {
          const ra = a.closureRequest!;
          const rb = b.closureRequest!;
          const byStatus = STATUS_ORDER[ra.status] - STATUS_ORDER[rb.status];
          if (byStatus !== 0) return byStatus;
          // Open requests: oldest first, it is a work queue. Resolved: newest first.
          return ra.status === "Pending" || ra.status === "In Progress"
            ? ra.requestedAt.localeCompare(rb.requestedAt)
            : (rb.resolvedAt ?? "").localeCompare(ra.resolvedAt ?? "");
        }),
    [db],
  );
  const counts = useMemo(() => {
    const m = { Pending: 0, "In Progress": 0, Processed: 0, Cancelled: 0 };
    for (const c of all) m[c.closureRequest!.status] += 1;
    return m;
  }, [all]);
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return all.filter((c) => {
      if (status !== "all" && c.closureRequest!.status !== status) return false;
      if (initiator !== "all") {
        const by = c.closureRequest!.initiatedBy === "Employee" ? "Employee" : "Customer";
        if (by !== initiator) return false;
      }
      if (t && ![fullName(c), c.userId, c.email].some((v) => v.toLowerCase().includes(t)))
        return false;
      return true;
    });
  }, [all, q, status, initiator]);

  if (!allowed) return <NoAccess what="closure requests" />;

  // Alignment pass (2026-11-28): every data column is sortable (so the
  // header row carries the same sort affordance throughout), every cell
  // is top-aligned (so single-line cells share the customer name's
  // baseline instead of floating mid-cell), and the Feedback column is
  // gone from the list: it was the widest column and the main reason
  // the table overflowed its card. Feedback is on the request itself.
  const cols: Column<Customer>[] = [
    {
      key: "name",
      header: "Customer",
      className: "align-top",
      // Plain text, no profile link: selecting anywhere on the row opens
      // the closure request itself, which carries its own Open full
      // profile action.
      cell: (c) => (
        <span className="flex min-w-0 items-center gap-2">
          <Avatar name={fullName(c)} />
          <span className="min-w-0">
            <span className="block truncate font-medium">{fullName(c)}</span>
            <span className="block truncate text-[12px] text-muted-foreground">
              {c.customerStatus}
            </span>
          </span>
        </span>
      ),
      sort: (c) => fullName(c),
    },
    {
      key: "requested",
      header: "Requested",
      className: "align-top",
      cell: (c) => fmtDate(c.closureRequest!.requestedAt),
      sort: (c) => c.closureRequest!.requestedAt,
    },
    {
      key: "reason",
      header: "Reason",
      className: "align-top",
      cell: (c) => c.closureRequest!.reason,
      sort: (c) => c.closureRequest!.reason,
    },
    {
      key: "initiatedBy",
      header: "Initiated by",
      className: "align-top",
      cell: (c) =>
        c.closureRequest!.initiatedBy === "Employee" ? (
          <span>
            Employee
            {c.closureRequest!.initiatedByEmployeeId ? (
              <span className="block truncate text-[12px] text-muted-foreground">
                {L.empName(c.closureRequest!.initiatedByEmployeeId)}
              </span>
            ) : null}
          </span>
        ) : (
          "Customer"
        ),
      sort: (c) => (c.closureRequest!.initiatedBy === "Employee" ? "Employee" : "Customer"),
    },
    {
      key: "total",
      header: "Owed at request",
      className: "align-top",
      // Balances plus the interest and cashback accrued when the
      // request was made (user, 2026-12-05): the full payout figure.
      cell: (c) => {
        const r = c.closureRequest!;
        const owed = r.balances.total + (r.interestAccrued ?? 0) + (r.cashbackAccrued ?? 0);
        return owed > 0 ? fmtMoney(owed) : "None";
      },
      sort: (c) => {
        const r = c.closureRequest!;
        return r.balances.total + (r.interestAccrued ?? 0) + (r.cashbackAccrued ?? 0);
      },
    },
    {
      key: "email",
      header: "Payout email",
      className: "align-top",
      cell: (c) => (
        <span
          className="block max-w-52 truncate text-muted-foreground"
          title={c.closureRequest!.payoutEmail}
        >
          {c.closureRequest!.payoutEmail}
        </span>
      ),
      sort: (c) => c.closureRequest!.payoutEmail,
    },
    {
      key: "status",
      header: "Status",
      className: "align-top",
      cell: (c) => <StatusBadge status={c.closureRequest!.status} />,
      sort: (c) => c.closureRequest!.status,
    },
    {
      key: "assignee",
      header: "Assigned to",
      className: "align-top",
      cell: (c) =>
        c.closureRequest!.assignedTo ? (
          L.empName(c.closureRequest!.assignedTo)
        ) : (
          <span className="text-muted-foreground">Unassigned</span>
        ),
      sort: (c) => (c.closureRequest!.assignedTo ? L.empName(c.closureRequest!.assignedTo) : ""),
    },
    // No Open full profile button on the table (user, 2026-11-29):
    // selecting the row opens the request, and the request page itself
    // carries the Open full profile action.
  ];

  return (
    <>
      <PageHeader
        title="Closure Requests"
        subtitle="Closures requested by customers from the app and by employees from the customer profile. Select a request to review it, assign it and process it in steps."
      />
      <div className="mb-4 flex flex-wrap gap-2 text-[13px]">
        <span className="rounded-full bg-warning-soft px-3 py-1 font-medium text-warning">
          {counts.Pending} pending
        </span>
        <span className="rounded-full bg-warning-soft px-3 py-1 font-medium text-warning">
          {counts["In Progress"]} in progress
        </span>
        <span className="rounded-full bg-success-soft px-3 py-1 font-medium text-success">
          {counts.Processed} processed
        </span>
        <span className="rounded-full bg-neutral-soft px-3 py-1 font-medium text-neutral">
          {counts.Cancelled} cancelled
        </span>
      </div>
      <DataTable
        rows={rows}
        columns={cols}
        rowKey={(c) => c.id}
        onRowClick={(c) =>
          navigate({ to: "/closure-requests/$customerId", params: { customerId: c.id } })
        }
        emptyTitle="No closure requests"
        emptyDescription="When a customer asks to close their account from the app, or an employee requests a closure from the customer profile, the request appears here."
        toolbar={
          <>
            <SearchInput value={q} onChange={setQ} placeholder="Search name, user ID, email" />
            <FilterSelect
              label="Status"
              value={status}
              onChange={setStatus}
              options={["Pending", "In Progress", "Processed", "Cancelled"]}
            />
            <FilterSelect
              label="Initiated by"
              value={initiator}
              onChange={setInitiator}
              options={["Customer", "Employee"]}
            />
          </>
        }
      />
    </>
  );
}
