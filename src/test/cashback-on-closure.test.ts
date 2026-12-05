// Cashback and interest on closure (user, 2026-12-05, reversing the
// 2026-11-29 forfeiture policy): earned interest and cashback are the
// customer's money, so the closure payout pays them out on top of the
// balances, up to the closure date. The customer's unpaid cashback
// entries flip to Paid against the closure payout, the Cashback
// screen shows them as paid, and a later Friday run never pays them
// again.
import { describe, expect, it } from "vitest";
import { localOperations, syncDirectory } from "@/services/actions";
import { getState } from "@/services/store";
import { cashbackSummary } from "@/services/selectors";
import { accruedCashback, accruedInterest, closurePayableTotal } from "@/services/rules";
import { EMPLOYEES } from "@/data/demo/seed";

describe("cashback and interest are paid out on closure, never forfeited", () => {
  it("the payout includes accrued interest and cashback; entries end Paid", async () => {
    syncDirectory("emp_04", EMPLOYEES); // Compliance
    const target = getState().customers.find(
      (c) =>
        c.customerStatus === "Active" &&
        !c.closureRequest &&
        accruedCashback(getState().cashbackEntries, c.id) > 0,
    )!;
    const before = getState();
    const cashbackBefore = accruedCashback(before.cashbackEntries, target.id);
    const interestBefore = accruedInterest(before.transactions, target.id);
    const owedBefore = closurePayableTotal(before, target.id);
    expect(cashbackBefore).toBeGreaterThan(0);
    expect(owedBefore).toBeGreaterThan(0);

    await localOperations.createClosureRequest(target.id, {
      reason: "Inactivity",
      note: "Dormant account with unpaid cashback.",
    });
    const req = getState().customers.find((c) => c.id === target.id)!.closureRequest!;
    expect(req.cashbackAccrued).toBeCloseTo(cashbackBefore, 2);
    expect(req.interestAccrued).toBeCloseTo(interestBefore, 2);

    await localOperations.assignClosureRequest(target.id, "emp_04", "");
    await localOperations.sendClosurePayout(target.id, {
      payoutEmail: req.payoutEmail,
      securityAnswer: "maple-leaf",
    });

    const mid = getState().customers.find((c) => c.id === target.id)!.closureRequest!;
    expect(mid.payoutCashback).toBeCloseTo(cashbackBefore, 2);
    expect(mid.payoutInterest).toBeCloseTo(interestBefore, 2);
    expect(mid.payoutAmount).toBeCloseTo(owedBefore, 2);

    await localOperations.processClosureRequest(target.id);

    const after = getState();
    expect(after.customers.find((c) => c.id === target.id)!.customerStatus).toBe("Closed");
    expect(after.customers.find((c) => c.id === target.id)!.closure?.payoutAmount).toBeCloseTo(
      owedBefore,
      2,
    );
    const entries = after.cashbackEntries.filter((e) => e.customerId === target.id);
    expect(entries.every((e) => e.status === "Paid")).toBe(true);
    expect(
      entries.some((e) => e.payoutReference === mid.payoutReference && e.paidAt !== null),
    ).toBe(true);

    const summary = cashbackSummary(after);
    const row = summary.byCustomer.find((r) => r.customerId === target.id)!;
    expect(row.awaiting).toBe(0);
    expect(row.accruing).toBe(0);
    expect(row.paidTotal).toBeGreaterThanOrEqual(cashbackBefore);

    // A Friday run afterwards never pays the closed customer again.
    syncDirectory("emp_05", EMPLOYEES); // Banking Operations runs payouts
    await localOperations.runCashbackPayout();
    const finalState = getState();
    expect(
      finalState.transactions.some(
        (t) => t.customerId === target.id && t.transactionType === "Cashback Payout",
      ),
    ).toBe(false);
  });
});
