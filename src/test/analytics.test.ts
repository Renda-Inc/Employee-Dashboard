import { beforeAll, describe, expect, it } from "vitest";
import { analyticsCsv, analyticsReportHtml, computeAnalytics } from "@/services/analytics";
import { can } from "@/services/permissions";
import { buildSeed } from "@/data/demo/seed";
import type { DB, Role } from "@/types/models";

// Analytics (user, 2026-11-29): the page is Admin and Banking
// Operations only, and its numbers must reconcile with the records
// they are computed from.
describe("analytics", () => {
  let db: DB;
  beforeAll(() => {
    db = buildSeed();
  });

  it("only Administrator and Banking Operations hold analytics.view", () => {
    const holders = (
      [
        "Administrator",
        "Customer Support",
        "Compliance",
        "Banking Operations",
        "Card Operations",
        "Read-Only Analyst",
      ] as Role[]
    ).filter((r) => can(r, "analytics.view"));
    expect(holders).toEqual(["Administrator", "Banking Operations"]);
  });

  it("monthly spend series covers the ledger months and segments reconcile to the anchor month", () => {
    const a = computeAnalytics(db);
    expect(a.monthlySpend.length).toBeGreaterThanOrEqual(3);
    expect(a.anchorPeriod).toBe(a.monthlySpend[a.monthlySpend.length - 1].period);
    const provinceSpend = a.byProvince.reduce((s, r) => s + r.spend, 0);
    expect(Math.abs(provinceSpend - a.spendNow)).toBeLessThan(1);
    const planSpend = a.byPlan.reduce((s, r) => s + r.spend, 0);
    expect(Math.abs(planSpend - a.spendNow)).toBeLessThan(1);
    const merchantSpend = a.topMerchants.reduce((s, r) => s + r.spend, 0);
    expect(merchantSpend).toBeLessThanOrEqual(a.spendNow + 0.01);
  });

  it("trends, Alfie engagement, retention and report exports are populated", () => {
    const a = computeAnalytics(db);
    expect(a.cumulativeCustomers[a.cumulativeCustomers.length - 1].total).toBe(db.customers.length);
    expect(a.balancesHeld).toBeGreaterThan(0);
    expect(a.alfie.total).toBe(db.alfieEvents.length);
    expect(a.topMerchants.length).toBeGreaterThan(8);
    expect(analyticsCsv(a)).toContain("RenPay Sent");
    expect(analyticsReportHtml(a, "2026-11-29")).toContain("Renda Analytics");
  });

  it("revenue nets plan fees and interchange against interest and cashback", () => {
    const a = computeAnalytics(db);
    const expected =
      Math.round(
        (a.revenue.planFeesCollected +
          a.revenue.interchangeEst -
          a.revenue.interestPaid -
          a.revenue.cashbackAccrued) *
          100,
      ) / 100;
    expect(a.revenue.netModeled).toBe(expected);
    expect(a.revenue.mrr).toBeGreaterThan(0);
    expect(a.insights.length).toBeGreaterThan(0);
  });
});
