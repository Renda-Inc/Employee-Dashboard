// Downgrade keeps the card (user, 2026-11-28): a downgrade to Everyday,
// manual or for non-payment, changes the plan only. A physical card
// already issued was paid for on a paid plan; it stays active, and open
// card orders are left exactly as they are.
import { describe, expect, it } from "vitest";
import { localOperations, syncDirectory } from "@/services/actions";
import { getState } from "@/services/store";
import { EMPLOYEES } from "@/data/demo/seed";

describe("manual downgrade to Everyday", () => {
  it("leaves issued physical cards and open orders untouched", async () => {
    syncDirectory("emp_01", EMPLOYEES);
    const before = getState();
    const customerId = "cus_026";
    const cardsBefore = before.cards
      .filter((x) => x.customerId === customerId)
      .map((x) => [x.id, x.cardStatus]);
    const ordersBefore = before.cardOrders
      .filter((x) => x.customerId === customerId)
      .map((x) => [x.id, x.orderStatus]);
    expect(cardsBefore.some(([, s]) => s === "Active")).toBe(true);
    expect(ordersBefore.length).toBeGreaterThan(0);

    await localOperations.changePlan(customerId, "Everyday", "Customer asked to downgrade");

    const after = getState();
    expect(after.subscriptions.find((s) => s.customerId === customerId)?.plan).toBe("Everyday");
    expect(
      after.cards.filter((x) => x.customerId === customerId).map((x) => [x.id, x.cardStatus]),
    ).toEqual(cardsBefore);
    expect(
      after.cardOrders.filter((x) => x.customerId === customerId).map((x) => [x.id, x.orderStatus]),
    ).toEqual(ordersBefore);
  });
});
