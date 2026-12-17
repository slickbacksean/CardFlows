import { afterEach, describe, expect, it } from "vitest";
import { FEATURE_DISABLED_CODE, type RemoteFeatureFlags } from "@cardflow/shared";
import { createApp } from "./app";
import { createSqliteStore, type SqliteStorePort } from "./sqlite-store";

/**
 * Sign-in gate (PRs 104/113) plus feature kill switches (trending / grading / livestream).
 *
 * Product: a disabled feature MAY return 503 `feature_disabled` before auth. Auth is not
 * reordered; these tests enable flags when asserting 401, and assert 503 separately when off.
 *
 * Classification is exhaustive against `app.routes`: a new HTTP route must land in PUBLIC,
 * OPS, a feature prefix, /admin (SPA shell), or /v1 (protected). Anything else fails.
 */
const PUBLIC: ReadonlyArray<string> = [
  "GET /health",
  "GET /admin",
  "GET /admin/*",
  "GET /v1/auth/providers",
  "POST /v1/sessions",
  "POST /v1/sessions/guest",
  "POST /v1/sessions/password",
  "POST /v1/sessions/social",
  "POST /v1/accounts",
  "POST /v1/password-resets",
  "POST /v1/password-resets/confirm",
];

type FeatureName = keyof RemoteFeatureFlags;
type RouteKind = "public" | "ops" | "protected" | FeatureName;

interface HttpRoute {
  key: string;
  method: string;
  path: string;
}

const stores: SqliteStorePort[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function concretePath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)(\{[^}]*\})?/g, "x1").replace(/\*$/, "x1");
}

function featureFor(path: string): FeatureName | null {
  if (path === "/v1/trending") return "trending";
  if (path === "/v1/livestream" || path.startsWith("/v1/livestream/")) return "livestream";
  if (path === "/v1/grading" || path.startsWith("/v1/grading/")) return "grading";
  if (path.startsWith("/v1/grade/")) return "grading";
  if (path.startsWith("/v1/inventory/") && path.includes("/grade-")) return "grading";
  return null;
}

function classify(method: string, path: string): RouteKind | null {
  const key = `${method} ${path}`;
  if (PUBLIC.includes(key)) return "public";
  if (path === "/ops" || path.startsWith("/ops/")) return "ops";
  const feature = featureFor(path);
  if (feature) return feature;
  if (path === "/v1" || path.startsWith("/v1/")) return "protected";
  return null;
}

function httpRoutes(app: ReturnType<typeof createApp>): HttpRoute[] {
  const routes = new Map<string, HttpRoute>();
  for (const route of app.routes) {
    if (route.method === "ALL") continue;
    const key = `${route.method} ${route.path}`;
    routes.set(key, { key, method: route.method, path: route.path });
  }
  return [...routes.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function coverage(routes: HttpRoute[]) {
  const counts = { public: 0, ops: 0, protected: 0, flagged: 0, unclassified: [] as string[] };
  for (const route of routes) {
    const kind = classify(route.method, route.path);
    if (kind === "public") counts.public += 1;
    else if (kind === "ops") counts.ops += 1;
    else if (kind === "protected") counts.protected += 1;
    else if (kind === "livestream" || kind === "grading" || kind === "trending") counts.flagged += 1;
    else counts.unclassified.push(route.key);
  }
  return counts;
}

function openApp(flags: {
  livestream?: boolean;
  grading?: boolean;
  trending?: boolean;
} = {}) {
  const store = createSqliteStore({ sqlitePath: ":memory:" });
  stores.push(store);
  const app = createApp(store, {
    devAutoSession: false,
    guestMode: true,
    appApiKey: null,
    opsToken: "test-ops-token",
    gradeJobs: true,
    livestreamEnabled: () => flags.livestream ?? true,
    gradingEnabled: () => flags.grading ?? true,
    trendingEnabled: () => flags.trending ?? true,
  });
  return { store, app };
}

function mintExpiredToken(store: SqliteStorePort): string {
  const at = new Date().toISOString();
  const account = store.accounts.createAccount({
    email: `expired-gate-${crypto.randomUUID()}@example.com`,
    passwordHash: "unused",
    at,
  });
  if (!account) throw new Error("failed to create account for expired session");
  return store.accounts.mintSession(account.userId, {
    guest: false,
    at,
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  }).token;
}

async function hit(
  app: ReturnType<typeof createApp>,
  route: HttpRoute,
  authorization?: string,
): Promise<{ status: number; body: { code?: string; feature?: string; error?: string } }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization !== undefined) headers.authorization = authorization;
  const res = await app.request(concretePath(route.path), {
    method: route.method,
    headers,
    body: route.method === "GET" || route.method === "HEAD" ? undefined : "{}",
  });
  const body = (await res.json().catch(() => ({}))) as { code?: string; feature?: string; error?: string };
  return { status: res.status, body };
}

const AUTH_CASES = [
  { name: "no token", authorization: undefined },
  { name: "malformed token", authorization: "Bearer" },
  { name: "invalid token", authorization: "Bearer not-a-session" },
] as const;

describe("server-side sign-in gate", () => {
  it("classifies every registered HTTP route (public / ops / flagged / protected)", () => {
    const { app } = openApp();
    const routes = httpRoutes(app);
    const counts = coverage(routes);
    expect(counts.unclassified, counts.unclassified.join(", ")).toEqual([]);
    for (const key of PUBLIC) {
      expect(routes.map((route) => route.key), `stale PUBLIC entry ${key}`).toContain(key);
    }
    expect(counts.public).toBe(PUBLIC.length);
    expect(counts.ops).toBeGreaterThan(0);
    expect(counts.flagged).toBeGreaterThan(0);
    expect(counts.protected).toBeGreaterThan(50);
    // Coverage snapshot: public=11, ops=5, flagged=22 (livestream/grading/trending), protected=the rest of /v1.
    for (const must of [
      "POST /v1/scans",
      "GET /v1/inventory",
      "POST /v1/grading/batch",
      "POST /v1/livestream/identify",
      "POST /v1/account/delete",
      "GET /v1/trending",
    ]) {
      expect(routes.map((route) => route.key), must).toContain(must);
    }
  });

  it("public routes do not require a session", async () => {
    const { app } = openApp();
    const routes = httpRoutes(app).filter((route) => classify(route.method, route.path) === "public");
    expect(routes.length).toBe(PUBLIC.length);
    for (const route of routes) {
      const none = await hit(app, route);
      expect(none.body.error, `${route.key} no token must skip the session gate`).not.toBe("Unauthorized");
      const invalid = await hit(app, route, "Bearer not-a-session");
      expect(invalid.body.error, `${route.key} invalid token must skip the session gate`).not.toBe("Unauthorized");
    }
  });

  it("ops routes 401 without their own token", async () => {
    const { app } = openApp();
    const routes = httpRoutes(app).filter((route) => classify(route.method, route.path) === "ops");
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      expect((await hit(app, route)).status, route.key).toBe(401);
      expect((await hit(app, route, "Bearer")).status, `${route.key} malformed`).toBe(401);
      expect((await hit(app, route, "Bearer wrong-ops-token")).status, `${route.key} invalid`).toBe(401);
    }
  });

  it("401 without a valid session on every protected and flagged route when features are on", async () => {
    const { store, app } = openApp({ livestream: true, grading: true, trending: true });
    const expired = mintExpiredToken(store);
    const routes = httpRoutes(app).filter((route) => {
      const kind = classify(route.method, route.path);
      return kind === "protected" || kind === "livestream" || kind === "grading" || kind === "trending";
    });
    expect(routes.length).toBeGreaterThan(50);
    for (const route of routes) {
      for (const authCase of AUTH_CASES) {
        const res = await hit(app, route, authCase.authorization);
        expect(res.status, `${route.key} ${authCase.name}`).toBe(401);
        expect(res.body.code, `${route.key} ${authCase.name} must not be feature_disabled`).not.toBe(
          FEATURE_DISABLED_CODE,
        );
      }
      const expiredRes = await hit(app, route, `Bearer ${expired}`);
      expect(expiredRes.status, `${route.key} expired token`).toBe(401);
      expect(expiredRes.body.code, `${route.key} expired token`).not.toBe(FEATURE_DISABLED_CODE);
    }
  });

  it("flagged routes return 503 feature_disabled when the flag is off (before auth)", async () => {
    const { app } = openApp({ livestream: false, grading: false, trending: false });
    const routes = httpRoutes(app);
    const flagged = routes.filter((route) => {
      const kind = classify(route.method, route.path);
      return kind === "livestream" || kind === "grading" || kind === "trending";
    });
    expect(flagged.length).toBeGreaterThan(0);
    for (const route of flagged) {
      const feature = featureFor(route.path);
      const res = await hit(app, route);
      expect(res.status, route.key).toBe(503);
      expect(res.body.code, route.key).toBe(FEATURE_DISABLED_CODE);
      expect(res.body.feature, route.key).toBe(feature);
    }

    const unexpected: string[] = [];
    for (const route of routes) {
      if (classify(route.method, route.path) !== "protected") continue;
      const res = await hit(app, route);
      if (res.status === 503 && res.body.code === FEATURE_DISABLED_CODE) unexpected.push(route.key);
    }
    expect(unexpected, `unclassified feature_disabled routes: ${unexpected.join(", ")}`).toEqual([]);
  });
});
