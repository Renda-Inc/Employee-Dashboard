// Closure is a process (user, 2026-11-29): an account must be
// Restricted before a closure can be requested; the profile form
// only documents the closure and forwards it to Closure Requests
// with the employee recorded as initiator; the closure completes
// through the stepped processing (assign, payout, complete) and
// there is no direct close.
import { describe, expect, it } from "vitest";
import { localOperations, syncDirectory } from "@/services/actions";
import { getState } from "@/services/store";
import { EMPLOYEES } from "@/data/demo/seed";
import { payableBalance as payable } from "@/services/rules";

const asCompliance = () => syncDirectory("emp_04", EMPLOYEES);
const asAdmin = () => syncDirectory("emp_01", EMPLOYEES);
const cust = (id: string) => getState().customers.find((c) => c.id === id)!;
const tyler = () => getState().customers.find((c) => c.firstName === "Tyler")!;

describe("closure process 2026-11-29", () => {
  it("a closure cannot be requested until the account is restricted", async () => {
    asCompliance();
    const active = getState().customers.find(
      (c) => c.customerStatus === "Active" && !c.closureRequest,
    )!;
    await expect(
      localOperations.createClosureRequest(active.id, {
        reason: "Suspected fraud",
        note: "Trying to close an account that is not restricted.",
      }),
    ).rejects.toThrow(/restricted/);
    expect(cust(active.id).closureRequest).toBeNull();
  });

  it("the request form documents the closure and forwards it, closing nothing", async () => {
    asCompliance();
    const t = tyler();
    expect(t.customerStatus).toBe("Restricted");
    const due = payable(getState().accounts, t.id);
    await localOperations.createClosureRequest(t.id, {
      reason: "Suspected fraud",
      note: "Fraud review complete; the account is being closed.",
    });
    const after = cust(t.id);
    // Nothing closed and nothing was paid out: the account is still
    // Restricted and the balances are untouched.
    expect(after.customerStatus).toBe("Restricted");
    expect(payable(getState().accounts, t.id)).toBeCloseTo(due, 2);
    const req = after.closureRequest!;
    expect(req.status).toBe("Pending");
    expect(req.initiatedBy).toBe("Employee");
    expect(req.initiatedByEmployeeId).toBe("emp_04");
    expect(req.reason).toBe("Suspected fraud");
    expect(req.note).toContain("Fraud review complete");
    expect(req.balances.total).toBeCloseTo(due, 2);
    // A second request cannot be started while one is open.
    await expect(
      localOperations.createClosureRequest(t.id, {
        reason: "Abuse",
        note: "Duplicate request attempt.",
      }),
    ).rejects.toThrow(/already has an open closure request/);
  });

  it("an employee-initiated request processes end to end and closes under its own reason", async () => {
    asAdmin();
    const t = tyler();
    const due = payable(getState().accounts, t.id);
    await localOperations.assignClosureRequest(t.id, "emp_01", "");
    if (due > 0.009) {
      await localOperations.sendClosurePayout(t.id, {
        payoutEmail: cust(t.id).closureRequest!.payoutEmail,
        securityAnswer: "maple",
      });
    }
    await localOperations.processClosureRequest(t.id);
    const closed = cust(t.id);
    expect(closed.customerStatus).toBe("Closed");
    expect(closed.closure!.source).toBe("Employee request");
    expect(closed.closure!.reason).toBe("Suspected fraud");
    expect(closed.closure!.payoutAmount).toBeCloseTo(due, 2);
    expect(closed.closureRequest!.status).toBe("Processed");
    const payouts = getState().transfers.filter(
      (x) =>
        x.senderCustomerId === t.id && (x.counterpartyLabel ?? "").startsWith("Closure payout"),
    );
    expect(payouts).toHaveLength(due > 0.009 ? 1 : 0);
  });

  it("processing without a request is refused: there is no direct close", async () => {
    asAdmin();
    const active = getState().customers.find((c) => c.customerStatus === "Active")!;
    await expect(localOperations.processClosureRequest(active.id)).rejects.toThrow(
      /no closure request/,
    );
    expect(cust(active.id).customerStatus).toBe("Active");
  });
});
