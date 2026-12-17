/**
 * Admin authentication and authorization tests
 */

import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import {
  adminUserIdsFromEnv,
  adminEmailsFromEnv,
  bootstrapAdminRoles,
  bootstrapAdminRolesAtStartup,
  isAdmin,
  requireAdminRole,
  logAdminAction,
  getAdminActions,
} from "./admin-auth";
import { createSqliteStore } from "./sqlite-store";
import { createMemoryStore } from "./store";
import { createApp } from "./app";
import type { Context } from "hono";

describe("adminUserIdsFromEnv", () => {
  test("parses comma-separated user IDs", () => {
    const ids = adminUserIdsFromEnv({ ADMIN_USER_IDS: "user1,user2,user3" });
    expect(ids).toEqual(new Set(["user1", "user2", "user3"]));
  });

  test("trims whitespace", () => {
    const ids = adminUserIdsFromEnv({ ADMIN_USER_IDS: " user1 , user2 , user3 " });
    expect(ids).toEqual(new Set(["user1", "user2", "user3"]));
  });

  test("returns empty set when unset", () => {
    const ids = adminUserIdsFromEnv({});
    expect(ids.size).toBe(0);
  });

  test("treats empty and whitespace-only as empty set", () => {
    expect(adminUserIdsFromEnv({ ADMIN_USER_IDS: "" }).size).toBe(0);
    expect(adminUserIdsFromEnv({ ADMIN_USER_IDS: "  , , " }).size).toBe(0);
  });
});

describe("adminEmailsFromEnv", () => {
  test("parses comma-separated emails (case-insensitive)", () => {
    const emails = adminEmailsFromEnv({ ADMIN_EMAILS: "admin@test.com,Admin2@Test.COM" });
    expect(emails).toEqual(new Set(["admin@test.com", "admin2@test.com"]));
  });

  test("returns empty set when unset", () => {
    const emails = adminEmailsFromEnv({});
    expect(emails.size).toBe(0);
  });

  test("treats empty and whitespace-only as empty set", () => {
    expect(adminEmailsFromEnv({ ADMIN_EMAILS: "" }).size).toBe(0);
    expect(adminEmailsFromEnv({ ADMIN_EMAILS: "  , , " }).size).toBe(0);
  });
});

describe("Admin role system", () => {
  let store: ReturnType<typeof createSqliteStore>;

  beforeEach(() => {
    store = createSqliteStore({ sqlitePath: ":memory:" });
  });

  test("bootstrapAdminRoles grants role by user ID", async () => {
    // Create test users
    const at = new Date().toISOString();
    const user1 = store.accounts.createAccount({
      email: "user1@test.com",
      passwordHash: "hash1",
      at,
    });
    const user2 = store.accounts.createAccount({
      email: "user2@test.com",
      passwordHash: "hash2",
      at,
    });

    if (!user1 || !user2) throw new Error("Failed to create test users");

    const result = await bootstrapAdminRoles(store, { ADMIN_USER_IDS: user1.userId });
    expect(result.granted).toBe(1);

    const isAdminUser1 = await isAdmin(user1.userId, store);
    const isAdminUser2 = await isAdmin(user2.userId, store);
    expect(isAdminUser1).toBe(true);
    expect(isAdminUser2).toBe(false);
  });

  test("bootstrapAdminRoles grants role by email (case-insensitive)", async () => {
    const at = new Date().toISOString();
    const admin = store.accounts.createAccount({
      email: "Admin@Test.COM",
      passwordHash: "hash1",
      at,
    });

    if (!admin) throw new Error("Failed to create test user");

    const result = await bootstrapAdminRoles(store, { ADMIN_EMAILS: "admin@test.com" });
    expect(result.granted).toBe(1);

    const isAdminUser = await isAdmin(admin.userId, store);
    expect(isAdminUser).toBe(true);
  });

  test("bootstrapAdminRoles is a no-op when env is unset or empty", async () => {
    const at = new Date().toISOString();
    const user = store.accounts.createAccount({
      email: "user@test.com",
      passwordHash: "hash",
      at,
    });
    if (!user) throw new Error("Failed to create test user");

    expect(await bootstrapAdminRoles(store, {})).toEqual({ granted: 0 });
    expect(await bootstrapAdminRoles(store, { ADMIN_EMAILS: "", ADMIN_USER_IDS: "" })).toEqual({ granted: 0 });
    expect(await bootstrapAdminRoles(store, { ADMIN_EMAILS: "  , ", ADMIN_USER_IDS: " , " })).toEqual({ granted: 0 });
    expect(await isAdmin(user.userId, store)).toBe(false);
  });

  test("bootstrapAdminRoles is idempotent", async () => {
    const at = new Date().toISOString();
    const admin = store.accounts.createAccount({
      email: "admin@test.com",
      passwordHash: "hash",
      at,
    });

    if (!admin) throw new Error("Failed to create test user");

    const result1 = await bootstrapAdminRoles(store, { ADMIN_EMAILS: "admin@test.com" });
    expect(result1.granted).toBe(1);

    const result2 = await bootstrapAdminRoles(store, { ADMIN_EMAILS: "admin@test.com" });
    expect(result2.granted).toBe(0); // Already admin
  });

  test("case and whitespace in ADMIN_EMAILS still match", async () => {
    const at = new Date().toISOString();
    const admin = store.accounts.createAccount({
      email: "Admin@Test.COM",
      passwordHash: "hash",
      at,
    });
    if (!admin) throw new Error("Failed to create test user");

    const result = await bootstrapAdminRoles(store, { ADMIN_EMAILS: "  ADMIN@test.com , " });
    expect(result.granted).toBe(1);
    expect(await isAdmin(admin.userId, store)).toBe(true);
  });

  test("an existing admin not listed in env is not demoted", async () => {
    const at = new Date().toISOString();
    const keep = store.accounts.createAccount({
      email: "keep@test.com",
      passwordHash: "hash",
      at,
    });
    const other = store.accounts.createAccount({
      email: "other@test.com",
      passwordHash: "hash",
      at,
    });
    if (!keep || !other) throw new Error("Failed to create test users");

    await bootstrapAdminRoles(store, { ADMIN_EMAILS: "keep@test.com" });
    expect(await isAdmin(keep.userId, store)).toBe(true);

    const result = await bootstrapAdminRoles(store, { ADMIN_EMAILS: "other@test.com" });
    expect(result.granted).toBe(1);
    expect(await isAdmin(keep.userId, store)).toBe(true);
    expect(await isAdmin(other.userId, store)).toBe(true);
  });

  test("unknown ids and emails are ignored without error", async () => {
    const at = new Date().toISOString();
    const user = store.accounts.createAccount({
      email: "user@test.com",
      passwordHash: "hash",
      at,
    });
    if (!user) throw new Error("Failed to create test user");

    const result = await bootstrapAdminRoles(store, {
      ADMIN_USER_IDS: "acct_does_not_exist",
      ADMIN_EMAILS: "nobody@test.com",
    });
    expect(result.granted).toBe(0);
    expect(await isAdmin(user.userId, store)).toBe(false);
  });

  test("memory store is a no-op (no role column)", async () => {
    const memory = createMemoryStore();
    const result = await bootstrapAdminRoles(memory, {
      ADMIN_EMAILS: "admin@test.com",
      ADMIN_USER_IDS: "acct_anyone",
    });
    expect(result.granted).toBe(0);
  });

  test("isAdmin returns false for non-admin user", async () => {
    const at = new Date().toISOString();
    const user = store.accounts.createAccount({
      email: "user@test.com",
      passwordHash: "hash",
      at,
    });

    if (!user) throw new Error("Failed to create test user");

    const result = await isAdmin(user.userId, store);
    expect(result).toBe(false);
  });

  test("requireAdminRole returns 401 when no userId", async () => {
    const mockContext = {
      get: (key: string) => undefined,
      json: (data: unknown, status?: number) => ({ json: data, status }),
    } as unknown as Context;

    const result = await requireAdminRole(mockContext, store);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
    }
  });

  test("requireAdminRole returns 403 when not admin", async () => {
    const at = new Date().toISOString();
    const user = store.accounts.createAccount({
      email: "user@test.com",
      passwordHash: "hash",
      at,
    });

    if (!user) throw new Error("Failed to create test user");

    const mockContext = {
      get: (key: string) => (key === "userId" ? user.userId : undefined),
      json: (data: unknown, status?: number) => ({ json: data, status }),
    } as unknown as Context;

    const result = await requireAdminRole(mockContext, store);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(403);
    }
  });

  test("requireAdminRole succeeds for admin user", async () => {
    const at = new Date().toISOString();
    const admin = store.accounts.createAccount({
      email: "admin@test.com",
      passwordHash: "hash",
      at,
    });

    if (!admin) throw new Error("Failed to create test user");

    await bootstrapAdminRoles(store, { ADMIN_USER_IDS: admin.userId });

    const mockContext = {
      get: (key: string) => (key === "userId" ? admin.userId : undefined),
    } as unknown as Context;

    const result = await requireAdminRole(mockContext, store);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.userId).toBe(admin.userId);
    }
  });
});

describe("admin role bootstrap at startup", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  test("createApp grants matching emails from process env", async () => {
    const store = createSqliteStore({ sqlitePath: ":memory:" });
    const at = new Date().toISOString();
    const admin = store.accounts.createAccount({
      email: "startup@test.com",
      passwordHash: "hash",
      at,
    });
    const user = store.accounts.createAccount({
      email: "user@test.com",
      passwordHash: "hash",
      at,
    });
    if (!admin || !user) throw new Error("Failed to create test users");

    vi.stubEnv("ADMIN_EMAILS", "  STARTUP@test.com ");
    vi.stubEnv("ADMIN_USER_IDS", "");
    createApp(store);

    expect(await isAdmin(admin.userId, store)).toBe(true);
    expect(await isAdmin(user.userId, store)).toBe(false);
  });

  test("createApp grants matching user ids from process env", async () => {
    const store = createSqliteStore({ sqlitePath: ":memory:" });
    const at = new Date().toISOString();
    const admin = store.accounts.createAccount({
      email: "id-admin@test.com",
      passwordHash: "hash",
      at,
    });
    if (!admin) throw new Error("Failed to create test user");

    vi.stubEnv("ADMIN_USER_IDS", admin.userId);
    vi.stubEnv("ADMIN_EMAILS", "");
    createApp(store);

    expect(await isAdmin(admin.userId, store)).toBe(true);
  });

  test("createApp is a no-op when admin env is unset", async () => {
    const store = createSqliteStore({ sqlitePath: ":memory:" });
    const at = new Date().toISOString();
    const user = store.accounts.createAccount({
      email: "user@test.com",
      passwordHash: "hash",
      at,
    });
    if (!user) throw new Error("Failed to create test user");

    vi.stubEnv("ADMIN_EMAILS", "");
    vi.stubEnv("ADMIN_USER_IDS", "");
    createApp(store);

    expect(await isAdmin(user.userId, store)).toBe(false);
  });

  test("createApp on the memory store does not throw when env is set", () => {
    vi.stubEnv("ADMIN_EMAILS", "admin@test.com");
    expect(() => createApp(createMemoryStore())).not.toThrow();
  });

  test("startup failure logs a warning without values and does not throw", () => {
    const log = vi.fn();
    const warn = vi.fn();
    const store = {
      db: {
        update: () => {
          throw new Error("secret@email.com acct_leaked");
        },
      },
    };

    expect(() =>
      bootstrapAdminRolesAtStartup(store, { ADMIN_EMAILS: "secret@email.com" }, { log, warn }),
    ).not.toThrow();

    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain("admin_role_bootstrap_failed");
    expect(message).not.toContain("secret@email.com");
    expect(message).not.toContain("acct_leaked");
    expect(log).not.toHaveBeenCalled();
  });

  test("startup logs grant counts, never emails or ids", async () => {
    const store = createSqliteStore({ sqlitePath: ":memory:" });
    const at = new Date().toISOString();
    const admin = store.accounts.createAccount({
      email: "counted@test.com",
      passwordHash: "hash",
      at,
    });
    if (!admin) throw new Error("Failed to create test user");

    const log = vi.fn();
    const warn = vi.fn();
    const result = bootstrapAdminRolesAtStartup(
      store,
      { ADMIN_EMAILS: "counted@test.com" },
      { log, warn },
    );
    expect(result.granted).toBe(1);
    expect(log).toHaveBeenCalledTimes(1);
    const message = String(log.mock.calls[0]?.[0]);
    expect(message).toContain('"event":"admin_role_bootstrap"');
    expect(message).toContain('"granted":1');
    expect(message).not.toContain("counted@test.com");
    expect(message).not.toContain(admin.userId);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("Admin audit log", () => {
  let store: ReturnType<typeof createSqliteStore>;

  beforeEach(() => {
    store = createSqliteStore({ sqlitePath: ":memory:" });
  });

  test("logAdminAction records action", async () => {
    await logAdminAction(store, {
      adminUserId: "acct_admin",
      actionType: "creator_create",
      targetType: "creator",
      targetId: "cr_test",
      details: { name: "Test Creator" },
    });

    const actions = await getAdminActions(store, { limit: 10 });
    expect(actions).toHaveLength(1);
    expect(actions[0]!.adminUserId).toBe("acct_admin");
    expect(actions[0]!.actionType).toBe("creator_create");
    expect(actions[0]!.targetType).toBe("creator");
    expect(actions[0]!.targetId).toBe("cr_test");
    expect(JSON.parse(actions[0]!.detailsJson)).toEqual({ name: "Test Creator" });
  });

  test("getAdminActions filters by adminUserId", async () => {
    await logAdminAction(store, {
      adminUserId: "acct_admin1",
      actionType: "creator_create",
    });
    await logAdminAction(store, {
      adminUserId: "acct_admin2",
      actionType: "creator_create",
    });

    const actions = await getAdminActions(store, { adminUserId: "acct_admin1" });
    expect(actions).toHaveLength(1);
    expect(actions[0]!.adminUserId).toBe("acct_admin1");
  });

  test("getAdminActions filters by actionType", async () => {
    await logAdminAction(store, {
      adminUserId: "acct_admin",
      actionType: "creator_create",
    });
    await logAdminAction(store, {
      adminUserId: "acct_admin",
      actionType: "report_resolve",
    });

    const actions = await getAdminActions(store, { actionType: "creator_create" });
    expect(actions).toHaveLength(1);
    expect(actions[0]!.actionType).toBe("creator_create");
  });

  test("getAdminActions respects limit and offset", async () => {
    for (let i = 0; i < 5; i++) {
      await logAdminAction(store, {
        adminUserId: "acct_admin",
        actionType: "stats_export",
      });
    }

    const page1 = await getAdminActions(store, { limit: 2, offset: 0 });
    const page2 = await getAdminActions(store, { limit: 2, offset: 2 });

    expect(page1).toHaveLength(2);
    expect(page2).toHaveLength(2);
    expect(page1[0]!.actionId).not.toBe(page2[0]!.actionId);
  });
});
