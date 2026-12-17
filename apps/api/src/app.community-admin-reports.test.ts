import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { bootstrapAdminRoles } from "./admin-auth";
import { createSqliteStore, type SqliteStorePort } from "./sqlite-store";

const stores: SqliteStorePort[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function open() {
  const store = createSqliteStore({ sqlitePath: ":memory:" });
  stores.push(store);
  return { store, app: createApp(store, { devAutoSession: false, guestMode: false, appApiKey: null }) };
}

type App = ReturnType<typeof createApp>;

async function call(
  app: App,
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {},
) {
  const res = await app.request(path, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: {
      "content-type": "application/json",
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

const PW = "correct horse battery";
const LIST = "/v1/community/admin/reports";
const RESOLVE = "/v1/community/admin/reports/r1/resolve";

async function signup(app: App, email: string) {
  const up = await call(app, "/v1/accounts", { body: { email, password: PW } });
  expect(up.status, `signup ${email}`).toBe(200);
  return {
    token: up.body.token as string,
    userId: (up.body.identity as { userId: string }).userId,
  };
}

describe("community admin report routes", () => {
  it("GET reports: 401 unauthenticated, 403 non-admin, 200 admin", async () => {
    const { store, app } = open();
    expect((await call(app, LIST)).status).toBe(401);

    const user = await signup(app, "user@example.com");
    expect((await call(app, LIST, { token: user.token })).status).toBe(403);

    const admin = await signup(app, "admin@example.com");
    await bootstrapAdminRoles(store, { ADMIN_USER_IDS: admin.userId });
    const allowed = await call(app, LIST, { token: admin.token });
    expect(allowed.status).toBe(200);
    expect(allowed.body).toMatchObject({ reports: [] });
  });

  it("POST resolve: 401 unauthenticated, 403 non-admin, admin passes the role check", async () => {
    const { store, app } = open();
    const body = { action: "dismiss" };
    expect((await call(app, RESOLVE, { method: "POST", body })).status).toBe(401);

    const user = await signup(app, "user@example.com");
    expect((await call(app, RESOLVE, { method: "POST", body, token: user.token })).status).toBe(403);

    const admin = await signup(app, "admin@example.com");
    await bootstrapAdminRoles(store, { ADMIN_USER_IDS: admin.userId });
    const allowed = await call(app, RESOLVE, { method: "POST", body, token: admin.token });
    expect(allowed.status).not.toBe(401);
    expect(allowed.status).not.toBe(403);
  });
});
