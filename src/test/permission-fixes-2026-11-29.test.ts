// Permission fixes (user, 2026-11-29): linking a transaction to a
// support case takes transactions.view as well as support.manage, so a
// role without transaction access (Card Operations) cannot reach
// transactions through a case it manages; and the temporary role
// switcher override drives the effective role everywhere, service
// checks included, while the real role stays untouched.
import { afterEach, describe, expect, it } from "vitest";
import {
  currentEmployee,
  getRoleOverride,
  localOperations,
  realCurrentEmployee,
  setRoleOverride,
  syncDirectory,
} from "@/services/actions";
import { getState } from "@/services/store";
import { EMPLOYEES } from "@/data/demo/seed";

const asCardOps = () => syncDirectory("emp_06", EMPLOYEES);
const asSupport = () => syncDirectory("emp_02", EMPLOYEES);

function caseAndTransaction() {
  const db = getState();
  for (const sc of db.supportCases) {
    const txn = db.transactions.find(
      (t) => t.customerId === sc.customerId && !sc.links.some((l) => l.id === t.id),
    );
    if (txn) return { sc, txn };
  }
  throw new Error("seed has no case with an unlinkable transaction");
}

afterEach(() => setRoleOverride(null));

describe("permission fixes 2026-11-29", () => {
  it("Card Operations cannot link a transaction to a case it manages", async () => {
    asCardOps();
    const { sc, txn } = caseAndTransaction();
    await expect(
      localOperations.linkCaseRecord(sc.id, { type: "transaction", id: txn.id }),
    ).rejects.toThrow(/cannot view transactions/);
    // Linking a card stays fine: that is inside the role's own area.
    const card = getState().cards.find(
      (x) => x.customerId === sc.customerId && !sc.links.some((l) => l.id === x.id),
    );
    if (card) {
      await localOperations.linkCaseRecord(sc.id, { type: "card", id: card.id });
      expect(
        getState().supportCases.find((x) => x.id === sc.id)!.links.some((l) => l.id === card.id),
      ).toBe(true);
    }
  });

  it("Customer Support, which holds transactions.view, can link a transaction", async () => {
    asSupport();
    const { sc, txn } = caseAndTransaction();
    await localOperations.linkCaseRecord(sc.id, { type: "transaction", id: txn.id });
    expect(
      getState().supportCases.find((x) => x.id === sc.id)!.links.some((l) => l.id === txn.id),
    ).toBe(true);
  });

  it("the role override drives service checks while the real role is untouched", async () => {
    asCardOps();
    const { sc, txn } = caseAndTransaction();
    expect(currentEmployee().role).toBe("Card Operations");
    await expect(
      localOperations.linkCaseRecord(sc.id, { type: "transaction", id: txn.id }),
    ).rejects.toThrow(/cannot view transactions/);

    setRoleOverride("Customer Support");
    expect(getRoleOverride()).toBe("Customer Support");
    expect(currentEmployee().role).toBe("Customer Support");
    expect(realCurrentEmployee().role).toBe("Card Operations");
    // The same call now passes the boundary, because Support holds
    // transactions.view.
    await localOperations.linkCaseRecord(sc.id, { type: "transaction", id: txn.id });

    setRoleOverride(null);
    expect(currentEmployee().role).toBe("Card Operations");
  });
});
