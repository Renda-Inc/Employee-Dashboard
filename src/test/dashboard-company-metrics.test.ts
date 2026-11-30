// Company-wide metrics (user, 2026-11-29): the Overview's customer
// and subscriber totals are company information. Only Administrator
// and Banking Operations hold dashboard.company; Customer Support,
// Compliance, Card Operations and the Read-Only Analyst do not, so
// their home screens show workload numbers only.
import { describe, expect, it } from "vitest";
import { can, ROLE_PERMISSIONS } from "@/services/permissions";
import type { Role } from "@/types/models";

describe("dashboard.company holders", () => {
  it("is held by Administrator and Banking Operations only", () => {
    const holders = (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((r) =>
      can(r, "dashboard.company"),
    );
    expect(holders.sort()).toEqual(["Administrator", "Banking Operations"]);
  });

  it("frontline and oversight roles do not hold it", () => {
    for (const role of [
      "Customer Support",
      "Compliance",
      "Card Operations",
      "Read-Only Analyst",
    ] as Role[]) {
      expect(can(role, "dashboard.company")).toBe(false);
    }
  });

  it("Card Operations has no Plans & Subscriptions access; Support keeps its plan-change path", () => {
    expect(can("Card Operations", "subscriptions.view")).toBe(false);
    expect(can("Customer Support", "subscriptions.view")).toBe(true);
    expect(can("Customer Support", "subscriptions.manage")).toBe(true);
  });
});
