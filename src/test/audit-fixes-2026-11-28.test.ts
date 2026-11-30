// Audit fixes (user, 2026-11-28): KYC and issuance actions can never
// resurrect a Closed customer; completing a closure adopts a step-2
// closure payout into the closure record instead of overwriting it; a
// draft manufacturing batch can be cancelled, returning its orders to
// the eligible pool without deleting the requests; reactivation is a
// working fresh start (Everyday reset, card selection reopened, every
// account restored to its last known status).
import { describe, expect, it } from "vitest";
import { localOperations, syncDirectory } from "@/services/actions";
import { getState } from "@/services/store";
import { EMPLOYEES } from "@/data/demo/seed";
import { attentionQueue } from "@/services/selectors";
import { payableBalance as payable } from "@/services/rules";

const asAdmin = () => syncDirectory("emp_01", EMPLOYEES);
const cust = (id: string) => getState().customers.find((c) => c.id === id)!;

// Closures complete through the request process (user, 2026-11-29):
// restrict the account, request the closure, assign it, send the
// payout if a balance is payable, then process it.
const closeViaRequest = async (customerId: string, note: string) => {
  const start = cust(customerId);
  if (start.customerStatus !== "Restricted" && start.customerStatus !== "Closed") {
    await localOperations.restrictCustomer(
      customerId,
      "Operational Freeze",
      "Customer request",
      note,
    );
  }
  const open =
    cust(customerId).closureRequest?.status === "Pending" ||
    cust(customerId).closureRequest?.status === "In Progress";
  if (!open) {
    await localOperations.createClosureRequest(customerId, {
      reason: "Customer request",
      note,
    });
  }
  if (cust(customerId).closureRequest!.status === "Pending") {
    await localOperations.assignClosureRequest(customerId, "emp_01", "");
  }
  if (
    !cust(customerId).closureRequest!.payoutSentAt &&
    payable(getState().accounts, customerId) > 0.009
  ) {
    await localOperations.sendClosurePayout(customerId, {
      payoutEmail: cust(customerId).closureRequest!.payoutEmail,
    });
  }
  await localOperations.processClosureRequest(customerId);
};

describe("audit fixes 2026-11-28", () => {
  it("KYC actions refuse a closed customer instead of resurrecting them", async () => {
    asAdmin();
    const pending = getState().customers.find(
      (c) => c.kycStatus === "Pending" && c.customerStatus !== "Closed",
    )!;
    await closeViaRequest(pending.id, "Customer asked to close before finishing KYC.");
    expect(cust(pending.id).customerStatus).toBe("Closed");
    await expect(localOperations.escalateKyc(pending.id, "Needs a look")).rejects.toThrow(/closed/);
    expect(cust(pending.id).customerStatus).toBe("Closed");
  });

  it("completing a closure adopts the step-2 payout into the closure record", async () => {
    asAdmin();
    const owen = getState().customers.find((c) => c.firstName === "Owen")!;
    const due = payable(getState().accounts, owen.id);
    expect(due).toBeGreaterThan(0);
    await localOperations.assignClosureRequest(owen.id, "emp_01", "");
    await localOperations.sendClosurePayout(owen.id, {
      payoutEmail: owen.closureRequest!.payoutEmail,
    });
    const sent = cust(owen.id).closureRequest!;
    expect(sent.payoutReference).toBeTruthy();

    await localOperations.processClosureRequest(owen.id);
    const closed = cust(owen.id);
    expect(closed.customerStatus).toBe("Closed");
    expect(closed.closure!.payoutAmount).toBeCloseTo(due, 2);
    expect(closed.closure!.payoutEmail).toBe(sent.payoutEmail);
    expect(closed.closureRequest!.status).toBe("Processed");
    // The step-2 reference survives; it is not overwritten with null.
    expect(closed.closureRequest!.payoutReference).toBe(sent.payoutReference);
    const payouts = getState().transfers.filter(
      (t) =>
        t.senderCustomerId === owen.id && (t.counterpartyLabel ?? "").startsWith("Closure payout"),
    );
    expect(payouts).toHaveLength(1);
  });

  it("cancelling a draft batch returns its orders to the eligible pool", async () => {
    asAdmin();
    const eligible = getState().cardOrders.filter((o) => o.orderStatus === "Eligible");
    expect(eligible.length).toBeGreaterThanOrEqual(1);
    const picked = eligible.slice(0, 2).map((o) => o.id);
    const { id } = await localOperations.createBatch(picked);
    expect(getState().batches.find((b) => b.id === id)!.status).toBe("Draft");

    await localOperations.cancelBatch(id, "Created by mistake, wrong week.");
    const batch = getState().batches.find((b) => b.id === id)!;
    expect(batch.status).toBe("Canceled");
    for (const oid of picked) {
      const o = getState().cardOrders.find((x) => x.id === oid)!;
      expect(o.orderStatus).toBe("Eligible");
      expect(o.manufacturingBatchId).toBeNull();
    }
    // The cancelled batch no longer flags in the attention queue.
    expect(attentionQueue(getState()).some((i) => i.id === `q_bat_${id}`)).toBe(false);
    // And a cancelled batch cannot be cancelled again.
    await expect(localOperations.cancelBatch(id, "Again by mistake.")).rejects.toThrow(/draft/);
  });

  it("reactivation resets the plan, reopens card selection and restores account statuses", async () => {
    asAdmin();
    const plus = getState().customers.find(
      (c) =>
        c.customerStatus === "Active" &&
        getState().subscriptions.some((s) => s.customerId === c.id && s.plan === "Plus"),
    )!;
    await closeViaRequest(plus.id, "Closing to test the reactivation reset.");
    expect(getState().subscriptions.find((s) => s.customerId === plus.id)!.subscriptionStatus).toBe(
      "Canceled",
    );
    await localOperations.reactivateCustomer(plus.id, "Appeal approved by Compliance.");
    const sub = getState().subscriptions.find((s) => s.customerId === plus.id)!;
    expect(sub.plan).toBe("Everyday");
    expect(sub.subscriptionStatus).toBe("Active");
    expect(sub.cardSelectionRequired).toBe(true);
    expect(sub.billingOutstandingSince).toBeNull();
    expect(cust(plus.id).customerStatus).toBe("Active");
  });

  it("cancelling a request after its payout records that the money already left", async () => {
    asAdmin();
    const lea = getState().customers.find((c) => c.firstName === "Léa")!;
    expect(lea.closureRequest?.status).toBe("In Progress");
    const due = payable(getState().accounts, lea.id);
    expect(due).toBeGreaterThan(0);
    await localOperations.sendClosurePayout(lea.id, {
      payoutEmail: lea.closureRequest!.payoutEmail,
    });
    await localOperations.cancelClosureRequest(lea.id, "Customer decided to stay after all.");
    const req = cust(lea.id).closureRequest!;
    expect(req.status).toBe("Cancelled");
    expect(req.resolutionNote).toContain("already sent by Interac");
    expect(req.resolutionNote).toContain(due.toFixed(2));
    const auditEntry = getState().audit.find(
      (a) => a.action === "Closure request cancelled" && a.entityId === lea.id,
    )!;
    expect(auditEntry.details).toContain("already sent by Interac");
    // The account was not closed and the payout was not undone.
    expect(cust(lea.id).customerStatus).not.toBe("Closed");
  });

  it("a no-change support case save is rejected and writes no audit entry", async () => {
    asAdmin();
    const sc = getState().supportCases.find(
      (x) => x.status !== "Resolved" && x.status !== "Closed",
    )!;
    const auditBefore = getState().audit.length;
    await expect(localOperations.updateCase(sc.id, { status: sc.status })).rejects.toThrow(
      /No changes to save/,
    );
    expect(getState().audit.length).toBe(auditBefore);
  });

  it("reactivation restores pre-issuance account shells instead of activating them", async () => {
    asAdmin();
    const failed = getState().customers.find(
      (c) => c.accountIssuanceStatus === "Failed" && c.customerStatus !== "Closed",
    )!;
    const shellsBefore = getState()
      .accounts.filter((a) => a.customerId === failed.id)
      .map((a) => [a.id, a.accountStatus] as const);
    expect(shellsBefore.length).toBeGreaterThan(0);
    await closeViaRequest(failed.id, "Closing a customer whose issuance never completed.");
    await localOperations.reactivateCustomer(failed.id, "Appeal approved by Compliance.");
    for (const [accountId, status] of shellsBefore) {
      const a = getState().accounts.find((x) => x.id === accountId)!;
      expect(a.accountStatus).toBe(status);
    }
  });

  // Runs last: the reset replaces the whole dataset for this file.
  it("a demo reset puts a trace entry at the head of the fresh audit log", async () => {
    asAdmin();
    await localOperations.resetDemoData();
    const audit = getState().audit;
    // The seed carries its own history; the reset entry sits on top of
    // it, newest first, naming the employee who performed the reset.
    expect(audit[0].action).toBe("Demo data reset");
    expect(audit[0].employeeId).toBe("emp_01");
    expect(audit[0].details).toContain("reset to the seeded state");
  });
});
