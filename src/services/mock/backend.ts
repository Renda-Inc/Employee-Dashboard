// In-browser mock backend for employee accounts, roles and sessions. It mirrors the tables in
// docs/schema.sql and is persisted to localStorage so the app runs without external services.
// NOT secure: everything lives in the browser. Replace with real services via src/services/api.ts.
import type {
  AdminAuditRecord,
  EmployeeRow,
  JsonValue,
  RoleAssignment,
  RoleRecord,
} from "../contracts/employees";
import { ROLE_PERMISSIONS } from "../permissions";

export const ADMIN_ROLE = "Administrator";

export interface MfaFactor {
  id: string;
  secret: string;
  status: "unverified" | "verified";
}

export interface MockTables {
  version: 10;
  roles: RoleRecord[];
  employees: EmployeeRow[];
  assignments: RoleAssignment[];
  audit: AdminAuditRecord[];
  /** SHA-256 password hashes by employee ID. */
  credentials: Record<string, string>;
  factors: Record<string, MfaFactor[]>;
  nextEmployeeNumber: number;
}

export interface MockSession {
  userId: string;
  assurance: "aal1" | "aal2";
  issuedAt: string;
}

const TABLES_KEY = "renda-admin-mock-backend-v1";
const SESSION_KEY = "renda-admin-mock-session-v1";

/* ---------------- Seeded demo administrator ----------------
 * The one sign-in for this preview (user, 2026-12-05, replacing
 * OPEN_SIGN_IN and its ephemeral test administrator, both removed):
 * a real employee record holding the Administrator role, seeded
 * into the tables so strict sign-in has exactly one way in. The
 * credential stored for it is the SHA-256 hash (see hashPassword)
 * of the password set for it by the user; the password itself is
 * not stored anywhere in the code or the data. Treat it as a
 * preview password only: this mock's hashing is single-round
 * SHA-256 by design and is replaced by Cognito in production. */
export const DEMO_ADMIN_ID = "demo-admin";
export const DEMO_ADMIN_EMAIL = "demo-admin@renda.demo";
const DEMO_ADMIN_PASSWORD_HASH = "6def243ce0e31830e508de2230513ac66befd46d2f61dbb00c6aa936913ac1b8";

function demoAdminRow(at: string): EmployeeRow {
  return {
    id: DEMO_ADMIN_ID,
    employee_code: "EMP-1000",
    first_name: "Demo",
    last_name: "Admin",
    email: DEMO_ADMIN_EMAIL,
    department: "Executive",
    job_title: "Administrator",
    phone: null,
    status: "Active",
    must_change_password: false,
    last_login_at: null,
    created_by: null,
    created_at: at,
    updated_at: at,
  };
}

/** Adds the demo administrator (record, credential, Administrator
 * assignment) to a tables snapshot that lacks it. Idempotent. */
export function ensureDemoAdmin(t: MockTables) {
  if (t.employees.some((e) => e.id === DEMO_ADMIN_ID)) return;
  const role = t.roles.find((r) => r.name === ADMIN_ROLE);
  if (!role) return;
  const at = nowIso();
  t.employees.push(demoAdminRow(at));
  t.credentials[DEMO_ADMIN_ID] = DEMO_ADMIN_PASSWORD_HASH;
  t.assignments.push({ user_id: DEMO_ADMIN_ID, role_id: role.id, assigned_at: at });
}

const SYSTEM_ROLES: {
  name: keyof typeof ROLE_PERMISSIONS;
  description: string;
  department: string;
  landing: string;
}[] = [
  {
    name: "Administrator",
    description: "Full access to every module, employee accounts and role configuration.",
    department: "Executive",
    landing: "/",
  },
  {
    name: "Customer Support",
    description: "Handles customer enquiries, card help and membership changes.",
    department: "Customer Support",
    landing: "/support",
  },
  {
    name: "Compliance",
    description: "Reviews identity verification and records compliance decisions.",
    department: "Compliance",
    landing: "/onboarding",
  },
  {
    name: "Banking Operations",
    description: "Runs account issuance and banking operational actions.",
    department: "Banking Operations",
    landing: "/accounts",
  },
  {
    name: "Card Operations",
    description: "Manages cards, replacements and manufacturing batches.",
    department: "Card Operations",
    landing: "/cards",
  },
  {
    name: "Read-Only Analyst",
    description: "View-only access for reporting and analysis.",
    department: "Operations",
    landing: "/",
  },
];

export const nowIso = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();

export async function hashPassword(userId: string, password: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${userId}:${password}`),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function seed(): MockTables {
  const at = nowIso();
  const roles: RoleRecord[] = SYSTEM_ROLES.map((r) => ({
    id: newId(),
    name: r.name,
    description: r.description,
    department: r.department,
    landing_page: r.landing,
    permissions: [...ROLE_PERMISSIONS[r.name]],
    is_system: true,
    created_at: at,
    updated_at: at,
  }));
  const tables: MockTables = {
    version: 10,
    roles,
    employees: [],
    assignments: [],
    audit: [],
    credentials: {},
    factors: {},
    nextEmployeeNumber: 1001,
  };
  ensureDemoAdmin(tables);
  return tables;
}

/** One-time migration from table versions 1 to 9: system roles were
 * seeded once from the code defaults and then persisted, so permission
 * changes made in code later (alfie.manage, customers.restrict,
 * customers.hold, employees.view in v3, Card Operations gaining
 * transactions.view in v4, Compliance losing customers.restrict
 * in v5: freezes belong to Support, holds to Compliance,
 * dashboard.company arriving in v6 for Admin and Banking Operations,
 * and Card Operations losing subscriptions.view in v7, analytics.view
 * arriving in v8 for Admin and Banking Operations; v9 seeds the one
 * demo administrator sign-in as OPEN_SIGN_IN is removed; v10 grants
 * Banking Operations support.manage, so cases about account and
 * transaction problems can be assigned to the team that works them)
 * never reached existing browsers and the directory replaced the live
 * permission registry with the stale lists.
 * Refreshing the system roles from the current code defaults fixes
 * that; custom roles, employees, assignments and audit history are
 * preserved, and any permission edits made after this migration persist
 * as usual. */
function migrateLegacy(t: MockTables & { version: number }): MockTables {
  const at = nowIso();
  for (const def of SYSTEM_ROLES) {
    const existing = t.roles.find((r) => r.is_system && r.name === def.name);
    if (existing) {
      existing.permissions = [...ROLE_PERMISSIONS[def.name]];
      existing.updated_at = at;
    } else {
      t.roles.push({
        id: newId(),
        name: def.name,
        description: def.description,
        department: def.department,
        landing_page: def.landing,
        permissions: [...ROLE_PERMISSIONS[def.name]],
        is_system: true,
        created_at: at,
        updated_at: at,
      });
    }
  }
  ensureDemoAdmin(t);
  const migrated = { ...t, version: 10 as const };
  try {
    window.localStorage.setItem(TABLES_KEY, JSON.stringify(migrated));
  } catch {
    // Storage unavailable: the in-memory copy is still migrated.
  }
  return migrated;
}

let cache: MockTables | null = null;

export function readTables(): MockTables {
  if (cache) return cache;
  try {
    const raw = window.localStorage.getItem(TABLES_KEY);
    const parsed = raw ? (JSON.parse(raw) as MockTables & { version: number }) : null;
    cache =
      parsed?.version === 10
        ? parsed
        : parsed?.version === 1 ||
            parsed?.version === 2 ||
            parsed?.version === 3 ||
            parsed?.version === 4 ||
            parsed?.version === 5 ||
            parsed?.version === 6 ||
            parsed?.version === 7 ||
            parsed?.version === 8 ||
            parsed?.version === 9
          ? migrateLegacy(parsed)
          : seed();
  } catch {
    cache = seed();
  }
  return cache;
}

/** Applies a change atomically and persists it. */
export function writeTables<T>(mutate: (t: MockTables) => T): T {
  const draft = structuredClone(readTables());
  const result = mutate(draft);
  cache = draft;
  try {
    window.localStorage.setItem(TABLES_KEY, JSON.stringify(draft));
  } catch {
    /* storage full, keep in memory */
  }
  return result;
}

/** Test helper: forget all mock data. */
export function resetMockBackend() {
  cache = null;
  window.localStorage.removeItem(TABLES_KEY);
  window.localStorage.removeItem(SESSION_KEY);
}

/* ---------------- Session ----------------
 * Sessions persist in localStorage so a page reload keeps a real
 * employee signed in. (The removed test administrator's session was
 * memory-only; with open sign-in gone there is no such case.) */

export function readSession(): MockSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as MockSession) : null;
  } catch {
    return null;
  }
}

export function writeSession(session: MockSession | null) {
  if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  else window.localStorage.removeItem(SESSION_KEY);
}

/* ---------------- Queries ---------------- */

export const fullName = (e: Pick<EmployeeRow, "first_name" | "last_name">) =>
  `${e.first_name} ${e.last_name}`;
export const findEmployee = (t: MockTables, id: string) =>
  t.employees.find((e) => e.id === id) ?? null;
export const roleOf = (t: MockTables, userId: string) => {
  const a = t.assignments.find((x) => x.user_id === userId);
  return a ? (t.roles.find((r) => r.id === a.role_id) ?? null) : null;
};
export const hasVerifiedFactor = (t: MockTables, userId: string) =>
  (t.factors[userId] ?? []).some((f) => f.status === "verified");

export function otherActiveAdmins(t: MockTables, excludeId: string) {
  const admin = t.roles.find((r) => r.name === ADMIN_ROLE);
  if (!admin) return 0;
  return t.assignments.filter(
    (a) =>
      a.role_id === admin.id &&
      a.user_id !== excludeId &&
      findEmployee(t, a.user_id)?.status === "Active",
  ).length;
}

export function audit(
  t: MockTables,
  actorId: string | null,
  e: {
    action: string;
    module?: string;
    entityType: string;
    entityId: string;
    entityLabel: string;
    details?: string;
    before?: JsonValue;
    after?: JsonValue;
  },
) {
  const actor = actorId ? findEmployee(t, actorId) : null;
  t.audit.unshift({
    id: newId(),
    actor_id: actorId,
    actor_name: actor ? fullName(actor) : "",
    action: e.action,
    module: e.module ?? "Employees & Permissions",
    entity_type: e.entityType,
    entity_id: e.entityId,
    entity_label: e.entityLabel,
    outcome: "Success",
    details: e.details ?? "",
    before: e.before ?? null,
    after: e.after ?? null,
    created_at: nowIso(),
  });
  t.audit = t.audit.slice(0, 1000);
}

/** Active, verified (when enrolled) caller, the equivalent of `is_active_employee()` in the schema. */
export function activeCaller(t: MockTables) {
  const s = readSession();
  const me = s ? findEmployee(t, s.userId) : null;
  if (!s || !me || me.status !== "Active") return null;
  if (hasVerifiedFactor(t, me.id) && s.assurance !== "aal2") return null;
  return me;
}

/** Equivalent of `has_permission()` in the schema. Throws when the caller lacks the permission. */
export function requirePermission(t: MockTables, permission: string): EmployeeRow {
  const me = activeCaller(t);
  if (!me || !roleOf(t, me.id)?.permissions.includes(permission))
    throw new Error("Your role doesn't allow this action.");
  return me;
}
