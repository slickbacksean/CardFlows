import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { bootstrapAdminRoles } from "./admin-auth";
import { createSqliteStore, type SqliteStorePort } from "./sqlite-store";

/**
 * Admin data APIs must require a session (401) and an admin role (403).
 * The /admin SPA shell is public HTML; JSON under /v1/admin*, /v1/community/admin*,
 * and /v1/newsletter/admin* is not.
 *
 * Every registered admin JSON route must appear in ADMIN_DATA_ROUTES or the suite fails.
 * Handlers in routes/admin.ts that the SPA calls but that are not registered are listed
 * separately and must still 401 without a session (the /v1 auth middleware) and must not
 * return admin data to a non-admin.
 */
const ADMIN_DATA_ROUTES: ReadonlyArray<{ method: string; path: string }> = [
  { method: "GET", path: "/v1/admin/training-data/export" },
  { method: "GET", path: "/v1/admin/training-data/corrections/:feedbackId" },
  { method: "GET", path: "/v1/community/admin/reports" },
  { method: "POST", path: "/v1/community/admin/reports/:reportId/resolve" },
  { method: "POST", path: "/v1/newsletter/admin/draft" },
  { method: "GET", path: "/v1/newsletter/admin/issues" },
  { method: "GET", path: "/v1/newsletter/admin/issues/:issueId" },
  { method: "GET", path: "/v1/newsletter/admin/issues/:issueId/preview" },
  { method: "POST", path: "/v1/newsletter/admin/issues/:issueId/test" },
  { method: "POST", path: "/v1/newsletter/admin/issues/:issueId/approve-send" },
];

/** Called by apps/admin and the mobile admin screens; handlers exist in routes/admin.ts but are not wired in createApp. */
const UNWIRED_ADMIN_SPA_ROUTES: ReadonlyArray<{ method: string; path: string }> = [
  { method: "GET", path: "/v1/admin/stats/dashboard" },
  { method: "GET", path: "/v1/admin/stats/users" },
  { method: "GET", path: "/v1/admin/stats/scans" },
  { method: "GET", path: "/v1/admin/stats/purchases" },
  { method: "GET", path: "/v1/admin/stats/community" },
  { method: "GET", path: "/v1/admin/creators" },
  { method: "POST", path: "/v1/admin/creators" },
  { method: "GET", path: "/v1/admin/creators/leaderboard" },
  { method: "GET", path: "/v1/admin/creators/:creatorId" },
  { method: "PUT", path: "/v1/admin/creators/:creatorId" },
  { method: "DELETE", path: "/v1/admin/creators/:creatorId" },
  { method: "GET", path: "/v1/admin/creators/:creatorId/export" },
  { method: "GET", path: "/v1/admin/audit-log" },
  { method: "GET", path: "/v1/admin/check" },
  { method: "POST", path: "/v1/admin/login" },
  { method: "POST", path: "/v1/admin/logout" },
];

const ADMIN_SPA_SHELL: ReadonlyArray<string> = ["GET /admin", "GET /admin/*"];

const stores: SqliteStorePort[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function concretePath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)(\{[^}]*\})?/g, "x1").replace(/\*$/, "x1");
}

function isAdminJsonRoute(method: string, path: string): boolean {
  if (method === "ALL") return false;
  if (path.startsWith("/v1/admin")) return true;
  if (path.includes("/admin/") && path.startsWith("/v1/")) return true;
  return false;
}

function open() {
  const store = createSqliteStore({ sqlitePath: ":memory:" });
  stores.push(store);
  const app = createApp(store, {
    devAutoSession: false,
    guestMode: false,
    appApiKey: null,
    opsToken: "test-ops-token",
    livestreamEnabled: () => true,
    gradingEnabled: () => true,
    trendingEnabled: () => true,
  });
  return { store, app };
}

async function signup(
  app: ReturnType<typeof createApp>,
  email: string,
): Promise<{ token: string; userId: string }> {
  const res = await app.request("/v1/accounts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "correct horse battery" }),
  });
  const body = (await res.json()) as { token: string; identity: { userId: string } };
  expect(res.status, `signup ${email}`).toBe(200);
  return { token: body.token, userId: body.identity.userId };
}

async function hit(
  app: ReturnType<typeof createApp>,
  method: string,
  path: string,
  token?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await app.request(concretePath(path), {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : "{}",
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

describe("admin data API gate", () => {
  it("every registered admin JSON route is listed in ADMIN_DATA_ROUTES", () => {
    const { app } = open();
    const registered = new Set<string>();
    for (const route of app.routes) {
      if (!isAdminJsonRoute(route.method, route.path)) continue;
      registered.add(`${route.method} ${route.path}`);
    }
    const listed = new Set(ADMIN_DATA_ROUTES.map((route) => `${route.method} ${route.path}`));
    const missing = [...registered].filter((key) => !listed.has(key));
    const stale = [...listed].filter((key) => !registered.has(key));
    expect(missing, `unlisted admin JSON routes: ${missing.join(", ")}`).toEqual([]);
    expect(stale, `stale ADMIN_DATA_ROUTES entries: ${stale.join(", ")}`).toEqual([]);
  });

  it("unwired admin SPA JSON routes are not registered", () => {
    const { app } = open();
    const registered = new Set(
      app.routes.filter((route) => route.method !== "ALL").map((route) => `${route.method} ${route.path}`),
    );
    for (const route of UNWIRED_ADMIN_SPA_ROUTES) {
      expect(registered.has(`${route.method} ${route.path}`), `${route.method} ${route.path} is wired`).toBe(false);
    }
  });

  it("the /admin page shell is public", async () => {
    const { app } = open();
    for (const key of ADMIN_SPA_SHELL) {
      const [method, path] = [key.split(" ")[0]!, key.split(" ").slice(1).join(" ")];
      const res = await hit(app, method, path);
      expect(res.status, key).not.toBe(401);
      expect(res.status, key).not.toBe(403);
    }
  });

  it("401 unauthenticated and 403 non-admin on every registered admin data route", async () => {
    const { store, app } = open();
    const user = await signup(app, "user@example.com");
    const admin = await signup(app, "admin@example.com");
    await bootstrapAdminRoles(store, { ADMIN_EMAILS: "admin@example.com", ADMIN_USER_IDS: admin.userId });
    const prevIds = process.env.ADMIN_USER_IDS;
    const prevEmails = process.env.ADMIN_EMAILS;
    process.env.ADMIN_USER_IDS = admin.userId;
    process.env.ADMIN_EMAILS = "admin@example.com";
    try {
      for (const route of ADMIN_DATA_ROUTES) {
        const key = `${route.method} ${route.path}`;
        const none = await hit(app, route.method, route.path);
        expect(none.status, `${key} unauthenticated`).toBe(401);

        const forbidden = await hit(app, route.method, route.path, user.token);
        expect(forbidden.status, `${key} non-admin`).toBe(403);

        const allowed = await hit(app, route.method, route.path, admin.token);
        expect(allowed.status, `${key} admin must not be 401`).not.toBe(401);
        expect(allowed.status, `${key} admin must not be 403`).not.toBe(403);
      }
    } finally {
      if (prevIds === undefined) delete process.env.ADMIN_USER_IDS;
      else process.env.ADMIN_USER_IDS = prevIds;
      if (prevEmails === undefined) delete process.env.ADMIN_EMAILS;
      else process.env.ADMIN_EMAILS = prevEmails;
    }
  });

  it("unwired admin SPA JSON endpoints 401 without a session and do not leak data to a non-admin", async () => {
    const { app } = open();
    const user = await signup(app, "viewer@example.com");
    for (const route of UNWIRED_ADMIN_SPA_ROUTES) {
      const key = `${route.method} ${route.path}`;
      const none = await hit(app, route.method, route.path);
      expect(none.status, `${key} unauthenticated`).toBe(401);
      const asUser = await hit(app, route.method, route.path, user.token);
      expect(asUser.status, `${key} non-admin`).toBe(404);
      expect(asUser.body).not.toMatchObject({ users: expect.anything() });
      expect(asUser.body).not.toMatchObject({ creators: expect.anything() });
      expect(asUser.body).not.toMatchObject({ actions: expect.anything() });
    }
  });
});
