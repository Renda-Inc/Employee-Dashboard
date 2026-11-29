// Permission fixes (user, 2026-11-29): linking a transaction to a
// support case takes transactions.view as well as support.manage, so a
// role without transaction access cannot reach transactions through a
// case it manages. Card Operations holds transactions.view by decision
// (user, 2026-11-29: card work needs to see card purchases, view only),
// so the boundary is exercised with a custom case-handler role that
// manages cases without holding transactions.view. The temporary role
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
import { ROLE_PERMISSIONS, setRolePermissions } from "@/services/permissions";
import { EMPLOYEES } from "@/data/demo/seed";

const asCardOps = () => syncDirectory("emp_06", EMPLOYEES);
const asSupport = () => syncDirectory("emp_02", EMPLOYEES);
const CASE_HANDLER: (typeof EMPLOYEES)[number] = {
  id: "emp_90",
  name: "Case Handler",
  email: "handler@renda.ca",
  role: "Case Handler",
  status: "Active",
};
const asCaseHandler = () => {
  setRolePermissions({
    ...ROLE_PERMISSIONS,
    "Case Handler": ["customers.view", "support.view", "support.manage"],
  });
  syncDirectory("emp_90", [...EMPLOYEES, CASE_HANDLER]);
};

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

afterEach(() => {
  setRoleOverride(null);
  setRolePermissions({ ...ROLE_PERMISSIONS });
});

describe("permission fixes 2026-11-29", () => {
  it("a case manager without transactions.view cannot link a transaction to a case", async () => {
    asCaseHandler();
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
        getState()
          .supportCases.find((x) => x.id === sc.id)!
          .links.some((l) => l.id === card.id),
      ).toBe(true);
    }
  });

  it("Card Operations can link a transaction: it holds transactions.view for card work", async () => {
    asCardOps();
    const { sc, txn } = caseAndTransaction();
    await localOperations.linkCaseRecord(sc.id, { type: "transaction", id: txn.id });
    expect(
      getState()
        .supportCases.find((x) => x.id === sc.id)!
        .links.some((l) => l.id === txn.id),
    ).toBe(true);
  });

  it("Customer Support, which holds transactions.view, can link a transaction", async () => {
    asSupport();
    const { sc, txn } = caseAndTransaction();
    await localOperations.linkCaseRecord(sc.id, { type: "transaction", id: txn.id });
    expect(
      getState()
        .supportCases.find((x) => x.id === sc.id)!
        .links.some((l) => l.id === txn.id),
    ).toBe(true);
  });

  it("the role override drives service checks while the real role is untouched", async () => {
    asCaseHandler();
    const { sc, txn } = caseAndTransaction();
    expect(currentEmployee().role).toBe("Case Handler");
    await expect(
      localOperations.linkCaseRecord(sc.id, { type: "transaction", id: txn.id }),
    ).rejects.toThrow(/cannot view transactions/);

    setRoleOverride("Customer Support");
    expect(getRoleOverride()).toBe("Customer Support");
    expect(currentEmployee().role).toBe("Customer Support");
    expect(realCurrentEmployee().role).toBe("Case Handler");
    // The same call now passes the boundary, because Support holds
    // transactions.view.
    await localOperations.linkCaseRecord(sc.id, { type: "transaction", id: txn.id });

    setRoleOverride(null);
    expect(currentEmployee().role).toBe("Case Handler");
  });
});
