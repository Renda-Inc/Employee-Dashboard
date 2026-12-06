import type { Role } from "@/types/models";

export type Permission =
  | "dashboard.company"
  | "analytics.view"
  | "customers.view"
  | "customers.edit"
  | "customers.lifecycle"
  | "customers.restrict"
  | "customers.hold"
  | "kyc.view"
  | "kyc.decide"
  | "accounts.view"
  | "accounts.manage"
  | "transactions.view"
  | "transactions.investigate"
  | "cards.view"
  | "cards.lock"
  | "cards.replace"
  | "manufacturing.manage"
  | "subscriptions.view"
  | "subscriptions.manage"
  | "support.view"
  | "support.manage"
  | "alfie.view"
  | "alfie.manage"
  | "alfie.sensitive"
  | "employees.view"
  | "employees.manage"
  | "roles.manage"
  | "audit.view"
  | "settings.manage";

const ALL: Permission[] = [
  "dashboard.company",
  "analytics.view",
  "customers.view",
  "customers.edit",
  "customers.lifecycle",
  "customers.restrict",
  "customers.hold",
  "kyc.view",
  "kyc.decide",
  "accounts.view",
  "accounts.manage",
  "transactions.view",
  "transactions.investigate",
  "cards.view",
  "cards.lock",
  "cards.replace",
  "manufacturing.manage",
  "subscriptions.view",
  "subscriptions.manage",
  "support.view",
  "support.manage",
  "alfie.view",
  "alfie.manage",
  "alfie.sensitive",
  "employees.view",
  "employees.manage",
  "roles.manage",
  "audit.view",
  "settings.manage",
];

/** Default permission sets for the system roles. Live role definitions come from the employee directory. */
export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  Administrator: ALL,
  "Customer Support": [
    "customers.view",
    "customers.edit",
    "customers.restrict",
    "accounts.view",
    "transactions.view",
    "transactions.investigate",
    "cards.view",
    "cards.lock",
    "cards.replace",
    "subscriptions.view",
    "subscriptions.manage",
    "support.view",
    "support.manage",
    "alfie.view",
    "alfie.manage",
  ],
  Compliance: [
    "customers.view",
    "customers.lifecycle",
    // No customers.restrict (user, 2026-11-29): each restriction kind
    // belongs to the team that owns it. Compliance places and lifts
    // compliance holds; operational freezes belong to Customer
    // Support (and Banking Operations). Compliance can still escalate
    // a freeze to a hold, which is a hold action.
    "customers.hold",
    "kyc.view",
    "kyc.decide",
    "accounts.view",
    "transactions.view",
    "transactions.investigate",
    "support.view",
    "support.manage",
    "audit.view",
    "alfie.view",
    "alfie.manage",
    "alfie.sensitive",
  ],
  "Banking Operations": [
    // Company-wide metrics stay with Admin and Banking Operations
    // (user, 2026-11-29): customer and subscriber totals are company
    // information, not frontline work data. The Analytics page
    // (segmentation, spend and revenue) is the same audience.
    "dashboard.company",
    "analytics.view",
    "customers.view",
    "customers.lifecycle",
    "customers.restrict",
    "kyc.view",
    "accounts.view",
    "accounts.manage",
    "transactions.view",
    "transactions.investigate",
    "subscriptions.view",
    "support.view",
    // Banking Operations also manages support cases (user decision,
    // 2026-12-05): a case can only be assigned to a support.manage
    // holder, and Banking Operations is the team that works account
    // and transaction problems, so view-only left their cases
    // unassignable. Card Operations holds it for the same reason.
    "support.manage",
    "alfie.view",
    "alfie.manage",
  ],
  "Card Operations": [
    "customers.view",
    "accounts.view",
    "transactions.view",
    "cards.view",
    "cards.lock",
    "cards.replace",
    "manufacturing.manage",
    // No subscriptions.view (user, 2026-11-29): Plans & Subscriptions
    // is a billing section. A customer's plan shows on their profile,
    // and card eligibility enforces the Plus rule itself.
    "support.view",
    "support.manage",
  ],
  "Read-Only Analyst": [
    "customers.view",
    "kyc.view",
    "accounts.view",
    "transactions.view",
    "cards.view",
    "subscriptions.view",
    "support.view",
    "alfie.view",
    "audit.view",
  ],
};

export const PERMISSION_LABELS: Record<Permission, string> = {
  "dashboard.company": "View company-wide metrics (customer and subscriber totals)",
  "analytics.view": "View customer analytics (segmentation, spend and revenue)",
  "customers.view": "View customer records",
  "customers.edit": "Edit permitted customer information",
  "customers.lifecycle": "Advance customer lifecycle",
  "customers.restrict": "Place operational freezes on customers",
  "customers.hold": "Manage compliance holds, lift restrictions, reactivate customers",
  "kyc.view": "View KYC cases",
  "kyc.decide": "Record compliance decisions",
  "accounts.view": "View banking accounts",
  "accounts.manage": "Banking operational actions",
  "transactions.view": "View transactions",
  "transactions.investigate": "Investigate transactions",
  "cards.view": "View cards",
  "cards.lock": "Lock cards",
  "cards.replace": "Create replacement requests",
  "manufacturing.manage": "Manage manufacturing batches",
  "subscriptions.view": "View subscriptions",
  "subscriptions.manage": "Change plans",
  "support.view": "View support cases",
  "support.manage": "Manage support cases",
  "alfie.view": "View Alfie operations",
  "alfie.manage": "Resolve Alfie operational events",
  "alfie.sensitive": "Access sensitive Alfie context",
  "employees.view": "View the employee directory and roles",
  "employees.manage": "Manage employee accounts",
  "roles.manage": "Create and edit roles",
  "audit.view": "View audit logs",
  "settings.manage": "Change system settings",
};

/** Permissions grouped by the area of Renda Admin they unlock. */
export const PERMISSION_GROUPS: { area: string; permissions: Permission[] }[] = [
  { area: "Overview", permissions: ["dashboard.company", "analytics.view"] },
  {
    area: "Customers",
    permissions: [
      "customers.view",
      "customers.edit",
      "customers.lifecycle",
      "customers.restrict",
      "customers.hold",
    ],
  },
  { area: "Onboarding & KYC", permissions: ["kyc.view", "kyc.decide"] },
  { area: "Banking & Accounts", permissions: ["accounts.view", "accounts.manage"] },
  {
    area: "Transactions & Transfers",
    permissions: ["transactions.view", "transactions.investigate"],
  },
  {
    area: "Cards",
    permissions: ["cards.view", "cards.lock", "cards.replace", "manufacturing.manage"],
  },
  { area: "Plans & Subscriptions", permissions: ["subscriptions.view", "subscriptions.manage"] },
  { area: "Customer Support", permissions: ["support.view", "support.manage"] },
  { area: "Alfie", permissions: ["alfie.view", "alfie.manage", "alfie.sensitive"] },
  {
    area: "Administration",
    permissions: [
      "employees.view",
      "employees.manage",
      "roles.manage",
      "audit.view",
      "settings.manage",
    ],
  },
];

export const ALL_PERMISSIONS = ALL;
export const isPermission = (p: string): p is Permission => (ALL as string[]).includes(p);

export const DEPARTMENTS = [
  "Customer Support",
  "Compliance",
  "Banking Operations",
  "Card Operations",
  "Finance",
  "Risk",
  "Technology",
  "Operations",
  "Executive",
] as const;

/** The view permission each landing page needs, or null when the page
 * is open to every signed-in employee (the Overview). A role's landing
 * page must be one its permissions can open; otherwise the employee's
 * first screen after sign-in is an access-denied page. */
export const LANDING_PAGE_PERMISSIONS: Record<string, Permission | null> = {
  "/": null,
  "/analytics": "analytics.view",
  "/customers": "customers.view",
  "/onboarding": "kyc.view",
  "/accounts": "accounts.view",
  "/transactions": "transactions.view",
  "/cards": "cards.view",
  "/support": "support.view",
  "/employees": "employees.view",
};

export function landingPageAllowed(landingPage: string, permissions: readonly string[]): boolean {
  const needed = LANDING_PAGE_PERMISSIONS[landingPage];
  if (needed === undefined) return false;
  return needed === null || permissions.includes(needed);
}

export const LANDING_PAGES: { to: string; label: string }[] = [
  { to: "/", label: "Overview" },
  { to: "/analytics", label: "Analytics" },
  { to: "/customers", label: "Customers" },
  { to: "/onboarding", label: "Onboarding & KYC" },
  { to: "/accounts", label: "Banking & Accounts" },
  { to: "/transactions", label: "Transactions" },
  { to: "/cards", label: "Cards" },
  { to: "/support", label: "Customer Support" },
  { to: "/employees", label: "Employees" },
];

// Live role → permission map, replaced when the employee directory loads.
let registry: Record<string, Permission[]> = { ...ROLE_PERMISSIONS };

export function setRolePermissions(map: Record<string, Permission[]>) {
  registry = map;
}

/** Every role name the live registry knows: the system roles plus any
 * custom roles loaded from the employee directory. */
export function knownRoleNames(): string[] {
  return Object.keys(registry);
}

export function can(role: string, p: Permission) {
  return registry[role]?.includes(p) ?? false;
}

export class PermissionError extends Error {}
export class RuleError extends Error {}
