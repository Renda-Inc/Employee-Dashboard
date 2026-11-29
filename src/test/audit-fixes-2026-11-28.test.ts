// Audit fixes (user, 2026-11-28): KYC and issuance actions can never
// resurrect a Closed customer; a direct admin close adopts a step-2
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

describe("audit fixes 2026-11-28", () => {
  it("KYC actions refuse a closed customer instead of resurrecting them", async () => {
    asAdmin();
    const pending = getState().customers.find(
      (c) => c.kycStatus === "Pending" && c.customerStatus !== "Closed",
    )!;
    await localOperations.closeCustomer(pending.id, {
      reason: "Customer request",
      note: "Customer asked to close before finishing KYC.",
      payoutEmail: pending.email,
    });
    expect(cust(pending.id).customerStatus).toBe("Closed");
    await expect(localOperations.escalateKyc(pending.id, "Needs a look")).rejects.toThrow(/closed/);
    expect(cust(pending.id).customerStatus).toBe("Closed");
  });

  it("a direct close adopts the step-2 payout into the closure record", async () => {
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

    await localOperations.closeCustomer(owen.id, {
      reason: "Customer request",
      note: "Closing directly from the profile after the payout was sent.",
      payoutEmail: owen.email,
    });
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
    await localOperations.closeCustomer(plus.id, {
      reason: "Customer request",
      note: "Closing to test the reactivation reset.",
      payoutEmail: plus.email,
    });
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

  it("reactivation restores pre-issuance account shells instead of activating them", async () => {
    asAdmin();
    const failed = getState().customers.find(
      (c) => c.accountIssuanceStatus === "Failed" && c.customerStatus !== "Closed",
    )!;
    const shellsBefore = getState()
      .accounts.filter((a) => a.customerId === failed.id)
      .map((a) => [a.id, a.accountStatus] as const);
    expect(shellsBefore.length).toBeGreaterThan(0);
    await localOperations.closeCustomer(failed.id, {
      reason: "Failed KYC",
      note: "Closing a customer whose issuance never completed.",
      payoutEmail: failed.email,
    });
    await localOperations.reactivateCustomer(failed.id, "Appeal approved by Compliance.");
    for (const [accountId, status] of shellsBefore) {
      const a = getState().accounts.find((x) => x.id === accountId)!;
      expect(a.accountStatus).toBe(status);
    }
  });
});
