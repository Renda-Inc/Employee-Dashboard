import { SelectField } from "@/components/ui/select-field";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { ChevronDown, Pencil } from "lucide-react";
import { useDB } from "@/services/store";
import { EDITABLE_FIELDS, type EditableField } from "@/services/contracts/operations";
import { operations } from "@/services/api";
import {
  activationBlocker,
  CLOSURE_REASONS,
  REACTIVATION_WINDOW_DAYS,
  reactivationAvailable,
  FREEZE_REASONS,
  HOLD_REASONS,
} from "@/services/rules";
import {
  Avatar,
  EmptyState,
  KV,
  Mono,
  NoAccess,
  Panel,
  run,
  SimulatedNote,
  usePermission,
  Amount,
} from "@/components/common";
import { TabBar } from "@/components/tables/DataTable";
import { CardTable, CaseTable, TransactionTable } from "@/components/tables/RecordTables";
import { StatusBadge, PlanBadge } from "@/components/status/StatusBadge";
import { NewCaseDialog } from "@/components/dialogs/NewCaseDialog";
import { ActionDialog } from "@/components/dialogs/ActionDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { dataNow, fmtDate, fmtDateTime, fmtMoney, fullName, lookup } from "@/lib/format";
import { CARD_DESIGNS, type CardDesign, type Customer } from "@/types/models";

const TABS = [
  "Overview",
  "Personal Information",
  "Accounts",
  "Transactions",
  "Cards",
  "Membership",
  "Savings Goals",
  "Support Cases",
  "Activity History",
] as const;
type Tab = (typeof TABS)[number];

export const Route = createFileRoute("/_authenticated/customers/$customerId")({
  validateSearch: (s: Record<string, unknown>): { tab?: Tab } => ({
    tab: TABS.includes(s.tab as Tab) ? (s.tab as Tab) : undefined,
  }),
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { title: "Customer profile | Renda Admin" },
      {
        name: "description",
        content: "Central customer record across banking, cards, plans and support.",
      },
      { property: "og:title", content: "Customer profile | Renda Admin" },
      { property: "og:description", content: "Central customer record." },
    ],
  }),
  component: CustomerProfilePage,
});
/**
 * Record pages hold per-record form state (drafts, pre-filled emails,
 * edit forms). Keying the page by its route param forces a remount when
 * navigating directly from one record to another on the same route, so
 * state from the previous record can never be submitted for the next.
 */
function CustomerProfilePage() {
  const { customerId } = Route.useParams();
  return <CustomerProfile key={customerId} />;
}

const LIFECYCLE = [
  "Registered",
  "Email Verified",
  "Onboarding",
  "KYC Approved",
  "Accounts Issued",
  "Setup",
  "Active",
];
function lifecycleIndex(c: Customer) {
  // Terminal states have completed every step, including Active itself:
  // return one past the last index so the stepper renders all steps done
  // rather than leaving Active looking permanently in progress.
  if (
    c.customerStatus === "Active" ||
    c.customerStatus === "Restricted" ||
    c.customerStatus === "Closed"
  )
    return LIFECYCLE.length;
  if (c.customerStatus === "Setup In Progress") return 5;
  if (c.accountIssuanceStatus === "Issued") return 4;
  if (c.kycStatus === "Approved") return 3;
  if (c.onboardingStatus !== "Not Started") return 2;
  if (c.emailVerified) return 1;
  return 0;
}

function CustomerProfile() {
  const { customerId } = Route.useParams();
  const { tab = "Overview" } = Route.useSearch();
  const navigate = useNavigate();
  const db = useDB();
  // The reactivation window anchors to the newest closure timestamp
  // in the data, never the wall clock (standing audit rule).
  const nowAnchored = dataNow(db.customers.map((x) => x.closure?.closedAt));
  const allowed = usePermission("customers.view");
  const canLifecycle = usePermission("customers.lifecycle");
  const canRestrict = usePermission("customers.restrict");
  const canHold = usePermission("customers.hold");
  const canCase = usePermission("support.manage");
  const canEditInfo = usePermission("customers.edit");
  const canViewKyc = usePermission("kyc.view");
  const [freezeReason, setFreezeReason] = useState<string>(FREEZE_REASONS[0]);
  const [holdReason, setHoldReason] = useState<string>(HOLD_REASONS[0]);
  const [closureReason, setClosureReason] = useState<string>(CLOSURE_REASONS[0]);

  const L = lookup(db);
  const c = db.customers.find((x) => x.id === customerId);
  if (!allowed) return <NoAccess what="customer records" />;
  if (!c)
    return (
      <div className="panel">
        <EmptyState
          title="Customer not found"
          description="This record may have been removed."
          action={
            <Link to="/customers" className="text-primary">
              Back to customers
            </Link>
          }
        />
      </div>
    );
  const sub = db.subscriptions.find((s) => s.customerId === c.id);
  const setTab = (t: Tab) =>
    navigate({
      to: "/customers/$customerId",
      params: { customerId },
      search: { tab: t },
      replace: true,
    });
  const blocker = activationBlocker(c, db.accounts);

  return (
    <>
      <div className="mb-6 border-b pb-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <Avatar name={fullName(c)} size="lg" />
            <div>
              <h1 className="text-[28px] font-semibold tracking-normal">{fullName(c)}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
                <Mono>{c.userId}</Mono>
                <span>·</span>
                <StatusBadge status={c.customerStatus} />
                <PlanBadge plan={sub?.plan} />
                <span>·</span>
                <span>Registered {fmtDate(c.registrationDate)}</span>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {c.customerStatus === "Setup In Progress" && canLifecycle && (
              <ActionDialog
                trigger={<Button size="sm">Complete setup</Button>}
                title="Activate customer"
                description={
                  blocker ??
                  "All onboarding, KYC, issuance and setup conditions are satisfied. The customer will become Active."
                }
                confirmLabel="Activate"
                confirmDisabled={!!blocker}
                onConfirm={() => operations.completeSetup(c.id)}
                success="Customer is now Active"
              />
            )}
            {c.customerStatus !== "Closed" && c.customerStatus !== "Restricted" && canRestrict && (
              <ActionDialog
                trigger={
                  <Button size="sm" variant="outline">
                    Place operational freeze
                  </Button>
                }
                title="Place operational freeze"
                description="Blocks outbound activity only: the customer can still log in and receive money, but cannot send, spend or withdraw. Cards stop working because spending is outbound; their own status does not change. Only Compliance can lift a restriction."
                reasonLabel="Note (required)"
                minReason={5}
                onConfirm={(note) =>
                  operations.restrictCustomer(c.id, "Operational Freeze", freezeReason, note)
                }
                success="Operational freeze placed"
                confirmLabel="Place freeze"
              >
                <div className="space-y-1">
                  <Label htmlFor="freeze-reason">Reason</Label>
                  <SelectField
                    id="freeze-reason"
                    value={freezeReason}
                    onChange={(e) => setFreezeReason(e.target.value)}
                    className="h-9 w-full rounded-md border bg-card px-2"
                  >
                    {FREEZE_REASONS.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </SelectField>
                </div>
              </ActionDialog>
            )}
            {((c.customerStatus !== "Closed" && c.customerStatus !== "Restricted" && canHold) ||
              (c.customerStatus === "Restricted" &&
                c.restriction?.kind === "Operational Freeze" &&
                canHold)) && (
              <ActionDialog
                trigger={
                  <Button size="sm" variant="outline">
                    {c.customerStatus === "Restricted"
                      ? "Escalate to compliance hold"
                      : "Place compliance hold"}
                  </Button>
                }
                title={
                  c.customerStatus === "Restricted"
                    ? "Escalate to compliance hold"
                    : "Place compliance hold"
                }
                description="Compliance only. Blocks outbound activity only: the customer can still log in and receive money, but cannot send, spend or withdraw. Only Compliance can lift a restriction."
                reasonLabel="Note (required)"
                minReason={5}
                onConfirm={(note) =>
                  operations.restrictCustomer(c.id, "Compliance Hold", holdReason, note)
                }
                success={
                  c.customerStatus === "Restricted"
                    ? "Escalated to compliance hold"
                    : "Compliance hold placed"
                }
                confirmLabel={c.customerStatus === "Restricted" ? "Escalate" : "Place hold"}
              >
                <div className="space-y-1">
                  <Label htmlFor="hold-reason">Reason</Label>
                  <SelectField
                    id="hold-reason"
                    value={holdReason}
                    onChange={(e) => setHoldReason(e.target.value)}
                    className="h-9 w-full rounded-md border bg-card px-2"
                  >
                    {HOLD_REASONS.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </SelectField>
                </div>
              </ActionDialog>
            )}
            {c.customerStatus === "Restricted" && canHold && (
              <ActionDialog
                trigger={<Button size="sm">Lift restriction</Button>}
                title="Lift restriction"
                description="Compliance only. Restores full access, including outbound payments and card spending."
                reasonLabel="Note (required)"
                minReason={5}
                onConfirm={(note) => operations.liftRestriction(c.id, note)}
                success="Restriction lifted"
                confirmLabel="Lift restriction"
              />
            )}
            {c.customerStatus !== "Closed" &&
              canLifecycle &&
              !(
                c.closureRequest?.status === "Pending" || c.closureRequest?.status === "In Progress"
              ) && (
                <ActionDialog
                  trigger={
                    <Button size="sm" variant="destructive">
                      Request closure
                    </Button>
                  }
                  title="Request account closure"
                  description="Closure is a process, not an instant action. This documents why the account is being closed and forwards it to Closure Requests, where it is assigned, any balance is paid out by Interac (with a security answer always set for the payout), and the closure is completed. The account itself is not closed yet; it closes only when the request is completed, and the request can be cancelled instead."
                  reasonLabel="Note (required)"
                  minReason={5}
                  onConfirm={(note) =>
                    operations.createClosureRequest(c.id, { reason: closureReason, note })
                  }
                  success="Closure request sent to Closure Requests"
                  confirmLabel="Send closure request"
                  destructive
                >
                  <div className="space-y-1">
                    <Label htmlFor="closure-reason">Reason</Label>
                    <SelectField
                      id="closure-reason"
                      value={closureReason}
                      onChange={(e) => setClosureReason(e.target.value)}
                      className="h-9 w-full rounded-md border bg-card px-2"
                    >
                      {CLOSURE_REASONS.map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </SelectField>
                  </div>
                </ActionDialog>
              )}

            {c.customerStatus === "Closed" &&
              c.closure &&
              canHold &&
              reactivationAvailable(c.closure, nowAnchored) && (
                <ActionDialog
                  trigger={<Button size="sm">Reactivate customer</Button>}
                  title="Reactivate customer after appeal"
                  description={`Compliance only, and only within ${REACTIVATION_WINDOW_DAYS} days of closure. Accounts reopen at zero balance in the statuses they held at closure; old cards stay inactive, the subscription resets to Everyday and the customer can choose a card again.`}
                  reasonLabel="Appeal outcome (required)"
                  minReason={5}
                  onConfirm={(note) => operations.reactivateCustomer(c.id, note)}
                  success="Customer reactivated"
                  confirmLabel="Reactivate"
                />
              )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm">
                  Actions <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canEditInfo && (
                  <DropdownMenuItem onClick={() => setTab("Personal Information")}>
                    Edit customer information
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => setTab("Accounts")}>
                  Open banking accounts
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTab("Transactions")}>
                  Review transactions
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTab("Cards")}>View cards</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTab("Activity History")}>
                  Activity history
                </DropdownMenuItem>
                {canViewKyc && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() =>
                        navigate({ to: "/onboarding/$customerId", params: { customerId } })
                      }
                    >
                      Verification case
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            {canCase && (
              <NewCaseDialog
                customerId={c.id}
                trigger={
                  <Button variant="outline" size="sm">
                    Open support case
                  </Button>
                }
              />
            )}
          </div>
        </div>
      </div>
      {(c.closureRequest?.status === "Pending" || c.closureRequest?.status === "In Progress") && (
        <div className="mb-4 rounded-md bg-warning-soft px-4 py-3 text-[13px]">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <p>
                <strong>
                  {c.closureRequest.initiatedBy === "Employee"
                    ? `Closure requested by ${c.closureRequest.initiatedByEmployeeId ? L.empName(c.closureRequest.initiatedByEmployeeId) : "an employee"} on ${fmtDate(c.closureRequest.requestedAt)}.`
                    : `Closure requested from the app on ${fmtDate(c.closureRequest.requestedAt)}.`}
                </strong>{" "}
                Reason: {c.closureRequest.reason}.
              </p>
              {c.closureRequest.feedback && <p>Feedback: “{c.closureRequest.feedback}”</p>}
              {c.closureRequest.note && <p>Closure note: “{c.closureRequest.note}”</p>}
              <p>
                Balances when requested: Smart Spend{" "}
                {fmtMoney(c.closureRequest.balances.smartSpend)} · Sense Save{" "}
                {fmtMoney(c.closureRequest.balances.senseSave)} (including{" "}
                {fmtMoney(c.closureRequest.balances.goals)} in savings goals) · Total{" "}
                {fmtMoney(c.closureRequest.balances.total)}.
              </p>
              {c.closureRequest.status === "In Progress" && c.closureRequest.assignedTo && (
                <p>
                  Being processed by {L.empName(c.closureRequest.assignedTo)}
                  {c.closureRequest.assignedAt
                    ? ` since ${fmtDate(c.closureRequest.assignedAt)}`
                    : ""}
                  .
                </p>
              )}
              <p>
                Processing happens in steps on the Closure Requests page: review, assign, prepare
                the payout, then complete it once.
              </p>
            </div>
            <Button
              size="sm"
              onClick={() =>
                navigate({
                  to: "/closure-requests/$customerId",
                  params: { customerId: c.id },
                })
              }
            >
              Open closure request
            </Button>
          </div>
        </div>
      )}
      {c.closureRequest?.status === "Cancelled" && (
        <div className="mb-4 rounded-md bg-muted px-4 py-3 text-[13px]">
          <strong>
            Closure request cancelled
            {c.closureRequest.resolvedAt ? ` on ${fmtDate(c.closureRequest.resolvedAt)}` : ""}.
          </strong>{" "}
          The customer asked to close from the app on {fmtDate(c.closureRequest.requestedAt)} (
          {c.closureRequest.reason}). {c.closureRequest.resolutionNote}
        </div>
      )}
      {c.customerStatus === "Restricted" && (
        <div className="mb-4 rounded-md bg-warning-soft px-4 py-3 text-[13px]">
          <strong>Restricted: outbound activity blocked.</strong>{" "}
          {c.restriction ? (
            <>
              {c.restriction.kind} · {c.restriction.reason} · placed by{" "}
              {L.empName(c.restriction.setBy)} on {fmtDate(c.restriction.setAt)}.{" "}
              {c.restriction.note}{" "}
            </>
          ) : (
            <>Restricted before restriction records existed. </>
          )}
          The customer can still log in and receive money. Only Compliance can lift this.
        </div>
      )}
      {c.customerStatus === "Closed" && c.closure && (
        <div className="mb-4 rounded-md bg-danger-soft px-4 py-3 text-[13px]">
          <strong>Closed on {fmtDate(c.closure.closedAt)}.</strong> Reason: {c.closure.reason}.{" "}
          {c.closure.source === "Customer app request" && c.closureRequest && (
            <>Requested by the customer from the app on {fmtDate(c.closureRequest.requestedAt)}. </>
          )}
          {c.closure.payoutAmount > 0 ? (
            <>
              Remaining balance of {fmtMoney(c.closure.payoutAmount)} was paid out by Interac to{" "}
              {c.closure.payoutEmail}.{" "}
            </>
          ) : (
            <>Balances were zero at closure. </>
          )}
          {reactivationAvailable(c.closure, nowAnchored)
            ? `Reactivation on appeal is possible until ${fmtDate(new Date(new Date(c.closure.closedAt).getTime() + REACTIVATION_WINDOW_DAYS * 864e5).toISOString())} (Compliance only).`
            : "The reactivation window has passed, so this closure is permanent. A returning customer registers a new account and can reuse the same email and phone, with full KYC again."}
        </div>
      )}
      <TabBar tabs={TABS} value={tab} onChange={setTab} />
      {tab === "Overview" && <OverviewTab c={c} />}
      {tab === "Personal Information" && <PersonalTab c={c} />}
      {tab === "Accounts" && <AccountsTab c={c} />}
      {tab === "Transactions" && (
        <TransactionTable
          rows={db.transactions.filter((t) => t.customerId === c.id)}
          showCustomer={false}
        />
      )}
      {tab === "Cards" && (
        <CardTable rows={db.cards.filter((x) => x.customerId === c.id)} showCustomer={false} />
      )}
      {tab === "Membership" && <MembershipPanel customerId={c.id} />}
      {tab === "Savings Goals" && <GoalsTab c={c} />}
      {tab === "Support Cases" && (
        <CaseTable
          rows={db.supportCases.filter((s) => s.customerId === c.id)}
          showCustomer={false}
        />
      )}
      {tab === "Activity History" && <ActivityTab c={c} />}
    </>
  );
}

function OverviewTab({ c }: { c: Customer }) {
  const db = useDB();
  const accs = db.accounts.filter((a) => a.customerId === c.id);
  const ss = accs.find((a) => a.accountType === "Smart Spend");
  const sv = accs.find((a) => a.accountType === "Sense Save");
  const sub = db.subscriptions.find((s) => s.customerId === c.id);
  const cards = db.cards.filter((x) => x.customerId === c.id);
  const kyc = db.kycCases.find((k) => k.customerId === c.id);
  const open = db.supportCases.filter(
    (s) => s.customerId === c.id && !["Resolved", "Closed"].includes(s.status),
  );
  const idx = lifecycleIndex(c);
  const failed = c.customerStatus.includes("Failed");
  return (
    <div className="space-y-6">
      <Panel title="Customer lifecycle">
        <ol className="flex flex-wrap items-center gap-y-3">
          {LIFECYCLE.map((s, i) => (
            <li key={s} className="flex items-center">
              <span
                className={`flex items-center gap-2 text-[13px] ${i <= idx ? "text-foreground" : "text-muted-foreground"}`}
              >
                <span
                  className={`flex size-5 items-center justify-center rounded-full border text-[12px] font-semibold ${i < idx ? "border-foreground bg-foreground text-background" : i === idx ? (failed ? "border-danger text-danger" : "border-primary text-primary") : ""}`}
                >
                  {i + 1}
                </span>
                {s}
              </span>
              {i < LIFECYCLE.length - 1 && (
                <span className={`mx-3 h-px w-8 ${i < idx ? "bg-foreground" : "bg-border"}`} />
              )}
            </li>
          ))}
        </ol>
        <p className="mt-3 text-[13px] text-muted-foreground">
          Current status: <StatusBadge status={c.customerStatus} />{" "}
          {activationBlocker(c, db.accounts) &&
          c.customerStatus !== "Active" &&
          c.customerStatus !== "Restricted" &&
          c.customerStatus !== "Closed" ? (
            <span className="ml-1">- {activationBlocker(c, db.accounts)}</span>
          ) : null}
        </p>
      </Panel>
      <div className="customer-summary grid divide-y overflow-hidden rounded-lg border bg-card md:grid-cols-2 xl:grid-cols-3">
        <Panel title="Registration & verification">
          <KV
            cols={1}
            items={[
              ["Email", <StatusBadge status={c.emailVerified ? "Verified" : "Unverified"} />],
              ["Phone", <StatusBadge status={c.phoneVerified ? "Verified" : "Unverified"} />],
              ["Onboarding", <StatusBadge status={c.onboardingStatus} />],
            ]}
          />
        </Panel>
        <Panel
          title="KYC"
          actions={
            <Link
              to="/onboarding/$customerId"
              params={{ customerId: c.id }}
              className="text-[13px] text-primary"
            >
              Case →
            </Link>
          }
        >
          <KV
            cols={1}
            items={[
              ["Status", <StatusBadge status={c.kycStatus} />],
              ["Provider ref", kyc ? <Mono>{kyc.providerReference}</Mono> : "-"],
              ["Last update", fmtDateTime(kyc?.lastUpdated)],
            ]}
          />
        </Panel>
        <Panel title="Smart Spend">
          {ss ? (
            <KV
              cols={1}
              items={[
                ["Status", <StatusBadge status={ss.accountStatus} />],
                ["Account", ss.maskedAccountIdentifier ?? "Pending"],
                ["Available", fmtMoney(ss.availableBalance)],
              ]}
            />
          ) : (
            <p className="text-muted-foreground">Not issued</p>
          )}
        </Panel>
        <Panel title="Sense Save">
          {sv ? (
            <KV
              cols={1}
              items={[
                ["Status", <StatusBadge status={sv.accountStatus} />],
                ["Account", sv.maskedAccountIdentifier ?? "Pending"],
                ["Available", fmtMoney(sv.availableBalance)],
              ]}
            />
          ) : (
            <p className="text-muted-foreground">Not issued</p>
          )}
        </Panel>
        <Panel title="Current plan">
          <KV
            cols={1}
            items={[
              ["Plan", <PlanBadge plan={sub?.plan} />],
              ["Status", sub ? <StatusBadge status={sub.subscriptionStatus} /> : "-"],
              ["Monthly fee", sub ? fmtMoney(sub.monthlyPrice) : "-"],
            ]}
          />
        </Panel>
        <Panel title="Cards">
          <KV
            cols={1}
            items={[
              ["Total", cards.length],
              ["Active", cards.filter((x) => x.cardStatus === "Active").length],
              [
                "In fulfillment",
                cards.filter(
                  (x) =>
                    x.cardStatus === "Awaiting Manufacturing" || x.cardStatus === "In Production",
                ).length,
              ],
            ]}
          />
        </Panel>
        <Panel title="Open support cases" className="md:col-span-2">
          {open.length === 0 ? (
            <p className="text-muted-foreground">No open cases.</p>
          ) : (
            <ul className="space-y-1.5">
              {open.map((s) => (
                <li key={s.id}>
                  <Link
                    to="/support/$caseId"
                    params={{ caseId: s.id }}
                    className="flex items-center gap-2 hover:underline"
                  >
                    <Mono>{s.caseReference}</Mono>
                    <span className="truncate">{s.subject}</span>
                    <StatusBadge status={s.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

const LABELS: Record<string, string> = {
  firstName: "First name",
  lastName: "Last name",
  email: "Email address",
  phone: "Phone number",
  address: "Residential address",
  city: "City",
  province: "Province",
  postalCode: "Postal code",
  dateOfBirth: "Date of birth",
  maritalStatus: "Marital status",
  employmentType: "Employment type",
  occupation: "Occupation",
  industry: "Industry",
  annualIncome: "Annual income",
};

function PersonalTab({ c }: { c: Customer }) {
  const canEdit = usePermission("customers.edit");
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Record<EditableField, string>>(
    () =>
      Object.fromEntries(EDITABLE_FIELDS.map((k) => [k, String(c[k])])) as Record<
        EditableField,
        string
      >,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});

  const validate = () => {
    const e: Record<string, string> = {};
    if (!form.firstName.trim()) e.firstName = "Required";
    if (!form.lastName.trim()) e.lastName = "Required";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email)) e.email = "Enter a valid email address";
    if (form.phone.replace(/\D/g, "").length < 10) e.phone = "Enter a valid phone number";
    if (!/^[A-Z]{2}$/.test(form.province)) e.province = "Use a 2-letter province code";
    if (isNaN(Number(form.annualIncome)) || Number(form.annualIncome) < 0)
      e.annualIncome = "Enter a positive number";
    setErrors(e);
    return !Object.keys(e).length;
  };
  const save = async () => {
    if (!validate()) return;
    const patch = { ...form, annualIncome: Number(form.annualIncome) };
    if (
      await run(
        () => operations.updateCustomer(c.id, patch),
        "Customer information updated. Audit event recorded",
      )
    )
      setEditing(false);
  };

  if (!editing) {
    return (
      <Panel
        title="Personal information"
        actions={
          canEdit ? (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          ) : (
            <span className="text-[13px] text-muted-foreground">Read-only for your role</span>
          )
        }
      >
        <KV
          cols={3}
          items={[
            ["First name", c.firstName],
            ["Last name", c.lastName],
            ["Email address", c.email],
            ...(c.signupEmail !== c.email
              ? ([["Sign-up email (on record)", c.signupEmail]] as [string, string][])
              : []),
            ["Phone number", c.phone],
            ["Residential address", c.address],
            ["City", c.city],
            ["Province", c.province],
            ["Postal code", c.postalCode],
            ["Date of birth", fmtDate(c.dateOfBirth)],
            ["Marital status", c.maritalStatus],
            ["Employment type", c.employmentType],
            ["Occupation", c.occupation],
            ["Industry", c.industry],
            ["Annual income", fmtMoney(c.annualIncome)],
          ]}
        />
        <p className="mt-4 text-[13px] text-muted-foreground">
          Passwords, authentication PINs, biometric credentials and security answers are never
          displayed.
        </p>
      </Panel>
    );
  }
  return (
    <Panel title="Edit personal information">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {EDITABLE_FIELDS.map((k) => (
          <div key={k} className="space-y-1">
            <Label htmlFor={k}>{LABELS[k]}</Label>
            <Input
              id={k}
              value={form[k]}
              onChange={(e) => setForm({ ...form, [k]: e.target.value })}
              aria-invalid={!!errors[k]}
            />
            {errors[k] && <p className="text-[13px] text-danger">{errors[k]}</p>}
          </div>
        ))}
        <div className="space-y-1">
          <Label>Date of birth</Label>
          <Input value={fmtDate(c.dateOfBirth)} disabled />
          <p className="text-[12px] text-muted-foreground">
            Identity field. Changes require KYC re-verification.
          </p>
        </div>
      </div>
      <p className="mt-3 text-[13px] text-muted-foreground">
        Email and phone stay verified when support changes them: make the change only after the
        customer has passed identity verification on the call or chat, and no re-KYC is required.
        Customers can also update both in the app with OTP. The email used at sign-up stays on
        record either way.
      </p>
      <div className="mt-4 flex gap-2">
        <Button onClick={save}>Save changes</Button>
        <Button
          variant="outline"
          onClick={() => {
            setEditing(false);
            setErrors({});
          }}
        >
          Cancel
        </Button>
      </div>
    </Panel>
  );
}

function AccountsTab({ c }: { c: Customer }) {
  const db = useDB();
  const accs = db.accounts.filter((a) => a.customerId === c.id);
  if (!accs.length)
    return (
      <div className="panel">
        <EmptyState
          title="No banking accounts"
          description="Accounts are issued after KYC approval."
        />
      </div>
    );
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {accs.map((a) => {
        const recent = db.transactions.filter((t) => t.accountId === a.id).slice(0, 4);
        return (
          <Panel
            key={a.id}
            title={a.accountType}
            actions={
              <Link
                to="/accounts/$accountId"
                params={{ accountId: a.id }}
                className="text-[13px] font-medium text-primary"
              >
                Open account →
              </Link>
            }
          >
            <KV
              items={[
                ["Account", a.maskedAccountIdentifier ?? "Pending"],
                ["Status", <StatusBadge status={a.accountStatus} />],
                ["Opened", fmtDate(a.openingDate)],
                ["Available balance", fmtMoney(a.availableBalance)],
                ["Restrictions", a.restrictions.length ? a.restrictions.join("; ") : "None"],
              ]}
            />
            <div className="mt-4 border-t pt-3">
              <div className="eyebrow mb-2">Recent activity</div>
              {recent.length ? (
                recent.map((t) => (
                  <Link
                    key={t.id}
                    to="/transactions/$transactionId"
                    params={{ transactionId: t.id }}
                    className="flex justify-between py-1 text-[13px] hover:underline"
                  >
                    <span className="truncate">{t.description}</span>
                    <Amount value={t.amount} direction={t.direction} />
                  </Link>
                ))
              ) : (
                <p className="text-[13px] text-muted-foreground">No transactions yet.</p>
              )}
            </div>
          </Panel>
        );
      })}
    </div>
  );
}

export function MembershipPanel({ customerId }: { customerId: string }) {
  const db = useDB();
  const L = lookup(db);
  const canManage = usePermission("subscriptions.manage");
  const canCard = usePermission("cards.replace");
  const [design, setDesign] = useState<CardDesign>("Classic");
  const sub = db.subscriptions.find((s) => s.customerId === customerId);
  if (!sub)
    return (
      <div className="panel">
        <EmptyState
          title="No subscription"
          description="A plan is selected once accounts are issued and setup begins."
        />
      </div>
    );
  const cust = db.customers.find((x) => x.id === customerId);
  const restricted = cust?.customerStatus === "Restricted";
  const physical = db.cards.filter((x) => x.customerId === customerId && x.cardType === "Physical");
  const billing = db.transactions.filter(
    (t) => t.customerId === customerId && t.transactionType === "Plan Fee",
  );
  const target = sub.plan === "Plus" ? "Everyday" : "Plus";
  return (
    <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
      <div className="space-y-6">
        <Panel
          title="Current membership"
          actions={
            canManage &&
            sub.subscriptionStatus !== "Canceled" &&
            !restricted && (
              <ActionDialog
                trigger={
                  <Button size="sm" variant="outline">
                    {target === "Plus" ? "Upgrade to Plus" : "Downgrade to Everyday"}
                  </Button>
                }
                title={`Change plan to Renda ${target}`}
                description={
                  target === "Plus"
                    ? "Renda Plus is CAD $9.96/month, charged to Smart Spend immediately. If the fee cannot be collected, the upgrade does not go ahead and the customer stays on Everyday. A physical card selection will be required if none exists."
                    : "Downgrading removes the monthly fee. A physical card that has already been issued is not affected: it stays active and keeps working on Everyday."
                }
                reasonLabel="Note (reason for change)"
                minReason={5}
                simulated
                onConfirm={(r) => operations.changePlan(customerId, target, r)}
                success={`Plan changed to ${target}`}
                confirmLabel="Change plan"
              />
            )
          }
        >
          <KV
            cols={3}
            items={[
              ["Plan", <PlanBadge plan={sub.plan} />],
              ["Status", <StatusBadge status={sub.subscriptionStatus} />],
              ["Monthly fee", `${fmtMoney(sub.monthlyPrice)} ${sub.currency}`],
              ["Start date", fmtDate(sub.startDate)],
              ["Next billing", fmtDate(sub.nextBillingDate)],
              ["Latest billing", <StatusBadge status={sub.latestBillingStatus} />],
              ...(sub.billingOutstandingSince
                ? ([
                    ["Fee outstanding since", fmtDate(sub.billingOutstandingSince)],
                    ["Failed attempts", String(sub.billingRetryCount)],
                    ["Downgrades if unpaid", fmtDate(sub.nextBillingDate)],
                  ] as [string, ReactNode][])
                : []),
            ]}
          />
          {restricted && (
            <p className="mt-3 text-[13px] text-muted-foreground">
              Plan changes and billing are paused while this customer is restricted. They resume
              when the restriction is lifted.
            </p>
          )}
        </Panel>
        <Panel title="Card selection & setup requirements">
          {sub.cardSelectionRequired ? (
            <div className="space-y-3">
              <p className="text-[14px]">
                <StatusBadge status="Pending" />{" "}
                <span className="ml-1">Physical card design not yet selected by the customer.</span>
              </p>
              {canCard ? (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <Label htmlFor="design">Customer's selected design</Label>
                    <SelectField
                      id="design"
                      value={design}
                      onChange={(e) => setDesign(e.target.value as CardDesign)}
                      className="h-9 rounded-md border bg-card px-2"
                    >
                      {CARD_DESIGNS.map((d) => (
                        <option key={d}>{d}</option>
                      ))}
                    </SelectField>
                  </div>
                  <Button
                    onClick={() =>
                      run(
                        () => operations.recordCardSelection(customerId, design),
                        `${design} card order created`,
                      )
                    }
                  >
                    Record selection & create order
                  </Button>
                </div>
              ) : (
                <p className="text-[13px] text-muted-foreground">
                  Your role cannot record card selections.
                </p>
              )}
              <p className="text-[13px] text-muted-foreground">
                Record only a design the customer confirmed. Duplicate initial orders are blocked.
              </p>
            </div>
          ) : physical.length ? (
            <ul className="space-y-1">
              {physical.map((p) => (
                <li key={p.id}>
                  <Link to="/cards/$cardId" params={{ cardId: p.id }} className="hover:underline">
                    {p.cardDesign} •••• {p.last4}
                  </Link>{" "}
                  <StatusBadge status={p.cardStatus} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">
              {sub.plan === "Everyday"
                ? "Everyday members receive a virtual card."
                : "No outstanding requirements."}
            </p>
          )}
        </Panel>
        <Panel title="Billing records">
          {billing.length ? (
            billing.map((t) => (
              <Link
                key={t.id}
                to="/transactions/$transactionId"
                params={{ transactionId: t.id }}
                className="flex justify-between py-1 hover:underline"
              >
                <span>
                  {fmtDate(t.timestamp)} · {t.description}
                </span>
                <span className="flex gap-2">
                  <Amount value={t.amount} /> <StatusBadge status={t.status} />
                </span>
              </Link>
            ))
          ) : (
            <p className="text-muted-foreground">No billing records on file.</p>
          )}
        </Panel>
      </div>
      <Panel title="Plan history">
        <ol className="space-y-3">
          {[...sub.history].reverse().map((h, i) => (
            <li key={i} className="border-l-2 pl-3">
              <div className="text-[14px] font-medium">
                {h.from ? `${h.from} → ${h.to}` : `Started on ${h.to}`}
              </div>
              <div className="text-[13px] text-muted-foreground">
                {fmtDateTime(h.at)} · {L.empName(h.by)}
              </div>
              <div className="text-[13px]">{h.note}</div>
            </li>
          ))}
        </ol>
        {sub.billingOutstandingSince && (
          <div className="mt-4">
            <SimulatedNote>
              Plus fee unpaid since {fmtDate(sub.billingOutstandingSince)}. The plan stays on Plus
              while the billing system runs its retries. If the fee is still unpaid at the new
              billing date ({fmtDate(sub.nextBillingDate)}), the plan downgrades to Everyday. Record
              renewal attempts from Plans &amp; Subscriptions.
            </SimulatedNote>
          </div>
        )}
      </Panel>
    </div>
  );
}

function GoalsTab({ c }: { c: Customer }) {
  const db = useDB();
  const goals = db.goals.filter((g) => g.customerId === c.id);
  if (!goals.length)
    return (
      <div className="panel">
        <EmptyState
          title="No savings goals"
          description="Customers create goals with Alfie in the Renda app."
        />
      </div>
    );
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {goals.map((g) => (
        <Panel key={g.id} title={g.goalName} actions={<StatusBadge status={g.status} />}>
          <div className="mb-2 flex justify-between text-[13px]">
            <span>
              {g.currentAmount == null ? "Progress unavailable" : fmtMoney(g.currentAmount)}
            </span>
            <span className="text-muted-foreground">of {fmtMoney(g.targetAmount)}</span>
          </div>
          <Progress
            value={g.currentAmount == null ? 0 : (g.currentAmount / g.targetAmount) * 100}
            className="h-1.5"
          />
          <p className="mt-3 text-[13px] text-muted-foreground">
            Created {fmtDate(g.createdAt)} · Sense Save
          </p>
        </Panel>
      ))}
    </div>
  );
}

function ActivityTab({ c }: { c: Customer }) {
  const db = useDB();
  const [type, setType] = useState("all");
  const [days, setDays] = useState("all");
  const ev = db.activity.filter(
    (a) =>
      a.customerId === c.id &&
      (type === "all" || a.type === type) &&
      (days === "all" || Date.now() - new Date(a.timestamp).getTime() <= Number(days) * 864e5),
  );
  return (
    <Panel
      title="Activity history"
      actions={
        <div className="flex gap-2">
          <SelectField
            aria-label="Event type"
            value={type}
            onChange={(e) => setType(e.target.value)}
            className="h-10 w-auto max-w-full rounded-md border bg-card px-3 text-[13px]"
          >
            <option value="all">All events</option>
            {[
              "Registration",
              "Verification",
              "KYC",
              "Accounts",
              "Membership",
              "Cards",
              "Support",
              "Profile",
            ].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </SelectField>
          <SelectField
            aria-label="Date range"
            value={days}
            onChange={(e) => setDays(e.target.value)}
            className="h-10 w-auto max-w-full rounded-md border bg-card px-3 text-[13px]"
          >
            <option value="all">Any time</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </SelectField>
        </div>
      }
    >
      {ev.length === 0 ? (
        <EmptyState title="No events" />
      ) : (
        <ol className="relative space-y-3 border-l pl-4">
          {ev.map((a) => (
            <li key={a.id} className="relative">
              <span className="absolute -left-[21px] top-1.5 size-2 rounded-full border-2 border-card bg-foreground/40" />
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="rounded bg-secondary px-1.5 text-[12px] text-muted-foreground">
                  {a.type}
                </span>
                {a.link ? (
                  <Link
                    to={a.link.to}
                    params={a.link.params}
                    className="text-[14px] hover:underline"
                  >
                    {a.description}
                  </Link>
                ) : (
                  <span className="text-[14px]">{a.description}</span>
                )}
              </div>
              <div className="text-[12px] text-muted-foreground">{fmtDateTime(a.timestamp)}</div>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
