import { describe, expect, it, vi } from "vitest";
import {
  AGE_GATE_VERSION,
  CARDSIGHT_CONSENT_VERSION,
  CONFIRM_COULD_NOT_CONFIRM_MESSAGE,
  DEFAULT_INVITED_USER_ID,
  ciStillBitmap,
  type CardRecognitionProvider,
  type IdentifyCardRequest,
  type ObbBox,
} from "@cardflow/shared";
import { identifyCardMock } from "@cardflow/shared/mock";
import { createApp } from "./app";
import { createCardSightRecognitionProvider } from "./cardsight-adapter";
import { encodePngStill } from "./obb-phash-decode";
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

  it("a cached CardSight answer still runs the in-house matcher first", async () => {
    let scenario: "no-card" | "high-confidence" = "no-card";
    const local = spy("mock", async () => ({ ...identifyCardMock(scenario), provider: "mock" }) as never);
    const cardSight = spy("cardsight", async () => ({ ...identifyCardMock("high-confidence"), provider: "cardsight" }) as never);
    const store = createMemoryStore();
    store.ageConfirmations.confirm(DEFAULT_INVITED_USER_ID, AGE_GATE_VERSION, "2026-10-17T00:00:00.000Z");
    const app = createApp(store, {
      recognition: local.provider,
      cardSight: cardSight.provider,
      liveIdentifyEnabled: true,
      serverCache: true,
      now: () => new Date("2026-10-20T12:00:00.000Z"),
    });
    await allow(app);
    const first = await postScan(app);
    expect(first.status).toBe(201);
    expect(first.body.scan?.recognition.provider).toBe("cardsight");
    expect(local.calls).toHaveLength(1);
    expect(cardSight.calls).toHaveLength(1);

    scenario = "high-confidence";
    const second = await postScan(app);
    expect(second.status).toBe(201);
    expect(local.calls).toHaveLength(2);
    expect(cardSight.calls).toHaveLength(1);
    expect(second.body.scan?.recognition.provider).toBe("mock");
    expect(second.body.scan?.recognition.detections[0]?.confidence).toBe("High");
  });

  it("a malformed or non-JSON 200 body keeps the slot and the scan returns in-house or not sure, not a 5xx", async () => {
    const notJson = vi.fn(async () => new Response("not json", { status: 200, headers: { "content-type": "text/plain" } }));
    const missed = budgetedAdapter(notJson as typeof fetch);
    const empty = localResult("no-card");
    const missedApp = open(empty.provider, missed.adapter);
    await allow(missedApp.app);
    const unsure = await postScan(missedApp.app);
    expect(unsure.status).toBe(201);
    expect(unsure.body.scan?.recognition.ok).toBe(true);
    expect(unsure.body.scan?.recognition.error).toBeNull();
    expect(unsure.body.scan?.recognition.detections[0]?.confidence).toBe("Low");
    expect(missed.used()).toBe(1);
    expect(missedApp.store.consents.monthlyUse(await userId(missedApp.app), "2026-10")).toBe(1);

    const malformed = vi.fn(async () => new Response("{", { status: 200, headers: { "content-type": "application/json" } }));
    const kept = budgetedAdapter(malformed as typeof fetch);
    const guessed = localResult("ambiguous");
    const keptApp = open(guessed.provider, kept.adapter);
    await allow(keptApp.app);
    const inHouse = await postScan(keptApp.app);
    expect(inHouse.status).toBe(201);
    expect(inHouse.body.scan?.recognition.detections[0]?.name).toBe("Charizard");
    expect(kept.used()).toBe(1);
    expect(keptApp.store.consents.monthlyUse(await userId(keptApp.app), "2026-10")).toBe(1);
  });

  it("a guest makes zero CardSight calls", async () => {
    const local = localResult("no-card");
    const cardSight = spy("cardsight", async () => ({ ...identifyCardMock("high-confidence"), provider: "cardsight" }) as never);
    const app = createApp(createMemoryStore(), {
      devAutoSession: false,
      guestMode: true,
      recognition: local.provider,
      cardSight: cardSight.provider,
      liveIdentifyEnabled: true,
      serverCache: false,
    });
    const guest = ((await (await app.request("/v1/sessions/guest", { method: "POST" })).json()) as { token: string }).token;
    const form = new FormData();
    form.append("captureMethod", "camera_photo");
    form.append("image", new File([TINY_JPEG], "still.jpg", { type: "image/jpeg" }));
    const res = await app.request("/v1/scans", { method: "POST", body: form, headers: { authorization: `Bearer ${guest}` } });
    expect(res.status).toBe(403);
    expect(cardSight.calls).toHaveLength(0);
  });

  it("an under-18 account makes zero CardSight calls", async () => {
    const local = localResult("ambiguous");
    const cardSight = spy("cardsight", async () => ({ ...identifyCardMock("high-confidence"), provider: "cardsight" }) as never);
    const app = createApp(createMemoryStore(), {
      recognition: local.provider,
      cardSight: cardSight.provider,
      liveIdentifyEnabled: true,
      serverCache: false,
      now: () => new Date("2026-10-20T12:00:00.000Z"),
    });
    await allow(app);
    const scan = await postScan(app);
    expect(scan.status).toBe(201);
    expect(cardSight.calls).toHaveLength(0);
    expect(local.calls.length).toBeGreaterThan(0);
    expect(scan.body.scan?.recognition.detections[0]?.name).toBe("Charizard");
  });
});

function stillBox(score: number, cx: number): ObbBox {
  return { cx, cy: 32, width: 20, height: 28, angle: 0, score };
}

describe("multi-card stills do not skip CardSight when only some boxes resolve", () => {
  function stillApp(local: CardRecognitionProvider, cardSight: CardRecognitionProvider) {
    const store = createMemoryStore();
    store.ageConfirmations.confirm(DEFAULT_INVITED_USER_ID, AGE_GATE_VERSION, "2026-10-17T00:00:00.000Z");
    const png = encodePngStill(ciStillBitmap("base1-58"));
    const app = createApp(store, {
      recognition: local,
      cardSight,
      liveIdentifyEnabled: true,
      serverCache: false,
      stillDetector: { async detect() { return [stillBox(0.95, 16), stillBox(0.8, 34)]; } },
      now: () => new Date("2026-10-20T12:00:00.000Z"),
    });
    return { app, png };
  }

  async function postPng(app: App, png: Uint8Array) {
    const form = new FormData();
    form.append("captureMethod", "camera_photo");
    form.append("image", new File([png], "still.png", { type: "image/png" }));
    const res = await app.request("/v1/scans", { method: "POST", body: form });
    const body = (await res.json()) as {
      scan?: { recognition: { provider: string; detections: Array<{ confidence: string | null; name: string | null; vendorCardId: string | null }> } };
    };
    return { status: res.status, body };
  }

  it("two High boxes make zero CardSight calls", async () => {
    let calls = 0;
    const local = spy("mock", async () => {
      calls += 1;
      const id = calls === 1 ? "base1-58" : "base1-4";
      return {
        provider: "mock",
        ok: true,
        vendorRequestId: null,
        processingTimeMs: 1,
        error: null,
        detections: [{ ...identifyCardMock("high-confidence").detections[0]!, vendorCardId: id, name: id }],
      } as never;
    });
    const cardSight = spy("cardsight", async () => ({ ...identifyCardMock("high-confidence"), provider: "cardsight" }) as never);
    const { app, png } = stillApp(local.provider, cardSight.provider);
    await allow(app);
    const scan = await postPng(app, png);
    expect(scan.status).toBe(201);
    expect(cardSight.calls).toHaveLength(0);
    expect(local.calls).toHaveLength(2);
    expect(scan.body.scan?.recognition.detections).toHaveLength(2);
    expect(scan.body.scan?.recognition.detections.every((detection) => detection.confidence === "High")).toBe(true);
  });

  it("one resolved box of two is not confident and makes exactly one CardSight call", async () => {
    let calls = 0;
    const local = spy("mock", async () => {
      calls += 1;
      if (calls === 1) return { ...identifyCardMock("high-confidence"), provider: "mock" } as never;
      return { ...identifyCardMock("no-card"), provider: "mock" } as never;
    });
    const cardSight = spy("cardsight", async () => ({ ...identifyCardMock("high-confidence"), provider: "cardsight" }) as never);
    const { app, png } = stillApp(local.provider, cardSight.provider);
    await allow(app);
    const scan = await postPng(app, png);
    expect(scan.status).toBe(201);
    expect(local.calls).toHaveLength(2);
    expect(cardSight.calls).toHaveLength(1);
    expect(scan.body.scan?.recognition.provider).toBe("cardsight");
  });
});
