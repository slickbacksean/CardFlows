import { describe, expect, it, vi } from "vitest";
import {
  AGE_GATE_VERSION,
  CARDSIGHT_CONSENT_VERSION,
  CONFIRM_COULD_NOT_CONFIRM_MESSAGE,
  DEFAULT_INVITED_USER_ID,
  type CardRecognitionProvider,
  type IdentifyCardRequest,
} from "@cardflow/shared";
import { identifyCardMock } from "@cardflow/shared/mock";
import { createApp } from "./app";
import { createCardSightRecognitionProvider } from "./cardsight-adapter";
import { createMemoryStore } from "./store";

const TINY_JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

function spy(name: string, identify: CardRecognitionProvider["identifyCard"]) {
  const calls: IdentifyCardRequest[] = [];
  const provider: CardRecognitionProvider = {
    name: name as CardRecognitionProvider["name"],
    async identifyCard(req) {
      calls.push(req);
      return identify(req);
    },
  };
  return { calls, provider };
}

function localResult(scenario: "high-confidence" | "ambiguous" | "no-card") {
  return spy("mock", async () => ({ ...identifyCardMock(scenario), provider: "mock" }) as never);
}

function open(local: CardRecognitionProvider, cardSight: CardRecognitionProvider, cap = 50) {
  const store = createMemoryStore();
  store.ageConfirmations.confirm(DEFAULT_INVITED_USER_ID, AGE_GATE_VERSION, "2026-10-17T00:00:00.000Z");
  const app = createApp(store, {
    recognition: local,
    cardSight,
    liveIdentifyEnabled: true,
    serverCache: false,
    cardSightUserCaps: { signedIn: cap },
    now: () => new Date("2026-10-20T12:00:00.000Z"),
  });
  return { app, store };
}

type App = ReturnType<typeof createApp>;

async function allow(app: App) {
  const res = await app.request("/v1/consents/cardsight", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ granted: true, version: CARDSIGHT_CONSENT_VERSION }),
  });
  expect(res.status).toBe(200);
}

async function postScan(app: App) {
  const form = new FormData();
  form.append("captureMethod", "camera_photo");
  form.append("image", new File([TINY_JPEG], "still.jpg", { type: "image/jpeg" }));
  const res = await app.request("/v1/scans", { method: "POST", body: form });
  const body = (await res.json()) as {
    ok: boolean;
    error?: string;
    scan?: {
      recognition: {
        ok: boolean;
        provider: string;
        error: { code: string; message: string } | null;
        detections: Array<{ confidence: string | null; matchLevel: string | null; name: string | null }>;
      };
      mapping: {
        status: string;
        tcgdexId: string | null;
        canonicalCard: unknown;
        userConfirmation: { recommendedUx: string };
      };
    };
  };
  return { status: res.status, body };
}

async function userId(app: App) {
  return ((await (await app.request("/v1/identity")).json()) as { identity: { userId: string } }).identity.userId;
}

function budgetedAdapter(fetchImpl: typeof fetch, maxRetries = 0) {
  let globalUsed = 0;
  const adapter = createCardSightRecognitionProvider({
    apiKey: "unit-test-key",
    fetch: fetchImpl,
    timeoutMs: 20,
    maxRetries,
    sleep: async () => {},
    consumeBudget: () => {
      globalUsed += 1;
      return true;
    },
    releaseBudget: () => {
      globalUsed -= 1;
    },
  });
  return { adapter, used: () => globalUsed };
}

describe("Scan a Card calls CardSight only as a fallback", () => {
  it("zero CardSight calls when the in-house matcher is confident", async () => {
    const local = localResult("high-confidence");
    const cardSight = spy("cardsight", async () => ({ ...identifyCardMock("high-confidence"), provider: "cardsight" }) as never);
    const { app } = open(local.provider, cardSight.provider);
    await allow(app);
    const scan = await postScan(app);
    expect(scan.status).toBe(201);
    expect(cardSight.calls).toHaveLength(0);
    expect(local.calls.length).toBeGreaterThan(0);
    expect(scan.body.scan?.recognition.detections[0]?.name).toBe("Pikachu");
  });

  it("exactly one CardSight call when the in-house result is not confident and consent and budget allow", async () => {
    const local = localResult("no-card");
    const cardSight = spy("cardsight", async () => ({ ...identifyCardMock("high-confidence"), provider: "cardsight" }) as never);
    const { app } = open(local.provider, cardSight.provider);
    await allow(app);
    const scan = await postScan(app);
    expect(scan.status).toBe(201);
    expect(cardSight.calls).toHaveLength(1);
    expect(local.calls).toHaveLength(1);
    expect(scan.body.scan?.recognition.detections[0]?.name).toBe("Pikachu");
    expect(scan.body.scan?.recognition.provider).toBe("cardsight");
  });

  it("zero CardSight calls without consent", async () => {
    const local = localResult("no-card");
    const cardSight = spy("cardsight", async () => ({ ...identifyCardMock("high-confidence"), provider: "cardsight" }) as never);
    const { app } = open(local.provider, cardSight.provider);
    const scan = await postScan(app);
    expect(scan.status).toBe(201);
    expect(cardSight.calls).toHaveLength(0);
    expect(local.calls.length).toBeGreaterThan(0);
    expect(scan.body.scan?.recognition.detections).toEqual([]);
  });

  it("zero CardSight calls when the user is over the monthly cap", async () => {
    const local = localResult("no-card");
    const cardSight = spy("cardsight", async () => ({ ...identifyCardMock("high-confidence"), provider: "cardsight" }) as never);
    const { app, store } = open(local.provider, cardSight.provider, 1);
    await allow(app);
    await postScan(app);
    await postScan(app);
    expect(cardSight.calls).toHaveLength(1);
    expect(store.consents.monthlyUse(await userId(app), "2026-10")).toBe(1);
  });

  it("a timeout counts against the per-user cap and the global budget", async () => {
    const local = localResult("no-card");
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const abort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (init?.signal?.aborted) {
            abort();
            return;
          }
          init?.signal?.addEventListener("abort", abort, { once: true });
        }),
    );
    const { adapter, used } = budgetedAdapter(fetchMock as typeof fetch);
    const { app, store } = open(local.provider, adapter);
    await allow(app);
    const scan = await postScan(app);
    expect(scan.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(scan.body.scan?.recognition.ok).toBe(true);
    expect(scan.body.scan?.recognition.error).toBeNull();
    expect(used()).toBe(1);
    expect(store.consents.monthlyUse(await userId(app), "2026-10")).toBe(1);
  });

  it("a connection refused error refunds the reserved CardSight call", async () => {
    const local = localResult("no-card");
    const fetchMock = vi.fn(async () => {
      throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), { code: "ECONNREFUSED" });
    });
    const { adapter, used } = budgetedAdapter(fetchMock as typeof fetch);
    const { app, store } = open(local.provider, adapter);
    await allow(app);
    const scan = await postScan(app);
    expect(scan.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(used()).toBe(0);
    expect(store.consents.monthlyUse(await userId(app), "2026-10")).toBe(0);
    expect(scan.body.scan?.recognition.detections[0]?.confidence).toBe("Low");
  });

  it("a DNS failure refunds the reserved CardSight call", async () => {
    const local = localResult("no-card");
    const fetchMock = vi.fn(async () => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { cause: { code: "ENOTFOUND" } });
    });
    const { adapter, used } = budgetedAdapter(fetchMock as typeof fetch);
    const { app, store } = open(local.provider, adapter);
    await allow(app);
    const scan = await postScan(app);
    expect(scan.status).toBe(201);
    expect(used()).toBe(0);
    expect(store.consents.monthlyUse(await userId(app), "2026-10")).toBe(0);
  });

  it("a CardSight 500 keeps the slot and the scan returns not sure, not a 5xx", async () => {
    const local = localResult("no-card");
    const fetchMock = vi.fn(async () => new Response("upstream", { status: 500 }));
    const { adapter, used } = budgetedAdapter(fetchMock as typeof fetch);
    const { app, store } = open(local.provider, adapter);
    await allow(app);
    const scan = await postScan(app);
    expect(scan.status).toBe(201);
    expect(used()).toBe(1);
    expect(store.consents.monthlyUse(await userId(app), "2026-10")).toBe(1);
    expect(scan.body.scan?.recognition.detections[0]?.confidence).toBe("Low");
  });

  it("CardSight throws an error and the scan succeeds with the in-house result", async () => {
    const local = localResult("ambiguous");
    const cardSight = spy("cardsight", async () => {
      throw new Error("vendor blew up sk_live_SECRETKEY");
    });
    const { app, store } = open(local.provider, cardSight.provider);
    await allow(app);
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const scan = await postScan(app);
      expect(scan.status).toBe(201);
      expect(scan.status).toBeLessThan(500);
      expect(cardSight.calls).toHaveLength(1);
      expect(scan.body.scan?.recognition.ok).toBe(true);
      expect(scan.body.scan?.recognition.detections[0]?.name).toBe("Charizard");
      expect(store.consents.monthlyUse(await userId(app), "2026-10")).toBe(1);
      const logged = log.mock.calls.map((call) => call.map((part) => String(part)).join(" ")).join("\n");
      const payload = JSON.stringify(scan.body);
      expect(payload).not.toContain("sk_live_SECRETKEY");
      expect(logged).not.toContain("sk_live_SECRETKEY");
      expect(logged).toContain("cardsight_scan_fallback");
      expect(logged).toContain("THROW");
    } finally {
      log.mockRestore();
    }
  });

  it("CardSight times out with no in-house match and the scan returns not sure, not a 5xx", async () => {
    const local = localResult("no-card");
    const cardSight = spy("cardsight", async () => {
      throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    });
    const { app, store } = open(local.provider, cardSight.provider);
    await allow(app);
    const scan = await postScan(app);
    expect(scan.status).toBe(201);
    expect(scan.status).not.toBeGreaterThanOrEqual(500);
    expect(scan.body.ok).toBe(true);
    expect(scan.body.scan?.recognition.ok).toBe(true);
    expect(scan.body.scan?.recognition.error).toBeNull();
    expect(scan.body.scan?.recognition.provider).not.toBe("cardsight");
    expect(scan.body.scan?.recognition.detections[0]).toMatchObject({
      confidence: "Low",
      matchLevel: "none",
      name: null,
    });
    expect(scan.body.scan?.mapping.status).toBe("no_match");
    expect(scan.body.scan?.mapping.tcgdexId).toBeNull();
    expect(scan.body.scan?.mapping.canonicalCard).toBeNull();
    expect(scan.body.scan?.mapping.userConfirmation.recommendedUx).toBe(CONFIRM_COULD_NOT_CONFIRM_MESSAGE);
    expect(store.consents.monthlyUse(await userId(app), "2026-10")).toBe(1);
  });
});
