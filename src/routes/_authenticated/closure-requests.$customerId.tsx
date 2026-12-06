import { SelectField } from "@/components/ui/select-field";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useDB } from "@/services/store";
import { operations } from "@/services/api";
import {
  accruedCashback,
  accruedInterest,
  closureBalanceSnapshot,
  closurePayableTotal,
} from "@/services/rules";
import { can } from "@/services/permissions";
import { Avatar, EmptyState, KV, NoAccess, Panel, run, usePermission } from "@/components/common";
import { StatusBadge, PlanBadge } from "@/components/status/StatusBadge";
import { ActionDialog } from "@/components/dialogs/ActionDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fmtDate, fmtDateTime, fmtMoney, fullName, lookup } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/closure-requests/$customerId")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { title: "Process Closure Request | Renda Admin" },
      {
        name: "description",
        content: "Review, assign and process a customer's app closure request in steps.",
      },
      { property: "og:title", content: "Process Closure Request | Renda Admin" },
      { property: "og:description", content: "Closure request processing." },
    ],
  }),
  component: ClosureRequestDetailPage,
});
/**
 * Record pages hold per-record form state (drafts, pre-filled emails,
 * edit forms). Keying the page by its route param forces a remount when
 * navigating directly from one record to another on the same route, so
 * state from the previous record can never be submitted for the next.
 */
function ClosureRequestDetailPage() {
  const { customerId } = Route.useParams();
  return <ClosureRequestDetail key={customerId} />;
}

function StepHeading({
  n,
  title,
  state,
}: {
  n: number;
  title: string;
  state: "done" | "current" | "upcoming";
}) {
  return (
    <div className="flex items-center gap-2.5">
      <span
        className={`flex size-6 items-center justify-center rounded-full border text-[12px] font-semibold ${
          state === "done"
            ? "border-foreground bg-foreground text-background"
            : state === "current"
              ? "border-primary text-primary"
              : "text-muted-foreground"
        }`}
      >
        {n}
      </span>
      <span className={state === "upcoming" ? "text-muted-foreground" : ""}>{title}</span>
    </div>
  );
}

function ClosureRequestDetail() {
  const { customerId } = Route.useParams();
  const navigate = useNavigate();
  const db = useDB();
  const allowed = usePermission("customers.view");
  const canLifecycle = usePermission("customers.lifecycle");
  const L = lookup(db);
  const c = db.customers.find((x) => x.id === customerId);
  const req = c?.closureRequest ?? null;
  const [assigneeId, setAssigneeId] = useState("");
  const [payoutEmail, setPayoutEmail] = useState(req?.payoutEmail ?? "");
  const [securityAnswer, setSecurityAnswer] = useState("");

  if (!allowed) return <NoAccess what="closure requests" />;
  if (!c || !req)
    return (
      <div className="panel">
        <EmptyState
          title="No closure request"
          description="This customer has not asked to close their account from the app."
          action={
            <Link to="/closure-requests" className="text-primary">
              Back to closure requests
            </Link>
          }
        />
      </div>
    );

  const sub = db.subscriptions.find((s) => s.customerId === c.id);
  const live = closureBalanceSnapshot(db.accounts, db.goals, c.id);
  // What the customer is owed is the balances plus the interest and
  // cashback accrued up to the closure (user, 2026-12-05); the payout
  // pays all of it. The owed total comes from closurePayableTotal,
  // the single definition the service itself pays by (audit fix,
  // 2026-12-05): the snapshot above sums every account regardless of
  // status and nets negative balances, so a total built from it could
  // disagree with the money that actually moves.
  const liveInterest = accruedInterest(db.transactions, c.id);
  const liveCashback = accruedCashback(db.cashbackEntries, c.id);
  const liveOwed = closurePayableTotal(db, c.id);
  const livePayableBalances = Math.round((liveOwed - liveInterest - liveCashback) * 100) / 100;
  const owedAtRequest =
    Math.round(
      (req.balances.total + (req.interestAccrued ?? 0) + (req.cashbackAccrued ?? 0)) * 100,
    ) / 100;
  const open = req.status === "Pending" || req.status === "In Progress";
  const payoutSent = !!req.payoutSentAt;
  // Step 3 only becomes current once the payout has been sent in
  // step 2 (or when there is nothing to pay out at all).
  const step =
    req.status === "Pending"
      ? 1
      : req.status === "In Progress"
        ? payoutSent || closurePayableTotal(db, c.id) < 0.01
          ? 3
          : 2
        : 3;
  // Only employees whose role can actually process a closure are
  // offered; the service enforces the same rule on assignment.
  const employees = db.employees.filter(
    (e) => e.status === "Active" && can(e.role, "customers.lifecycle"),
  );
  // A closure with nothing owed needs no Interac payout at all: the
  // payout step becomes a simple confirmation that nothing will be
  // sent. The check uses closurePayableTotal (balances plus accrued
  // interest and cashback), the same definition the service enforces
  // for the None method, not the display snapshot.
  const zeroBalance = closurePayableTotal(db, c.id) < 0.01;
  const balancesMoved =
    Math.abs(live.total - req.balances.total) > 0.009 ||
    Math.abs(live.smartSpend - req.balances.smartSpend) > 0.009 ||
    Math.abs(live.senseSave - req.balances.senseSave) > 0.009;

  return (
    <>
      <Link
        to="/closure-requests"
        className="mb-6 inline-flex items-center gap-1.5 text-[14px] text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> All closure requests
      </Link>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b pb-7">
        <div className="flex items-center gap-3.5">
          <Avatar name={fullName(c)} size="lg" />
          <div>
            <h1 className="text-[28px] font-semibold tracking-normal">{fullName(c)}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
              <StatusBadge status={c.customerStatus} />
              <PlanBadge plan={sub?.plan} />
              <span>·</span>
              <span>Requested closure {fmtDate(req.requestedAt)}</span>
              <span>·</span>
              <StatusBadge status={req.status} />
            </div>
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => navigate({ to: "/customers/$customerId", params: { customerId: c.id } })}
        >
          Open full profile
        </Button>
      </div>

      {req.status === "Processed" && (
        <div className="mb-4 rounded-md bg-success-soft px-4 py-3 text-[13px]">
          <strong>Processed{req.resolvedAt ? ` on ${fmtDate(req.resolvedAt)}` : ""}</strong>
          {req.resolvedBy ? ` by ${L.empName(req.resolvedBy)}` : ""}.{" "}
          {req.processingMethod === "None" ? (
            <>No payout was needed: nothing was owed. </>
          ) : c.closure && c.closure.payoutAmount > 0 ? (
            <>
              {fmtMoney(c.closure.payoutAmount)} was paid out by Interac to {c.closure.payoutEmail}
              {req.payoutReference ? ` (reference ${req.payoutReference})` : ""}.{" "}
            </>
          ) : (
            <>There was no balance to pay out. </>
          )}
          The account is closed; this request cannot be processed again.
        </div>
      )}
      {req.status === "Cancelled" && (
        <div className="mb-4 rounded-md bg-muted px-4 py-3 text-[13px]">
          <strong>Cancelled{req.resolvedAt ? ` on ${fmtDate(req.resolvedAt)}` : ""}</strong>
          {req.resolvedBy ? ` by ${L.empName(req.resolvedBy)}` : ""}. {req.resolutionNote} The
          account was not closed.
        </div>
      )}

      <div className="space-y-6">
        <Panel title="Request summary">
          {/* One grid, not three independent lists: rows line up across
              the columns, and a taller value (a badge, wrapped text)
              cannot push one column out of step with the others
              (alignment pass, 2026-11-28). Items run row by row:
              request facts, balances at request time, status. */}
          <KV
            cols={3}
            items={[
              ["Requested", fmtDateTime(req.requestedAt)],
              ["Smart Spend, when requested", fmtMoney(req.balances.smartSpend)],
              ["Request status", <StatusBadge key="rs" status={req.status} />],
              ["Reason", req.reason],
              ["Sense Save, when requested", fmtMoney(req.balances.senseSave)],
              ["Customer status", <StatusBadge key="cs" status={c.customerStatus} />],
              [
                req.initiatedBy === "Employee" ? "Closure note" : "Feedback",
                req.initiatedBy === "Employee"
                  ? req.note || "None given"
                  : req.feedback || "None given",
              ],
              ["Of which in savings goals", fmtMoney(req.balances.goals)],
              ["Plan", sub ? `${sub.plan} (${sub.subscriptionStatus})` : "None"],
              ["Payout email", req.payoutEmail],
              ["Total, when requested", fmtMoney(req.balances.total)],
              [
                "Assigned to",
                req.assignedTo
                  ? `${L.empName(req.assignedTo)}${req.assignedAt ? ` since ${fmtDate(req.assignedAt)}` : ""}${req.assignedBy ? `, by ${L.empName(req.assignedBy)}` : ""}`
                  : "Unassigned",
              ],
              [
                "Initiated by",
                req.initiatedBy === "Employee"
                  ? `Employee${req.initiatedByEmployeeId ? `: ${L.empName(req.initiatedByEmployeeId)}` : ""}`
                  : "Customer (in the app)",
              ],
              ["Total balance now", fmtMoney(live.total)],
              [
                "Payout",
                req.payoutSentAt
                  ? `Sent on ${fmtDate(req.payoutSentAt)}`
                  : req.status === "Processed"
                    ? "None needed"
                    : "Not sent yet",
              ],
            ]}
          />
          {/* The payout composition (user, 2026-12-05): on top of the
              balances, the customer is owed the interest and cashback
              they had earned when they asked. Both are paid out, never
              forfeited, and both are recomputed live at step 2. */}
          <div className="mt-5 border-t pt-5">
            <KV
              cols={3}
              items={[
                ["Interest accrued, when requested", fmtMoney(req.interestAccrued ?? 0)],
                ["Cashback accrued, when requested", fmtMoney(req.cashbackAccrued ?? 0)],
                ["Total to pay out, when requested", fmtMoney(owedAtRequest)],
              ]}
            />
            <p className="mt-3 text-[13px] text-muted-foreground">
              The payout pays the balances plus the interest and cashback earned up to the closure.
              Earned interest and cashback are the customer's money and are never forfeited.
            </p>
          </div>
        </Panel>

        <Panel
          title={
            <StepHeading
              n={1}
              title="Assign"
              state={
                req.status === "Processed" || (open && step > 1)
                  ? "done"
                  : step === 1
                    ? "current"
                    : "upcoming"
              }
            />
          }
          bodyClass="pl-[58px]"
        >
          {open && canLifecycle ? (
            <div>
              {req.status === "In Progress" && req.assignedTo ? (
                <p className="mb-3 text-[13px]">
                  <strong>In progress.</strong> Assigned to {L.empName(req.assignedTo)}
                  {req.assignedAt ? ` on ${fmtDate(req.assignedAt)}` : ""}
                  {req.assignedBy ? ` by ${L.empName(req.assignedBy)}` : ""}. You can reassign it
                  below, or continue to step 2.
                </p>
              ) : (
                <p className="mb-3 text-[13px]">
                  Nobody is working this request yet. Assign it to yourself to start processing, or
                  hand it to the employee who will handle it.
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {db.currentEmployeeId && req.assignedTo !== db.currentEmployeeId && (
                  <Button
                    size="sm"
                    onClick={() =>
                      void run(
                        () => operations.assignClosureRequest(c.id, db.currentEmployeeId, ""),
                        "Closure request assigned to you",
                      )
                    }
                  >
                    Assign to me
                  </Button>
                )}
                <SelectField
                  id="assignee"
                  aria-label="Assign to"
                  value={assigneeId}
                  onChange={(e) => setAssigneeId(e.target.value)}
                  className="h-9 w-56 rounded-md border bg-card px-2"
                >
                  <option value="">Choose an employee…</option>
                  {employees.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name} · {e.role}
                    </option>
                  ))}
                </SelectField>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!assigneeId || assigneeId === req.assignedTo}
                  onClick={() =>
                    void run(
                      () => operations.assignClosureRequest(c.id, assigneeId, ""),
                      "Closure request assigned",
                    )
                  }
                >
                  {req.assignedTo ? "Reassign" : "Assign"}
                </Button>
                <span className="mx-1 hidden h-9 w-px bg-border sm:block" />
                <ActionDialog
                  trigger={
                    <Button size="sm" variant="ghost">
                      Cancel request
                    </Button>
                  }
                  title="Cancel closure request"
                  description={`Cancels the request without closing the account, for example when the customer changes their mind. The request stays on the record as cancelled.${req.payoutSentAt ? ` The payout of ${fmtMoney(req.payoutAmount ?? 0)} was already sent by Interac${req.payoutReference ? ` (reference ${req.payoutReference})` : ""} and cannot be recalled; cancelling closes only the request, and the amount and reference stay on the record.` : ""}`}
                  reasonLabel="Reason (required)"
                  minReason={5}
                  confirmLabel="Cancel request"
                  onConfirm={(note) => operations.cancelClosureRequest(c.id, note)}
                  success="Closure request cancelled"
                />
              </div>
            </div>
          ) : open ? (
            <p className="text-[13px] text-muted-foreground">
              {req.assignedTo
                ? `Assigned to ${L.empName(req.assignedTo)}. Your role can view this request but not process it.`
                : "Your role can view this request but not process it."}
            </p>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              This request is {req.status.toLowerCase()}, so there is nothing left to assign.
            </p>
          )}
        </Panel>

        <Panel
          title={
            <StepHeading
              n={2}
              title={zeroBalance && open ? "Payout: none needed" : "Prepare the payout"}
              state={
                req.status === "Processed" || (open && step > 2)
                  ? "done"
                  : open && step === 2
                    ? "current"
                    : "upcoming"
              }
            />
          }
          bodyClass="pl-[58px]"
        >
          {req.status === "Pending" ? (
            <p className="text-[13px] text-muted-foreground">
              Assign the request in step 1 first. The payout is prepared once someone is working it.
            </p>
          ) : req.status !== "In Progress" ? (
            <p className="text-[13px] text-muted-foreground">This request is already resolved.</p>
          ) : payoutSent ? (
            <p className="text-[13px]">
              <strong>Payout sent.</strong> {fmtMoney(req.payoutAmount ?? 0)} was sent by Interac to{" "}
              {req.payoutEmail} on {fmtDateTime(req.payoutSentAt!)} by {L.empName(req.payoutSentBy)}{" "}
              (reference {req.payoutReference}).{" "}
              {req.payoutInterest || req.payoutCashback ? (
                <>
                  It included {fmtMoney(req.payoutInterest ?? 0)} of interest accrued and{" "}
                  {fmtMoney(req.payoutCashback ?? 0)} of cashback accrued on top of the
                  balances.{" "}
                </>
              ) : null}
              {req.payoutSecurityAnswer ? (
                <>
                  A security answer was set for the customer to deposit it:{" "}
                  <strong>{req.payoutSecurityAnswer}</strong>.{" "}
                </>
              ) : (
                <>No security answer was recorded. </>
              )}
              The balances are now zero, and step 3 below completes the closure.
            </p>
          ) : zeroBalance ? (
            <div className="space-y-3">
              <p className="text-[13px]">
                Nothing is owed: no balance, no accrued interest and no accrued cashback, so there
                is no Interac payout for this closure and nothing to prepare here. Step 3 just
                confirms the closure.
              </p>
              {owedAtRequest > 0 && (
                <p className="text-[13px] text-warning">
                  The customer was owed {fmtMoney(owedAtRequest)} when they asked; nothing is owed
                  now, so no payout is due.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              <KV
                cols={3}
                items={[
                  ["Balances payable, now", fmtMoney(livePayableBalances)],
                  ["Interest accrued, now", fmtMoney(liveInterest)],
                  ["Cashback accrued, now", fmtMoney(liveCashback)],
                  ["Total to pay out, now", fmtMoney(liveOwed)],
                ]}
              />
              {balancesMoved && (
                <p className="text-[13px] text-warning">
                  Balances have moved since the customer asked ({fmtMoney(req.balances.total)} then,{" "}
                  {fmtMoney(live.total)} now). The payout uses the balances as they stand at
                  processing.
                </p>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="payout-email">Interac payout email</Label>
                  <Input
                    id="payout-email"
                    value={payoutEmail}
                    onChange={(e) => setPayoutEmail(e.target.value)}
                    disabled={!canLifecycle}
                  />
                  <p className="text-[12px] text-muted-foreground">
                    The payout email on the request. Correct it here only if the customer gave a
                    wrong one; the correction is recorded on the closure.
                  </p>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="security-answer">
                    Security answer <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="security-answer"
                    value={securityAnswer}
                    onChange={(e) => setSecurityAnswer(e.target.value)}
                    placeholder="The answer the customer will give to deposit the payout"
                    disabled={!canLifecycle}
                  />
                  <p className="text-[12px] text-muted-foreground">
                    Always set one, and make sure the customer knows it. A customer without
                    autodeposit needs it to deposit the payout; for a customer with autodeposit the
                    payout lands without it and the answer is simply unused.
                  </p>
                </div>
              </div>
              {canLifecycle && (
                <ActionDialog
                  trigger={<Button>Process payout</Button>}
                  title="Send the closure payout"
                  description={`This sends ${fmtMoney(liveOwed)} by Interac to ${payoutEmail || req.payoutEmail} now: the balances plus ${fmtMoney(liveInterest)} of interest accrued and ${fmtMoney(liveCashback)} of cashback accrued, with the security answer you set. The account is not closed yet: step 3 completes the closure once the payout has been sent, and the payout cannot be sent twice.`}
                  confirmLabel="Process payout"
                  onConfirm={() =>
                    operations.sendClosurePayout(c.id, {
                      payoutEmail: payoutEmail || req.payoutEmail,
                      // Required by the contract; the service rejects
                      // an empty answer with the reason why.
                      securityAnswer: securityAnswer.trim(),
                    })
                  }
                  success="Payout sent by Interac"
                />
              )}
            </div>
          )}
        </Panel>

        <Panel
          title={
            <StepHeading
              n={3}
              title="Complete the closure"
              state={
                req.status === "Processed" ? "done" : open && step === 3 ? "current" : "upcoming"
              }
            />
          }
          bodyClass="pl-[58px]"
        >
          {req.status === "Processed" ? (
            <p className="text-[13px] text-muted-foreground">
              Completed{req.resolvedAt ? ` on ${fmtDate(req.resolvedAt)}` : ""}. The account is
              closed and this step cannot run again.
            </p>
          ) : req.status === "Cancelled" ? (
            <p className="text-[13px] text-muted-foreground">
              This request was cancelled, so there is nothing to complete.
            </p>
          ) : req.status === "Pending" ? (
            <p className="text-[13px] text-muted-foreground">
              Available once the request is assigned in step 1.
            </p>
          ) : zeroBalance ? (
            <div className="space-y-4">
              <p className="text-[13px]">
                There is nothing to pay out. Confirming closes the savings goals, cancels the{" "}
                {sub?.plan ?? "current"} subscription with no refund, inactivates every card and
                closes the account. This runs once and cannot be repeated.
              </p>
              {canLifecycle && (
                <ActionDialog
                  trigger={<Button variant="destructive">Confirm closure</Button>}
                  title="Confirm the closure"
                  description="No Interac payout will be sent, because nothing is owed: no balance, no accrued interest and no accrued cashback. The account closes in this step, and the request cannot be processed again."
                  confirmLabel="Confirm closure"
                  destructive
                  onConfirm={() => operations.processClosureRequest(c.id)}
                  success="Closure processed: account closed"
                />
              )}
            </div>
          ) : payoutSent ? (
            <div className="space-y-4">
              <p className="text-[13px]">
                The payout has been sent: <strong>{fmtMoney(req.payoutAmount ?? 0)}</strong> by
                Interac to <strong>{req.payoutEmail}</strong> (reference {req.payoutReference}).
                {req.payoutInterest || req.payoutCashback ? (
                  <>
                    It included {fmtMoney(req.payoutInterest ?? 0)} of interest accrued and{" "}
                    {fmtMoney(req.payoutCashback ?? 0)} of cashback accrued.{" "}
                  </>
                ) : null}
                Completing closes the savings goals, cancels the {sub?.plan ?? "current"}{" "}
                subscription with no refund, inactivates every card and closes the account. This
                runs once and cannot be repeated.
              </p>
              {canLifecycle && (
                <ActionDialog
                  trigger={<Button variant="destructive">Process closure</Button>}
                  title="Complete the closure"
                  description="This is the final step. The payout was already sent in step 2, so no money moves in this step; the account closes, and the request cannot be processed again."
                  confirmLabel="Process closure"
                  destructive
                  onConfirm={() => operations.processClosureRequest(c.id)}
                  success="Closure processed: account closed"
                />
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-[13px] text-muted-foreground">
                This step unlocks once the payout has been sent in step 2. The {fmtMoney(liveOwed)}{" "}
                owed (balances, accrued interest and accrued cashback) has to go out by Interac
                before the account can close.
              </p>
              <Button variant="destructive" disabled>
                Process closure
              </Button>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
