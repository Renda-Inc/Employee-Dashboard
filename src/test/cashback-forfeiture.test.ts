// Cashback forfeiture (user, 2026-11-29, revisiting the parked
// item): unpaid cashback is forfeited when the account closes. It
// returns to the company, the Cashback screen shows the customer at
// zero, and a payout run never pays a closed customer.
import { describe, expect, it } from "vitest";
import { localOperations, syncDirectory } from "@/services/actions";
import { getState } from "@/services/store";
import { cashbackSummary } from "@/services/selectors";
import { EMPLOYEES } from "@/data/demo/seed";

describe("cashback forfeiture on closure", () => {
  it("closing forfeits unpaid entries; the screen shows zero and a run never pays them", async () => {
    syncDirectory("emp_04", EMPLOYEES); // Compliance
    const target = getState().customers.find(
      (c) =>
        c.customerStatus === "Active" &&
        !c.closureRequest &&
        getState().cashbackEntries.some(
          (e) => e.customerId === c.id && (e.status === "Accrued" || e.status === "Accruing"),
        ),
    )!;
    const unpaidBefore = getState()
      .cashbackEntries.filter(
        (e) => e.customerId === target.id && (e.status === "Accrued" || e.status === "Accruing"),
      )
      .reduce((s, e) => s + e.amount, 0);
    expect(unpaidBefore).toBeGreaterThan(0);

    await localOperations.createClosureRequest(target.id, {
      reason: "Inactivity",
      note: "Dormant account with unpaid cashback.",
    });
    await localOperations.assignClosureRequest(target.id, "emp_04", "");
    const payable = getState().customers.find((c) => c.id === target.id)!.closureRequest!;
    if (payable.balances.total > 0)
      await localOperations.sendClosurePayout(target.id, { payoutEmail: payable.payoutEmail });
    await localOperations.processClosureRequest(target.id);

    const after = getState();
    expect(after.customers.find((c) => c.id === target.id)!.customerStatus).toBe("Closed");
    const entries = after.cashbackEntries.filter((e) => e.customerId === target.id);
    expect(entries.every((e) => e.status === "Forfeited" || e.status === "Paid")).toBe(true);
    expect(entries.some((e) => e.status === "Forfeited")).toBe(true);

    const summary = cashbackSummary(after);
    const row = summary.byCustomer.find((r) => r.customerId === target.id)!;
    expect(row.awaiting).toBe(0);
    expect(row.accruing).toBe(0);
    expect(row.forfeited).toBeCloseTo(unpaidBefore, 2);
    expect(summary.forfeitedTotal).toBeGreaterThanOrEqual(unpaidBefore);

    syncDirectory("emp_05", EMPLOYEES); // Banking Operations runs payouts
    await localOperations.runCashbackPayout();
    const finalState = getState();
    expect(
      finalState.transactions.some(
        (t) => t.customerId === target.id && t.transactionType === "Cashback Payout",
      ),
    ).toBe(false);
    expect(
      finalState.cashbackEntries.filter(
        (e) => e.customerId === target.id && e.status === "Forfeited",
      ).length,
    ).toBeGreaterThan(0);
  });
});
