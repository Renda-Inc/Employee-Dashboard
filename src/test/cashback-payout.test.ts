// Cashback Friday payout (user, 2026-11-28; weekly timing, user
// 2026-12-05): one run pays every accrued (closed-week) entry into
// Smart Spend, marks the entries Paid with the run reference, and
// cannot be run twice. Entries still accruing in the current week are
// never paid early.
import { describe, expect, it } from "vitest";
import { localOperations, syncDirectory } from "@/services/actions";
import { getState } from "@/services/store";
import { EMPLOYEES } from "@/data/demo/seed";

describe("cashback Friday payout", () => {
  it("pays accrued entries once, credits Smart Spend, leaves accruing entries alone", async () => {
    syncDirectory("emp_01", EMPLOYEES);
    const before = getState();
    const accrued = before.cashbackEntries.filter((e) => e.status === "Accrued");
    const accruingBefore = before.cashbackEntries.filter((e) => e.status === "Accruing").length;
    expect(accrued.length).toBeGreaterThan(0);
    const customerId = accrued[0].customerId;
    const due = accrued
      .filter((e) => e.customerId === customerId)
      .reduce((s, e) => s + e.amount, 0);
    const spendBefore = before.accounts.find(
      (a) => a.customerId === customerId && a.accountType === "Smart Spend",
    )!;
    const balanceBefore = spendBefore.availableBalance ?? 0;

    await localOperations.runCashbackPayout();

    const after = getState();
    expect(after.cashbackEntries.filter((e) => e.status === "Accrued").length).toBe(0);
    const paidNow = after.cashbackEntries.filter(
      (e) => e.status === "Paid" && e.payoutReference === "CB-2026-10-23",
    );
    expect(paidNow.length).toBe(accrued.length);
    expect(after.cashbackEntries.filter((e) => e.status === "Accruing").length).toBe(
      accruingBefore,
    );
    const spendAfter = after.accounts.find((a) => a.id === spendBefore.id)!;
    expect(spendAfter.availableBalance).toBeCloseTo(balanceBefore + due, 2);
    const payoutTxn = after.transactions.find(
      (t) => t.customerId === customerId && t.transactionType === "Cashback Payout",
    );
    expect(payoutTxn?.amount).toBeCloseTo(due, 2);
    expect(payoutTxn?.direction).toBe("credit");
    const runRecord = after.cashbackPayoutRuns.find((r) => r.reference === "CB-2026-10-23");
    expect(runRecord?.entryCount).toBe(accrued.length);

    await expect(localOperations.runCashbackPayout()).rejects.toThrow(/no accrued cashback/i);
  });
});
