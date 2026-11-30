// Permission denial matrix (2026-11-29): the money-moving and
// lifecycle operations must refuse roles that lack their permission,
// at the service layer, and every refusal must leave a Denied audit
// entry. Positive control at the end: the same Interac cancel succeeds
// for a role that does hold the permission.
import { describe, expect, it } from "vitest";
import { localOperations, syncDirectory } from "@/services/actions";
import { getState } from "@/services/store";
import { PermissionError } from "@/services/permissions";
import { EMPLOYEES } from "@/data/demo/seed";

const asAnalyst = () => syncDirectory("emp_07", EMPLOYEES); // Read-Only Analyst
const asSupport = () => syncDirectory("emp_02", EMPLOYEES); // Customer Support
const asCompliance = () => syncDirectory("emp_04", EMPLOYEES); // Compliance

const anyCustomer = () => getState().customers.find((c) => c.customerStatus === "Active")!;
const anyCard = () => getState().cards[0]!;
const pendingInterac = () =>
  getState().transfers.find((t) => t.transferType === "Interac" && t.status === "Pending")!;

describe("permission denials for money and lifecycle operations", () => {
  it("Read-Only Analyst is refused by every money and lifecycle operation", async () => {
    asAnalyst();
    const c = anyCustomer();
    const note = "Denial matrix test note";
    await expect(localOperations.changePlan(c.id, "Plus", note)).rejects.toBeInstanceOf(
      PermissionError,
    );
    await expect(localOperations.recordRenewalAttempt(c.id, true)).rejects.toBeInstanceOf(
      PermissionError,
    );
    await expect(localOperations.downgradeForNonPayment(c.id)).rejects.toBeInstanceOf(
      PermissionError,
    );
    await expect(
      localOperations.cancelInteracTransfer(pendingInterac().id, "Asked by sender"),
    ).rejects.toBeInstanceOf(PermissionError);
    await expect(
      localOperations.restrictCustomer(c.id, "Operational Freeze", "Suspected fraud", note),
    ).rejects.toBeInstanceOf(PermissionError);
    await expect(localOperations.liftRestriction(c.id, note)).rejects.toBeInstanceOf(
      PermissionError,
    );
    await expect(localOperations.recordCardActivation(anyCard().id)).rejects.toBeInstanceOf(
      PermissionError,
    );
    await expect(localOperations.runCashbackPayout()).rejects.toBeInstanceOf(PermissionError);
    await expect(
      localOperations.createClosureRequest(c.id, { reason: "Customer request", note }),
    ).rejects.toBeInstanceOf(PermissionError);

    // Every refusal was written to the audit log as Denied.
    const denied = getState().audit.filter((a) => a.outcome === "Denied");
    expect(denied.length).toBeGreaterThanOrEqual(9);
    expect(denied.every((a) => (a.details ?? "").includes("Read-Only Analyst"))).toBe(true);
  });

  it("Customer Support cannot lift a restriction: lifting is Compliance-only", async () => {
    asSupport();
    const c = anyCustomer();
    await expect(
      localOperations.liftRestriction(c.id, "Trying to lift as support"),
    ).rejects.toBeInstanceOf(PermissionError);
  });

  it("each restriction kind belongs to its own team (user, 2026-11-29)", async () => {
    const note = "Restriction ownership test note";
    // Compliance cannot place an operational freeze: freezes are
    // Customer Support's (and Banking Operations').
    asCompliance();
    const a = anyCustomer();
    await expect(
      localOperations.restrictCustomer(a.id, "Operational Freeze", "Suspected fraud", note),
    ).rejects.toBeInstanceOf(PermissionError);
    // But a compliance hold is exactly Compliance's action.
    await localOperations.restrictCustomer(a.id, "Compliance Hold", "AML review", note);
    expect(getState().customers.find((c) => c.id === a.id)!.restriction?.kind).toBe(
      "Compliance Hold",
    );

    // Customer Support cannot place a compliance hold.
    asSupport();
    const b = anyCustomer();
    await expect(
      localOperations.restrictCustomer(b.id, "Compliance Hold", "AML review", note),
    ).rejects.toBeInstanceOf(PermissionError);
    // But an operational freeze is exactly Support's action.
    await localOperations.restrictCustomer(b.id, "Operational Freeze", "Suspected fraud", note);
    expect(getState().customers.find((c) => c.id === b.id)!.restriction?.kind).toBe(
      "Operational Freeze",
    );
  });

  it("Customer Support cannot open card manufacturing (user, 2026-11-29)", async () => {
    asSupport();
    const order = getState().cardOrders.find((o) => o.orderStatus === "Eligible")!;
    await expect(localOperations.createBatch([order.id])).rejects.toBeInstanceOf(PermissionError);
  });

  it("positive control: Support can cancel a pending Interac transfer", async () => {
    asSupport();
    const t = pendingInterac();
    await localOperations.cancelInteracTransfer(t.id, "Sender asked to cancel");
    expect(getState().transfers.find((x) => x.id === t.id)!.status).toBe("Canceled");
  });
});
