/**
 * P1-05: CardSight still-identify adapter (server only). OFF by default and not wired
 * into `createRecognitionFromEnv` until Sean picks a tier and supplies a staging key (D3).
 *
 * Scan a Card calls this only as a fallback, and at most once per scan for any request
 * CardSight could bill. A pre-send failure (connection refused, DNS, TLS handshake) may
 * be retried under the same reservation because that attempt never left this process.
 *
 * - 3 s timeout. A timeout, HTTP 408, or any 4xx/5xx keeps the reserved call: the request
 *   reached CardSight or was abandoned after it was sent, and the free plan may still bill it.
 *   Those outcomes are not retried (a retry would be a second billable call on one slot).
 * - The reservation is refunded only when every attempt clearly never sent the request.
 * - Monthly budget gate before the call (QUOTA_EXCEEDED → no HTTP, alert, refund the per-user slot).
 * - Wire mapping is tolerant and based on the integration doc; recorded responses in
 *   `fixtures/cardsight-wire-*.json` are synthetic until a staging key exists.
 */
import {
  MULTI_CARD_SCAN_MAX,
  type CardFlowNormalizedRecognitionResult,
  type CardRecognitionProvider,
  type IdentifyCardRequest,
  type RecognitionCandidate,
  type RecognitionConfidence,
  type RecognitionDetection,
  type RecognitionError,
  type RecognitionField,
} from "@cardflow/shared";

export const CARDSIGHT_BASE_URL = "https://api.cardsight.ai";
export const CARDSIGHT_TIMEOUT_MS = 3_000;
export const CARDSIGHT_MAX_RETRIES = 2;

export interface CardSightAdapterOptions {
  apiKey: string;
  fetch?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  /**
   * Peek: false when the monthly budget is used up (no call, no charge).
   * The real gate is consumeBudget (atomic). This is a fast path for tests.
   */
  budgetAvailable?: () => boolean;
  /**
   * Reserve one global monthly slot before the vendor HTTP call. False means the
   * cap is already used — no call. Pair with releaseBudget only when the request
   * clearly never reached CardSight (connection refused, DNS, TLS/connect).
   * Timeouts and HTTP responses keep the slot.
   */
  consumeBudget?: () => boolean;
  /** Give back a reserved slot when the request was never sent. */
  releaseBudget?: () => void;
  /** Ops alert hook (quota exhausted, auth failure). Never receives the key or image. */
  onAlert?: (event: { code: string; httpStatus?: number }) => void;
  sleep?: (ms: number) => Promise<void>;
}

const CODE_BY_STATUS: Record<number, RecognitionError["code"]> = {
  400: "BAD_REQUEST",
  401: "PROVIDER_AUTH",
  403: "PROVIDER_AUTH",
  404: "NOT_FOUND",
  408: "PROVIDER_TIMEOUT",
  429: "RATE_LIMITED",
};

export function cardSightErrorFor(status: number | null): RecognitionError {
  if (status === null) {
    return { code: "PROVIDER_TIMEOUT", message: "Card matching timed out.", retryable: true };
  }
  const code = CODE_BY_STATUS[status] ?? (status >= 500 ? "PROVIDER_UNAVAILABLE" : "UNKNOWN");
  return {
    code,
    httpStatus: status,
    message: "Card matching is unavailable right now. Search by name or number.",
    retryable: status === 408 || status === 429 || status >= 500,
  };
}

export function isRetryableStatus(status: number | null): boolean {
  return status === null || status === 408 || status >= 500;
}

/**
 * In-house Scan a Card accept gate. CardSight runs only when the matcher result
 * is below this bar. The numbers are the ones the matcher already uses; this
 * function does not score the photo again.
 *
 * - Fusion / trained DINOv2 (`fusion_score.accept_gate`): similarity >= 0.68
 *   and top-1 minus top-2 >= 0.02. The sidecar sets `accepted` only when both
 *   hold, and the still path stores that hit as confidence "High",
 *   matchLevel "openclip_name".
 * - Name-filtered capture stills (Scan a Card calls the sidecar only when OCR
 *   produced a name): NAME_ACCEPT 0.74 and LIVE_IDENTITY_MARGIN 0.02. Same
 *   `accepted` flag.
 * - A printed collector number that resolves to one catalog id is the same
 *   High result (an exact id, not a fuzzy score).
 * - pHash: one High, Hamming distance <= PHASH_HIGH_MAX_DISTANCE (8). Two or
 *   more High hashes are already rewritten to confidence "Medium" and
 *   matchLevel "ambiguous" — that is the hash margin failing.
 *
 * Confident means ok, at least one detection, every detection confidence
 * "High", and none matchLevel "ambiguous". No match, Medium/Low/null, or an
 * ambiguous margin is not confident. A multi-card still that resolved only
 * some detected boxes includes an unresolved detection, so this gate stays
 * closed and CardSight may run once. The runner-up margin is not on this
 * result; the sidecar already applied it before emitting High.
 */
export const IN_HOUSE_SCAN_CONFIDENCE_GATE = {
  fusionAccept: 0.68,
  fusionMargin: 0.02,
  stillNameAccept: 0.74,
  stillMargin: 0.02,
  phashHighMaxDistance: 8,
} as const;

export function inHouseScanIsConfident(result: CardFlowNormalizedRecognitionResult): boolean {
  if (!result.ok || result.error) return false;
  if (result.detections.length === 0) return false;
  return result.detections.every(
    (detection) => detection.confidence === "High" && detection.matchLevel !== "ambiguous",
  );
}

/**
 * Failures that happened before the HTTP request was written. CardSight cannot
 * have billed these. Anything else (abort/timeout, reset after send, an HTTP
 * status) may have reached them and keeps the reserved call.
 */
const CARDSIGHT_NEVER_SENT_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAI_NONAME",
  "ENODATA",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EADDRNOTAVAIL",
  "UND_ERR_CONNECT_TIMEOUT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "ERR_SSL_WRONG_VERSION_NUMBER",
  "EPROTO",
]);

/**
 * Whole tokens only. A bare `CERT_` prefix used to match vendor text that
 * arrived after the request was sent. Handshake failures stay in the list;
 * reset, pipe, and read timeouts do not.
 */
const CARDSIGHT_NEVER_SENT_MESSAGE =
  /\b(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EAI_NONAME|ENODATA|ENETUNREACH|EHOSTUNREACH|EADDRNOTAVAIL|getaddrinfo|UND_ERR_CONNECT_TIMEOUT|ERR_TLS_CERT_ALTNAME_INVALID|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT(?:_LOCALLY)?|CERT_HAS_EXPIRED|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|ERR_SSL_WRONG_VERSION_NUMBER|self-signed certificate|self signed certificate|unable to verify the first certificate|unable to get local issuer certificate|ERR_TLS|SSL routines|EPROTO)\b/i;

/** A response-path failure. Refunding these would under-count the 750 cap. */
const CARDSIGHT_POST_SEND_CODES = new Set([
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ECONNABORTED",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_ABORTED",
  "UND_ERR_REQ_TIMEOUT",
  "ERR_STREAM_PREMATURE_CLOSE",
]);

const CARDSIGHT_POST_SEND_MESSAGE =
  /\b(?:ECONNRESET|EPIPE|ETIMEDOUT|ECONNABORTED|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_SOCKET|socket hang up)\b/i;

function walkErrorObjects(error: unknown, visit: (value: object) => void, seen = new Set<unknown>()): void {
  if (!error || typeof error !== "object" || seen.has(error)) return;
  seen.add(error);
  visit(error);
  const record = error as { cause?: unknown; errors?: unknown };
  walkErrorObjects(record.cause, visit, seen);
  if (Array.isArray(record.errors)) {
    for (const item of record.errors) walkErrorObjects(item, visit, seen);
  }
}

function errorLooksPostSend(value: object): boolean {
  const record = value as { code?: unknown; message?: unknown; name?: unknown };
  if (record.name === "AbortError" || record.name === "TimeoutError") return true;
  if (typeof record.code === "string" && CARDSIGHT_POST_SEND_CODES.has(record.code)) return true;
  return typeof record.message === "string" && CARDSIGHT_POST_SEND_MESSAGE.test(record.message);
}

function errorLooksNeverSent(value: object): boolean {
  const record = value as { code?: unknown; message?: unknown };
  if (typeof record.code === "string" && CARDSIGHT_NEVER_SENT_CODES.has(record.code)) return true;
  return typeof record.message === "string" && CARDSIGHT_NEVER_SENT_MESSAGE.test(record.message);
}

/**
 * True only when this failure clearly happened before the request was sent.
 * A post-send signal anywhere in the chain wins, so a reset whose message
 * also mentions DNS or a certificate is still counted against the cap.
 */
export function cardSightRequestNeverSent(error: unknown): boolean {
  let neverSent = false;
  let postSend = false;
  walkErrorObjects(error, (value) => {
    if (errorLooksPostSend(value)) postSend = true;
    if (errorLooksNeverSent(value)) neverSent = true;
  });
  if (postSend) return false;
  if (neverSent) return true;
  if (typeof error !== "string") return false;
  if (CARDSIGHT_POST_SEND_MESSAGE.test(error)) return false;
  return CARDSIGHT_NEVER_SENT_MESSAGE.test(error);
}

/** Per-user slot is refunded only when CardSight was never contacted. */
const CARDSIGHT_REFUND_CODES = new Set(["PROVIDER_UNREACHABLE", "QUOTA_EXCEEDED"]);

export function cardSightReservationRefunds(result: CardFlowNormalizedRecognitionResult): boolean {
  const code = result.error?.code;
  return !result.ok && typeof code === "string" && CARDSIGHT_REFUND_CODES.has(code);
}

/** A showable in-house guess: a name, print id, set, number, or catalog id. */
export function inHouseScanHasAnswer(result: CardFlowNormalizedRecognitionResult): boolean {
  if (!result.ok || result.error) return false;
  return result.detections.some((detection) => {
    if (detection.name?.trim() || detection.vendorCardId?.trim() || detection.setName?.trim() || detection.number?.trim()) {
      return true;
    }
    return detection.fields.some((field) => field.key === "tcgdex_id" && field.value.trim().length > 0);
  });
}

/**
 * Clean "not sure" when CardSight was attempted and both sides came up empty.
 * ok, no error, one Low detection. The mapper turns that into no_match and the
 * confirm copy that asks the user to search by set and number. Not a 5xx, and
 * not a recognition error (that would show the timeout frame).
 */
export function notSureScanResult(
  provider: CardFlowNormalizedRecognitionResult["provider"],
): CardFlowNormalizedRecognitionResult {
  return {
    provider: provider === "cardsight" ? "obb_phash" : provider,
    ok: true,
    vendorRequestId: null,
    processingTimeMs: null,
    error: null,
    detections: [
      {
        confidence: "Low",
        matchLevel: "none",
        vendorCardId: null,
        name: null,
        setName: null,
        number: null,
        language: null,
        fields: [],
        candidates: [],
        cropBox: null,
      },
    ],
  };
}

/** In-house answer when there is one; otherwise the low-confidence not-sure scan. */
export function recognitionAfterCardSightMiss(
  local: CardFlowNormalizedRecognitionResult,
): CardFlowNormalizedRecognitionResult {
  if (inHouseScanHasAnswer(local)) return local;
  return notSureScanResult(local.provider);
}

/** Stable log code. Never the error message (it can carry a URL or a key). */
export function cardSightFailureCode(error: unknown): string {
  if (cardSightRequestNeverSent(error)) return "PROVIDER_UNREACHABLE";
  const name = error instanceof Error ? error.name : "";
  if (name === "AbortError" || name === "TimeoutError") return "PROVIDER_TIMEOUT";
  if (error instanceof Error && /timeout|aborted/i.test(error.message)) return "PROVIDER_TIMEOUT";
  if (name && name !== "Error") return name.replace(/[^\w.-]/g, "").slice(0, 64) || "THROW";
  return "THROW";
}

/** Server log for a CardSight miss. Code and refund flag only. */
export function logCardSightScanFallback(event: { code: string; refunded: boolean }): void {
  const code = event.code.replace(/[^\w.-]/g, "").slice(0, 64) || "THROW";
  console.info(JSON.stringify({ event: "cardsight_scan_fallback", code, refunded: event.refunded }));
}

const CARDSIGHT_UNREACHABLE: RecognitionError = {
  code: "PROVIDER_UNREACHABLE",
  message: "Card matching is unavailable right now. Search by name or number.",
  retryable: true,
};

/** Backend review L4: a missing or unknown confidence is null, not "Low". */
function confidence(value: unknown): RecognitionConfidence | null {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (text === "high") return "High";
  if (text === "medium") return "Medium";
  if (text === "low") return "Low";
  return null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : typeof value === "number" ? String(value) : null;
}

type Wire = Record<string, unknown>;

function wireFields(card: Wire): RecognitionField[] {
  const raw = Array.isArray(card.fields) ? (card.fields as Wire[]) : [];
  const out: RecognitionField[] = [];
  for (const entry of raw) {
    const key = str(entry.key) ?? str(entry.name);
    const value = str(entry.value);
    if (key && value) out.push({ key, value });
  }
  return out;
}

function languageFromCard(card: Wire, fields: RecognitionField[]): string | null {
  const fromField = fields.find((f) => f.key.toUpperCase() === "CARD_LANGUAGE")?.value ?? null;
  return fromField ?? str(card.language);
}

function cardFields(card: Wire) {
  const set = (card.set ?? {}) as Wire;
  const fields = wireFields(card);
  return {
    vendorCardId: str(card.id) ?? str(card.cardId),
    name: str(card.name),
    setName: str(card.setName) ?? str(set.name),
    number: str(card.number) ?? str(card.cardNumber),
    language: languageFromCard(card, fields),
    fields,
  };
}

export const CARDSIGHT_BAD_RESPONSE: RecognitionError = {
  code: "PROVIDER_UNAVAILABLE",
  message: "Card matching is unavailable right now. Search by name or number.",
  retryable: true,
};

/**
 * Wire → normalized mapping. Backend review: a body that is not a JSON object, that says
 * `success: false`, or whose `detections` is present but not an array is an error (so the
 * fallback matcher runs), not an empty ok result.
 */
export function mapCardSightWire(body: unknown, elapsedMs: number | null): CardFlowNormalizedRecognitionResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) return failure(CARDSIGHT_BAD_RESPONSE);
  const root = body as Wire;
  if (root.success === false || (root.detections !== undefined && !Array.isArray(root.detections))) {
    return failure(CARDSIGHT_BAD_RESPONSE);
  }
  // Sean: ignore slab/grading payloads (raw cards only). CardSight may still send them.
  const rawDetections = Array.isArray(root.detections) ? (root.detections as Wire[]) : [];
  const detections: RecognitionDetection[] = rawDetections.slice(0, MULTI_CARD_SCAN_MAX).map((det) => {
    const card = ((det.card ?? det) as Wire) ?? {};
    // Prefer suggestions on the detection; fall back to card.suggestions (OpenAPI shape).
    const suggestionSource =
      Array.isArray(det.suggestions)
        ? (det.suggestions as Wire[])
        : Array.isArray(card.suggestions)
          ? (card.suggestions as Wire[])
          : [];
    const base = cardFields(card);
    const candidates: RecognitionCandidate[] = suggestionSource.map((s, rank) => {
      const sug = cardFields((s.card ?? s) as Wire);
      return { ...sug, rank };
    });
    // cropBox: CardSight identify OpenAPI has no bounding box fields today.
    return {
      confidence: confidence(det.confidence),
      // Backend review: a missing matchLevel is unknown (null), never "exact".
      matchLevel: str(det.matchLevel),
      ...base,
      candidates,
      cropBox: null,
    };
  });
  return {
    provider: "cardsight",
    ok: true,
    vendorRequestId: str(root.requestId) ?? str(root.id),
    processingTimeMs: typeof root.processingTime === "number" ? root.processingTime : elapsedMs,
    detections,
    error: null,
  };
}

function failure(error: RecognitionError): CardFlowNormalizedRecognitionResult {
  return { provider: "cardsight", ok: false, vendorRequestId: null, processingTimeMs: null, detections: [], error };
}

export function createCardSightRecognitionProvider(options: CardSightAdapterOptions): CardRecognitionProvider {
  const doFetch = options.fetch ?? fetch;
  const baseUrl = (options.baseUrl ?? CARDSIGHT_BASE_URL).replace(/\/$/, "");
  const timeoutMs = options.timeoutMs ?? CARDSIGHT_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? CARDSIGHT_MAX_RETRIES;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return {
    name: "cardsight",
    async identifyCard(req: IdentifyCardRequest) {
      // Atomic reserve before HTTP so concurrent requests cannot overshoot the cap.
      // One reservation covers this identify. It stays unless every attempt
      // clearly never sent a request.
      let reserved = false;
      if (options.consumeBudget) {
        if (!options.consumeBudget()) {
          options.onAlert?.({ code: "QUOTA_EXCEEDED" });
          return failure({ code: "QUOTA_EXCEEDED", message: "Card matching is unavailable right now. Search by name or number.", retryable: false });
        }
        reserved = true;
      } else if (options.budgetAvailable && !options.budgetAvailable()) {
        options.onAlert?.({ code: "QUOTA_EXCEEDED" });
        return failure({ code: "QUOTA_EXCEEDED", message: "Card matching is unavailable right now. Search by name or number.", retryable: false });
      }
      const release = () => {
        if (!reserved) return;
        reserved = false;
        options.releaseBudget?.();
      };
      const path = req.segment ? `/v1/identify/card/${encodeURIComponent(req.segment)}` : "/v1/identify/card";
      let lastStatus: number | null = null;
      let neverSent = false;
      try {
        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
          if (attempt > 0) await sleep(250 * 2 ** (attempt - 1));
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          const started = Date.now();
          try {
            const form = new FormData();
            form.append("image", new Blob([req.image], { type: req.mimeType }), "card");
            const res = await doFetch(`${baseUrl}${path}`, {
              method: "POST",
              headers: { "X-API-Key": options.apiKey },
              body: form,
              signal: controller.signal,
            });
            // Any HTTP response means the request reached CardSight. 4xx and 5xx
            // both count: a 4xx is their API answering, a 5xx is their server
            // failing after it accepted the request. Neither is "never sent",
            // and a retry would be a second call the free plan may bill.
            neverSent = false;
            if (res.ok) {
              return mapCardSightWire(await res.json().catch(() => null), Date.now() - started);
            }
            lastStatus = res.status;
            if (res.status === 401 || res.status === 403) options.onAlert?.({ code: "PROVIDER_AUTH", httpStatus: res.status });
            break;
          } catch (error) {
            if (cardSightRequestNeverSent(error)) {
              neverSent = true;
              lastStatus = null;
              continue;
            }
            // Abort, reset-after-send, or an unknown failure. CardSight may
            // already be working on the upload. Count it and do not retry.
            neverSent = false;
            lastStatus = null;
            break;
          } finally {
            clearTimeout(timer);
          }
        }
        if (neverSent && lastStatus === null) {
          release();
          return failure(CARDSIGHT_UNREACHABLE);
        }
        return failure(cardSightErrorFor(lastStatus));
      } catch (error) {
        if (cardSightRequestNeverSent(error)) release();
        throw error;
      }
    },
  };
}

/**
 * In-house matcher first. CardSight (`primary`) runs only when that result is
 * not confident, and only that one call. A throw or a miss never fails the
 * identify: the in-house result is returned when it has an answer, otherwise
 * a low-confidence not-sure result. The per-user cap lives in the scan route.
 */
export function createRecognitionWithFallback(
  primary: CardRecognitionProvider,
  fallback: CardRecognitionProvider,
  onFallback?: (reason: string) => void,
): CardRecognitionProvider {
  return {
    name: fallback.name,
    async identifyCard(req) {
      const local = await fallback.identifyCard(req);
      if (inHouseScanIsConfident(local)) return local;
      try {
        const vendor = await primary.identifyCard(req);
        if (vendor.ok && vendor.detections.length > 0) return vendor;
        onFallback?.(vendor.error?.code ?? "NO_MATCH");
        return recognitionAfterCardSightMiss(local);
      } catch (error) {
        onFallback?.(cardSightFailureCode(error));
        return recognitionAfterCardSightMiss(local);
      }
    },
  };
}

/** Adapter only when explicitly enabled AND a key is present. Called only with user consent (app.ts). */
export function cardSightAdapterFromEnv(
  env: NodeJS.Dict<string | undefined>,
  extra: Omit<CardSightAdapterOptions, "apiKey"> = {},
): CardRecognitionProvider | null {
  if (env.CARD_FLOW_CARDSIGHT_ADAPTER?.trim().toLowerCase() !== "on") return null;
  const apiKey = env.CARDSIGHT_API_KEY?.trim();
  if (!apiKey) return null;
  return createCardSightRecognitionProvider({ apiKey, ...extra });
}
