// Closure payout is its own step (user, 2026-11-28): step 2 sends the
// balance out by Interac (always automatic; a security answer can be
// set for a customer without autodeposit), and step 3 completes the
// closure only after the payout has been sent, or straight away when
// the balance is zero. The payout can never be sent twice, and the
// closure never creates a second one.
import { describe, expect, it } from "vitest";
import { localOperations, syncDirectory } from "@/services/actions";
import { getState } from "@/services/store";
import { EMPLOYEES } from "@/data/demo/seed";
import { closurePayableTotal, payableBalance } from "@/services/rules";

describe("closure request payout flow", () => {
  it("gates step 3 on the step 2 payout and pays exactly once", async () => {
    syncDirectory("emp_01", EMPLOYEES);
    const owen = getState().customers.find((c) => c.firstName === "Owen")!;
    expect(owen.closureRequest?.status).toBe("Pending");
    // What Owen is owed is his balances plus the interest and cashback
    // he has accrued (user, 2026-12-05); the payout pays all of it.
    const due = closurePayableTotal(getState(), owen.id);
    expect(due).toBeGreaterThan(0);
    expect(due).toBeGreaterThan(payableBalance(getState().accounts, owen.id));

    // Step 3 is locked before the request is even assigned.
    await expect(localOperations.processClosureRequest(owen.id)).rejects.toThrow(/step 1/);

    await localOperations.assignClosureRequest(owen.id, "emp_01", "");

    // Still locked: the payout has not been sent.
    await expect(localOperations.processClosureRequest(owen.id)).rejects.toThrow(/step 2/);

    // A security answer is always required (user, 2026-12-05): the
    // payout cannot be sent without one, whoever the customer is.
    await expect(
      localOperations.sendClosurePayout(owen.id, {
        payoutEmail: owen.closureRequest!.payoutEmail,
        securityAnswer: "",
      }),
    ).rejects.toThrow(/security answer is required/);

    await localOperations.sendClosurePayout(owen.id, {
      payoutEmail: owen.closureRequest!.payoutEmail,
      securityAnswer: "maple-leaf",
    });

    const mid = getState();
    const reqMid = mid.customers.find((c) => c.id === owen.id)!.closureRequest!;
    expect(reqMid.payoutSentAt).toBeTruthy();
    expect(reqMid.payoutSecurityAnswer).toBe("maple-leaf");
    expect(reqMid.payoutAmount).toBeCloseTo(due, 2);
    expect((reqMid.payoutInterest ?? 0) + (reqMid.payoutCashback ?? 0)).toBeGreaterThan(0);
    expect(payableBalance(mid.accounts, owen.id)).toBe(0);
    // The account is NOT closed yet: the payout is its own step.
    expect(mid.customers.find((c) => c.id === owen.id)!.customerStatus).not.toBe("Closed");

    // The payout cannot be sent twice.
    await expect(
      localOperations.sendClosurePayout(owen.id, {
        payoutEmail: reqMid.payoutEmail,
        securityAnswer: "maple-leaf",
      }),
    ).rejects.toThrow(/already sent/);

    await localOperations.processClosureRequest(owen.id);

    const after = getState();
    const closed = after.customers.find((c) => c.id === owen.id)!;
    expect(closed.customerStatus).toBe("Closed");
    expect(closed.closure?.payoutAmount).toBeCloseTo(due, 2);
    expect(closed.closureRequest?.status).toBe("Processed");
    expect(closed.closureRequest?.processingMethod).toBe("Automated");
    const payoutTransfers = after.transfers.filter(
      (t) =>
        t.senderCustomerId === owen.id && (t.counterpartyLabel ?? "").startsWith("Closure payout"),
    );
    expect(payoutTransfers.length).toBe(1);
  });

  it("completes a zero-balance closure with no payout at all", async () => {
    syncDirectory("emp_01", EMPLOYEES);
    const noah = getState().customers.find((c) => c.firstName === "Noah")!;
    expect(payableBalance(getState().accounts, noah.id)).toBe(0);

    await localOperations.assignClosureRequest(noah.id, "emp_01", "");
    await expect(
      localOperations.sendClosurePayout(noah.id, {
        payoutEmail: noah.closureRequest!.payoutEmail,
        securityAnswer: "maple-leaf",
      }),
    ).rejects.toThrow(/no balance to pay out/);

    await localOperations.processClosureRequest(noah.id);
    const after = getState().customers.find((c) => c.id === noah.id)!;
    expect(after.customerStatus).toBe("Closed");
    expect(after.closureRequest?.processingMethod).toBe("None");
    expect(after.closure?.payoutAmount).toBe(0);
  });
});
