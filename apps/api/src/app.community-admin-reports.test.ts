import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createApp } from "./app";
import { bootstrapAdminRoles, getAdminActions } from "./admin-auth";
import { adminActions, contentReports } from "./db/schema";
import { createSqliteStore, type SqliteStorePort } from "./sqlite-store";

const stores: SqliteStorePort[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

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

async function asAdmin(store: SqliteStorePort, app: ReturnType<typeof createApp>) {
  const reporter = await signup(app, "reporter@example.com");
  const admin = await signup(app, "admin@example.com");
  await bootstrapAdminRoles(store, { ADMIN_USER_IDS: admin.userId, ADMIN_EMAILS: "admin@example.com" });
  return { reporter, admin };
}

async function seedPendingReport(
  store: SqliteStorePort,
  reporterUserId: string,
  overrides: Partial<{ reportId: string; note: string }> = {},
) {
  const reportId = overrides.reportId ?? `rep_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  store.db
    .insert(contentReports)
    .values({
      reportId,
      reporterUserId,
      targetType: "username",
      targetId: "acct_target",
      reason: "spam",
      note: overrides.note ?? "looks like a bot",
      createdAt,
    })
    .run();
  return { reportId, createdAt };
}

describe("community admin reports", () => {
  it("GET /v1/community/admin/reports returns seeded pending reports for an admin", async () => {
    const { store, app } = open();
    const { reporter, admin } = await asAdmin(store, app);
    const seeded = await seedPendingReport(store, reporter.userId);

    const res = await app.request("/v1/community/admin/reports", {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reports: Array<Record<string, unknown>> };
    expect(body.reports).toHaveLength(1);
    expect(body.reports[0]).toMatchObject({
      reportId: seeded.reportId,
      targetType: "username",
      targetId: "acct_target",
      reason: "spam",
      note: "looks like a bot",
      reporterUserId: reporter.userId,
      createdAt: seeded.createdAt,
      resolvedAt: null,
      resolution: null,
    });
  });

  it("POST /v1/community/admin/reports/:reportId/resolve marks the report resolved and writes admin_actions", async () => {
    const { store, app } = open();
    const { reporter, admin } = await asAdmin(store, app);
    const seeded = await seedPendingReport(store, reporter.userId);

    const res = await app.request(`/v1/community/admin/reports/${seeded.reportId}/resolve`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${admin.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ action: "dismiss", notes: "duplicate of an earlier report" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });

    const [updated] = store.db
      .select()
      .from(contentReports)
      .where(eq(contentReports.reportId, seeded.reportId))
      .all();
    expect(updated?.resolution).toBe("dismiss");
    expect(updated?.resolvedAt).toEqual(expect.any(String));

    const listed = await app.request("/v1/community/admin/reports", {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ reports: [] });

    const actions = await getAdminActions(store, { actionType: "report_resolve" });
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      adminUserId: admin.userId,
      actionType: "report_resolve",
      targetType: "report",
      targetId: seeded.reportId,
    });
    expect(JSON.parse(actions[0]!.detailsJson)).toEqual({
      resolution: "dismiss",
      notes: "duplicate of an earlier report",
    });
  });

  it("POST resolve returns 404 and writes nothing when the report does not exist", async () => {
    const { store, app } = open();
    const { reporter, admin } = await asAdmin(store, app);
    const seeded = await seedPendingReport(store, reporter.userId, { reportId: "rep_still_pending" });

    const res = await app.request("/v1/community/admin/reports/rep_does_not_exist/resolve", {
      method: "POST",
      headers: {
        authorization: `Bearer ${admin.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ action: "dismiss", notes: "should not be recorded" }),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Report not found" });

    expect(await getAdminActions(store)).toEqual([]);
    expect(store.db.select().from(adminActions).all()).toEqual([]);

    const [pending] = store.db.select().from(contentReports).all();
    expect(pending).toMatchObject({
      reportId: seeded.reportId,
      resolvedAt: null,
      resolution: null,
    });
  });
});
