import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMockCardRecognitionProvider } from "@cardflow/shared";
import { identifyCardMock } from "@cardflow/shared/mock";
import { describe, expect, it, vi } from "vitest";
import {
  IN_HOUSE_SCAN_CONFIDENCE_GATE,
  cardSightAdapterFromEnv,
  cardSightRequestNeverSent,
  createCardSightRecognitionProvider,
  createRecognitionWithFallback,
  inHouseScanHasAnswer,
  inHouseScanIsConfident,
} from "./cardsight-adapter";
import { resolveRecognitionSelection } from "./recognition-env";

const dir = path.dirname(fileURLToPath(import.meta.url));
const wire = (name: string) => JSON.parse(readFileSync(path.join(dir, "fixtures", name), "utf8")) as unknown;
const req = { image: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" as const };
const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const noSleep = async () => {};

describe("P1-05 CardSight adapter (recorded responses)", () => {
  it("maps a high-confidence exact match and sends the key only as a header", async () => {
    const fetchMock = vi.fn(async () => json(200, wire("cardsight-wire-high.json")));
    const provider = createCardSightRecognitionProvider({ apiKey: "k", fetch: fetchMock as never, sleep: noSleep });
    const result = await provider.identifyCard(req);
    expect(result).toMatchObject({ provider: "cardsight", ok: true, vendorRequestId: "req_wire_high_001", processingTimeMs: 412 });
    expect(result.detections[0]).toMatchObject({ confidence: "High", name: "Pikachu", setName: "Base Set", number: "58" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.cardsight.ai/v1/identify/card");
    expect((init.headers as Record<string, string>)["X-API-Key"]).toBe("k");
  });

  it("maps suggestions into ranked candidates", async () => {
    const provider = createCardSightRecognitionProvider({ apiKey: "k", fetch: (async () => json(200, wire("cardsight-wire-ambiguous.json"))) as never });
    const det = (await provider.identifyCard(req)).detections[0]!;
    expect(det.confidence).toBe("Medium");
    expect(det.candidates.map((c) => c.setName)).toEqual(["Base Set 2", "Legendary Collection"]);
  });

  it("does not retry 5xx, 408, or other 4xx (one billable request)", async () => {
    const flaky = vi.fn().mockResolvedValueOnce(json(503)).mockResolvedValueOnce(json(200, wire("cardsight-wire-high.json")));
    const missed = await createCardSightRecognitionProvider({ apiKey: "k", fetch: flaky as never, sleep: noSleep }).identifyCard(req);
    expect(missed.ok).toBe(false);
    expect(missed.error?.code).toBe("PROVIDER_UNAVAILABLE");
    expect(flaky).toHaveBeenCalledTimes(1);

    const down = vi.fn(async () => json(500));
    const failed = await createCardSightRecognitionProvider({ apiKey: "k", fetch: down as never, sleep: noSleep }).identifyCard(req);
    expect(down).toHaveBeenCalledTimes(1);
    expect(failed.error).toMatchObject({ code: "PROVIDER_UNAVAILABLE", retryable: true });

    const timedOut = vi.fn(async () => json(408));
    const timeout = await createCardSightRecognitionProvider({ apiKey: "k", fetch: timedOut as never, sleep: noSleep }).identifyCard(req);
    expect(timedOut).toHaveBeenCalledTimes(1);
    expect(timeout.error?.code).toBe("PROVIDER_TIMEOUT");

    const onAlert = vi.fn();
    const auth = vi.fn(async () => json(401));
    const denied = await createCardSightRecognitionProvider({ apiKey: "bad", fetch: auth as never, sleep: noSleep, onAlert }).identifyCard(req);
    expect(auth).toHaveBeenCalledTimes(1);
    expect(denied.error?.code).toBe("PROVIDER_AUTH");
    expect(onAlert).toHaveBeenCalledWith({ code: "PROVIDER_AUTH", httpStatus: 401 });

    const limited = vi.fn(async () => json(429));
    expect((await createCardSightRecognitionProvider({ apiKey: "k", fetch: limited as never, sleep: noSleep }).identifyCard(req)).error?.code).toBe("RATE_LIMITED");
    expect(limited).toHaveBeenCalledTimes(1);

    const badRequest = vi.fn(async () => json(400));
    expect((await createCardSightRecognitionProvider({ apiKey: "k", fetch: badRequest as never, sleep: noSleep }).identifyCard(req)).error?.code).toBe("BAD_REQUEST");
    expect(badRequest).toHaveBeenCalledTimes(1);
  });

  it("times out once and does not retry the abort", async () => {
    const hang = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))));
    const result = await createCardSightRecognitionProvider({ apiKey: "k", fetch: hang as never, timeoutMs: 5, sleep: noSleep }).identifyCard(req);
    expect(hang).toHaveBeenCalledTimes(1);
    expect(result.error?.code).toBe("PROVIDER_TIMEOUT");
  });

  it("keeps the reserved call on timeout, 4xx, and 5xx, and refunds only a request that never left", async () => {
    const consumeBudget = vi.fn(() => true);
    const releaseBudget = vi.fn();
    const okFetch = vi.fn(async () => json(200, { detections: [{ confidence: "high", card: { name: "Pikachu" } }] }));
    await createCardSightRecognitionProvider({
      apiKey: "k",
      fetch: okFetch as never,
      consumeBudget,
      releaseBudget,
      sleep: noSleep,
    }).identifyCard(req);
    expect(consumeBudget).toHaveBeenCalledTimes(1);
    expect(releaseBudget).not.toHaveBeenCalled();

    const keep = async (status: number) => {
      const release = vi.fn();
      const fetchMock = vi.fn(async () => new Response("{}", { status }));
      const result = await createCardSightRecognitionProvider({
        apiKey: "k",
        fetch: fetchMock as never,
        consumeBudget: () => true,
        releaseBudget: release,
        sleep: noSleep,
        maxRetries: 0,
      }).identifyCard(req);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(release).not.toHaveBeenCalled();
      expect(result.ok).toBe(false);
    };
    await keep(500);
    await keep(400);
    await keep(408);

    const timeoutRelease = vi.fn();
    const hang = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))));
    const timed = await createCardSightRecognitionProvider({
      apiKey: "k",
      fetch: hang as never,
      consumeBudget: () => true,
      releaseBudget: timeoutRelease,
      sleep: noSleep,
      timeoutMs: 5,
      maxRetries: 0,
    }).identifyCard(req);
    expect(timed.error?.code).toBe("PROVIDER_TIMEOUT");
    expect(timeoutRelease).not.toHaveBeenCalled();

    const badBodyRelease = vi.fn();
    await createCardSightRecognitionProvider({
      apiKey: "k",
      fetch: (async () => json(200, { success: false })) as never,
      consumeBudget: () => true,
      releaseBudget: badBodyRelease,
      sleep: noSleep,
      maxRetries: 0,
    }).identifyCard(req);
    expect(badBodyRelease).not.toHaveBeenCalled();

    const refusedRelease = vi.fn();
    const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const refusedResult = await createCardSightRecognitionProvider({
      apiKey: "k",
      fetch: (async () => {
        throw refused;
      }) as never,
      consumeBudget: () => true,
      releaseBudget: refusedRelease,
      sleep: noSleep,
      maxRetries: 0,
    }).identifyCard(req);
    expect(refusedResult.error?.code).toBe("PROVIDER_UNREACHABLE");
    expect(refusedRelease).toHaveBeenCalledTimes(1);

    const dnsRelease = vi.fn();
    const dns = Object.assign(new Error("getaddrinfo ENOTFOUND"), { cause: { code: "ENOTFOUND" } });
    const dnsResult = await createCardSightRecognitionProvider({
      apiKey: "k",
      fetch: (async () => {
        throw dns;
      }) as never,
      consumeBudget: () => true,
      releaseBudget: dnsRelease,
      sleep: noSleep,
      maxRetries: 0,
    }).identifyCard(req);
    expect(dnsResult.error?.code).toBe("PROVIDER_UNREACHABLE");
    expect(dnsRelease).toHaveBeenCalledTimes(1);
    expect(cardSightRequestNeverSent(Object.assign(new Error("reset"), { code: "ECONNRESET" }))).toBe(false);
    expect(cardSightRequestNeverSent(new Error("read ECONNRESET after getaddrinfo ENOTFOUND"))).toBe(false);
    expect(cardSightRequestNeverSent(new Error("upstream body mentioned CERT_HAS_EXPIRED then ETIMEDOUT"))).toBe(false);
    expect(cardSightRequestNeverSent(new Error("self signed certificate"))).toBe(true);
    expect(cardSightRequestNeverSent(new Error("certificate catalog updated"))).toBe(false);
  });

  it("retries a connection that never reached CardSight under the same reservation", async () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(refused)
      .mockResolvedValueOnce(json(200, { detections: [{ confidence: "high", card: { name: "Pikachu" } }] }));
    const releaseBudget = vi.fn();
    const result = await createCardSightRecognitionProvider({
      apiKey: "k",
      fetch: fetchMock as never,
      consumeBudget: () => true,
      releaseBudget,
      sleep: noSleep,
      maxRetries: 2,
    }).identifyCard(req);
    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(releaseBudget).not.toHaveBeenCalled();
  });

  it("quota exhausted → no call, alert, and the in-house result answers", async () => {
    const fetchMock = vi.fn();
    const onAlert = vi.fn();
    const onFallback = vi.fn();
    const primary = createCardSightRecognitionProvider({ apiKey: "k", fetch: fetchMock as never, budgetAvailable: () => false, onAlert });
    const provider = createRecognitionWithFallback(primary, createMockCardRecognitionProvider({ defaultScenario: "no-card" }), onFallback);
    const result = await provider.identifyCard(req);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onAlert).toHaveBeenCalledWith({ code: "QUOTA_EXCEEDED" });
    expect(onFallback).toHaveBeenCalledWith("QUOTA_EXCEEDED");
    expect(result.ok).toBe(true);
    expect(result.detections[0]?.confidence).toBe("Low");
  });

  it("is off unless explicitly enabled with a key, and env selection never picks CardSight", () => {
    expect(cardSightAdapterFromEnv({})).toBeNull();
    expect(cardSightAdapterFromEnv({ CARDSIGHT_API_KEY: "k" })).toBeNull();
    expect(cardSightAdapterFromEnv({ CARD_FLOW_CARDSIGHT_ADAPTER: "on" })).toBeNull();
    expect(cardSightAdapterFromEnv({ CARD_FLOW_CARDSIGHT_ADAPTER: "on", CARDSIGHT_API_KEY: "k" })?.name).toBe("cardsight");
    expect(resolveRecognitionSelection({ CARD_FLOW_CARDSIGHT_ADAPTER: "on", CARDSIGHT_API_KEY: "k" }).kind).not.toBe("cardsight");
  });
});

describe("CardSight adapter backend review", () => {
  const run = (body: string) =>
    createCardSightRecognitionProvider({
      apiKey: "k",
      fetch: (async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } })) as never,
      sleep: noSleep,
    }).identifyCard(req);

  it("success:false, a broken body, or non-array detections is an error", async () => {
    for (const body of ['{"success":false,"error":{"message":"bad"}}', "not json", "[]", "null", '{"detections":{}}']) {
      const result = await run(body);
      expect(result.ok, body).toBe(false);
      expect(result.error?.code).toBe("PROVIDER_UNAVAILABLE");
    }
  });

  it("falls back when CardSight answers success:false", async () => {
    const primary = createCardSightRecognitionProvider({ apiKey: "k", fetch: (async () => json(200, { success: false })) as never });
    const onFallback = vi.fn();
    await createRecognitionWithFallback(primary, createMockCardRecognitionProvider({ defaultScenario: "no-card" }), onFallback).identifyCard(req);
    expect(onFallback).toHaveBeenCalledWith("PROVIDER_UNAVAILABLE");
  });

  it("a missing matchLevel is null, not 'exact'", async () => {
    const result = await run(JSON.stringify({ detections: [{ confidence: "high", card: { name: "Pikachu" } }] }));
    expect(result.ok).toBe(true);
    expect(result.detections[0]!.matchLevel).toBeNull();
  });
});

describe("in-house confidence gate", () => {
  it("High and not ambiguous is confident; a name is an answer; an empty scan is neither", () => {
    expect(IN_HOUSE_SCAN_CONFIDENCE_GATE).toEqual({
      fusionAccept: 0.68,
      fusionMargin: 0.02,
      stillNameAccept: 0.74,
      stillMargin: 0.02,
      phashHighMaxDistance: 8,
    });
    expect(inHouseScanIsConfident(identifyCardMock("high-confidence"))).toBe(true);
    expect(inHouseScanIsConfident(identifyCardMock("ambiguous"))).toBe(false);
    expect(inHouseScanIsConfident(identifyCardMock("no-card"))).toBe(false);
    expect(inHouseScanHasAnswer(identifyCardMock("ambiguous"))).toBe(true);
    expect(inHouseScanHasAnswer(identifyCardMock("no-card"))).toBe(false);
  });

  it("a confident in-house result makes zero CardSight calls, and a throw still returns the in-house guess", async () => {
    const fetchMock = vi.fn();
    const primary = createCardSightRecognitionProvider({ apiKey: "k", fetch: fetchMock as never, sleep: noSleep });
    const confident = await createRecognitionWithFallback(
      primary,
      createMockCardRecognitionProvider({ defaultScenario: "high-confidence" }),
    ).identifyCard(req);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(confident.detections[0]?.name).toBe("Pikachu");

    const throwing = {
      name: "cardsight" as const,
      async identifyCard() {
        throw new Error("sk_live_SECRETKEY");
      },
    };
    const onFallback = vi.fn();
    const guessed = await createRecognitionWithFallback(
      throwing,
      createMockCardRecognitionProvider({ defaultScenario: "ambiguous" }),
      onFallback,
    ).identifyCard(req);
    expect(onFallback).toHaveBeenCalledWith("THROW");
    expect(guessed.detections[0]?.name).toBe("Charizard");
    expect(JSON.stringify(guessed)).not.toContain("sk_live_SECRETKEY");
  });
});

describe("CardSight confidence (backend review L4)", () => {
  it("a missing or unknown confidence is null, not Low", async () => {
    const provider = createCardSightRecognitionProvider({
      apiKey: "k",
      fetch: (async () => json(200, { detections: [{ card: { name: "A" } }, { confidence: "weird", card: { name: "B" } }, { confidence: "low", card: { name: "C" } }] })) as never,
    });
    const result = await provider.identifyCard(req);
    expect(result.detections.map((d) => d.confidence)).toEqual([null, null, "Low"]);
  });
});

describe("multi-card CardSight wire (Sean Oct 18)", () => {
  it("returns up to 9 detections, reads CARD_LANGUAGE, ignores slab grading", async () => {
    const provider = createCardSightRecognitionProvider({
      apiKey: "k",
      fetch: (async () => json(200, wire("cardsight-wire-multi.json"))) as never,
      sleep: noSleep,
    });
    const result = await provider.identifyCard(req);
    expect(result.ok).toBe(true);
    expect(result.detections).toHaveLength(3);
    expect(result.detections[0]?.language).toBe("en");
    expect(result.detections[2]?.language).toBe("ja");
    expect(result.detections[2]).not.toHaveProperty("grading");
    expect(result.detections[0]?.cropBox).toBeNull();
  });
});
