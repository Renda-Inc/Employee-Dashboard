// Per-employee preferences and notification read-state (user decision,
// 2026-11-28): one employee marking notifications read or changing a
// preference must never affect another employee.
import { describe, expect, it } from "vitest";
import { localOperations, syncDirectory } from "@/services/actions";
import { getState } from "@/services/store";
import { employeePreferences, readNotificationIds } from "@/services/selectors";
import { EMPLOYEES } from "@/data/demo/seed";

const asEmployee = (id: string) => syncDirectory(id, EMPLOYEES);

describe("per-employee notification read-state", () => {
  it("marks notifications read only for the employee who did it", async () => {
    asEmployee("emp_01");
    await localOperations.markNotificationsRead(["q_kyc_1", "q_sc_2"]);
    expect(readNotificationIds(getState())).toEqual(["q_kyc_1", "q_sc_2"]);

    asEmployee("emp_02");
    expect(readNotificationIds(getState())).toEqual([]);
    await localOperations.markNotificationsRead(["q_kyc_1"]);
    expect(readNotificationIds(getState())).toEqual(["q_kyc_1"]);

    asEmployee("emp_01");
    expect(readNotificationIds(getState())).toEqual(["q_kyc_1", "q_sc_2"]);
  });
});

describe("per-employee preferences", () => {
  it("stores density and notification choices per employee", async () => {
    asEmployee("emp_01");
    await localOperations.updatePreferences({ density: "comfortable", notifyKyc: false });
    expect(employeePreferences(getState()).density).toBe("comfortable");
    expect(employeePreferences(getState()).notifyKyc).toBe(false);
    // Untouched preferences keep their defaults.
    expect(employeePreferences(getState()).notifySupport).toBe(true);

    asEmployee("emp_02");
    expect(employeePreferences(getState()).density).toBe("compact");
    expect(employeePreferences(getState()).notifyKyc).toBe(true);

    asEmployee("emp_01");
    expect(employeePreferences(getState()).density).toBe("comfortable");
  });
});
