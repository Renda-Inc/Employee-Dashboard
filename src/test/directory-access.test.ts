// Directory access (user, 2026-11-29): callers without employees.view
// receive the working directory (names, roles, assignments) with other
// employees' contact details trimmed; and a role's landing page must be
// a page its permissions can open, on create and on update.
import { beforeEach, describe, expect, it } from "vitest";
import { mockAuthService as auth, resetSignInAttempts } from "@/services/mock/auth";
import { mockEmployeeAdminApi as api } from "@/services/mock/employees";
import { DEMO_ADMIN_EMAIL, resetMockBackend } from "@/services/mock/backend";

async function signInAsDemoAdmin() {
  const res = await auth.login(DEMO_ADMIN_EMAIL, "Password@123");
  if (!res.ok) throw new Error("demo admin sign-in failed");
  return res.session;
}

async function supportRoleId() {
  const { roles } = await api.getDirectory();
  return roles.find((r) => r.name === "Customer Support")!.id;
}

describe("directory access and role landing pages", () => {
  beforeEach(() => {
    resetMockBackend();
    resetSignInAttempts();
    window.localStorage.clear();
    resetMockBackend();
    resetSignInAttempts();
  });

  it("trims other employees' contact details for callers without employees.view", async () => {
    await signInAsDemoAdmin();
    const created = await api.createEmployee({
      firstName: "Kim",
      lastName: "Ng",
      email: "kim@renda.ca",
      department: "Customer Support",
      roleId: await supportRoleId(),
    });

    // The administrator still sees the full directory.
    const adminView = await api.getDirectory();
    expect(adminView.employees.filter((e) => e.email).length).toBeGreaterThan(1);

    await auth.logout();
    await auth.login("kim@renda.ca", created.temporaryPassword);
    await auth.completePasswordSetup("CorrectHorse42Battery!");

    const view = await api.getDirectory();
    const me = view.employees.find((e) => e.id === created.id)!;
    expect(me.email).toBe("kim@renda.ca"); // own record stays complete
    for (const other of view.employees.filter((e) => e.id !== created.id)) {
      expect(other.email).toBe("");
      expect(other.phone).toBeNull();
      expect(other.first_name).toBeTruthy(); // names still resolve
    }
    // Roles still carry their permission lists: the client gates on them.
    expect(view.roles.find((r) => r.name === "Customer Support")!.permissions).toContain(
      "support.view",
    );
  });

  it("rejects a landing page the role's permissions cannot open", async () => {
    await signInAsDemoAdmin();
    await expect(
      api.createRole({
        name: "Landing Test",
        description: "",
        department: null,
        landingPage: "/employees",
        permissions: ["customers.view"],
      }),
    ).rejects.toThrow(/landing page/);

    const role = await api.createRole({
      name: "Landing Test",
      description: "",
      department: null,
      landingPage: "/employees",
      permissions: ["employees.view"],
    });
    expect(role.landing_page).toBe("/employees");

    await expect(
      api.updateRole({
        id: role.id,
        name: "Landing Test",
        description: "",
        department: null,
        landingPage: "/cards",
        permissions: ["employees.view"],
      }),
    ).rejects.toThrow(/landing page/);
  });
});
