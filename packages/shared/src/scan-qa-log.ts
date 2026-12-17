/**
 * Dev/QA scan session log. Pure helpers: persist, share, and device I/O live
 * in the Expo app. Production (`!__DEV__`) never shows this surface.
 *
 * Records predicted identity, confidence, OCR/predicted collector number, QA
 * verdicts, and enough device/app context to paste into the Android card
 * accuracy template after a 100–150 card physical test.
 *
 * `cardNumberReadable` means the OCR/predicted collector number is non-empty
 * (`ocr_number_from_logs`). It is not visual `number_in_frame` or
 * `number_legible_in_photo` — those stay blank for the tester.
 */

export const SCAN_QA_LOG_SCHEMA_VERSION = 1;
export const SCAN_QA_LOG_MAX_ENTRIES = 400;
export const SCAN_QA_LOG_FILE_NAME = "scan-qa-log-v1.json";

export const CARD_NUMBER_READABLE_MEANING =
  "OCR/predicted collector number present (maps to ocr_number_from_logs). Not number_in_frame or number_legible_in_photo. top1_number_matches compares top-1 number to the tester's truth_number, not OCR vs prediction.";

export const SCAN_QA_TEMPLATE_SEGMENTS = ["physical", "livestream_screen"] as const;
export type ScanQaTemplateSegment = (typeof SCAN_QA_TEMPLATE_SEGMENTS)[number];
export const SCAN_QA_DEFAULT_SEGMENT: ScanQaTemplateSegment = "physical";

export const SCAN_QA_TEMPLATE_PLATFORMS = ["physical", "whatnot", "ebay_live"] as const;
export type ScanQaTemplatePlatform = (typeof SCAN_QA_TEMPLATE_PLATFORMS)[number];
export const SCAN_QA_DEFAULT_PLATFORM: ScanQaTemplatePlatform = "physical";

export const SCAN_QA_TEMPLATE_CAPTURE_PATHS = ["camera", "library"] as const;
export type ScanQaTemplateCapturePath = (typeof SCAN_QA_TEMPLATE_CAPTURE_PATHS)[number];

export const SCAN_QA_TEMPLATE_OUTCOMES = [
  "correct",
  "wrong_printing",
  "incorrect",
  "no_match",
  "error",
  "excluded",
] as const;
export type ScanQaTemplateOutcome = (typeof SCAN_QA_TEMPLATE_OUTCOMES)[number];

export const SCAN_QA_OUTCOMES = [
  "identified",
  "no_match",
  "error",
  "offline_queued",
] as const;
export type ScanQaOutcome = (typeof SCAN_QA_OUTCOMES)[number];

export const SCAN_QA_VERDICTS = ["unscored", "correct", "wrong"] as const;
export type ScanQaVerdict = (typeof SCAN_QA_VERDICTS)[number];

export const SCAN_QA_CONSENT_STATES = ["on", "off", "unknown"] as const;
export type ScanQaConsentState = (typeof SCAN_QA_CONSENT_STATES)[number];

export const SCAN_QA_ANSWER_SOURCES = ["in-house", "CardSight", "unknown"] as const;
export type ScanQaAnswerSource = (typeof SCAN_QA_ANSWER_SOURCES)[number];

export interface ScanQaPredictedCard {
  id: string | null;
  name: string | null;
  set: string | null;
  cardNumber: string | null;
}

export interface ScanQaCandidate {
  id: string | null;
  name: string | null;
  set: string | null;
  cardNumber: string | null;
  rank: number;
}

export interface ScanQaLogEntry {
  schemaVersion: 1;
  id: string;
  timestamp: string;
  scanId: string | null;
  /** Offline queue item id. Flush upserts this row instead of inserting a second one. */
  queueId: string | null;
  runId: string;
  scanNo: number;
  segment: string;
  consentState: ScanQaConsentState;
  answerSource: ScanQaAnswerSource;
  apiBaseUrl: string | null;
  outcome: ScanQaOutcome;
  predicted: ScanQaPredictedCard;
  /** Tester's physical-card id (C001…). CSV `card_id` stays blank for the tester. */
  cardId: string | null;
  confidence: string | null;
  /**
   * True when OCR/predicted collector number is non-empty.
   * Maps to `ocr_number_from_logs` / `top1_number_matches`, not visual legibility.
   */
  cardNumberReadable: boolean;
  ocrNumber: string | null;
  candidates: ScanQaCandidate[];
  latencyMs: number | null;
  captureMethod: string | null;
  mappingStatus: string | null;
  recognitionOk: boolean | null;
  recognitionCode: string | null;
  errorMessage: string | null;
  detectionCount: number;
  platform: string;
  deviceModel: string | null;
  osVersion: string | null;
  appVersion: string | null;
  gitSha: string | null;
  expoGo: boolean;
  verdict: ScanQaVerdict;
  trueCard: ScanQaPredictedCard | null;
  trueCardNote: string | null;
}

export interface ScanQaLogFile {
  version: 1;
  runId: string;
  segment: string;
  entries: ScanQaLogEntry[];
}

export interface ScanQaDeviceContext {
  platform: string;
  deviceModel: string | null;
  osVersion: string | null;
  appVersion: string | null;
  gitSha: string | null;
  expoGo: boolean;
  apiBaseUrl?: string | null;
  consentState?: ScanQaConsentState;
  answerSource?: ScanQaAnswerSource;
  runId?: string | null;
  segment?: string | null;
}

export interface ScanQaScanSnapshot {
  scanId?: string | null;
  captureMethod?: string | null;
  recognition?: {
    ok?: boolean;
    detections?: Array<{
      name?: string | null;
      setName?: string | null;
      number?: string | null;
      confidence?: string | null;
      candidates?: Array<{
        name?: string | null;
        setName?: string | null;
        number?: string | null;
        vendorCardId?: string | null;
      }>;
    }>;
    error?: { code?: string | null; message?: string | null } | null;
  } | null;
  mapping?: {
    ok?: boolean;
    confidence?: string | null;
    status?: string | null;
    tcgdexId?: string | null;
    canonicalCard?: {
      tcgdexId?: string | null;
      name?: string | null;
      setName?: string | null;
      localId?: string | null;
    } | null;
    candidates?: Array<{
      tcgdexId?: string | null;
      name?: string | null;
      setName?: string | null;
      localId?: string | null;
    }>;
  } | null;
}

export interface ScanQaAccuracy {
  total: number;
  scored: number;
  correct: number;
  wrong: number;
  unscored: number;
  identified: number;
  noMatch: number;
  error: number;
  offlineQueued: number;
  /** null when nothing has been scored yet. */
  accuracyPct: number | null;
}

/** First 45 template columns. paste_pad_1–4 are empty so api_base_url is AS. */
export const SCAN_QA_TEMPLATE_CSV_COLUMNS = [
  "run_id",
  "scan_no",
  "card_id",
  "segment",
  "consent_state",
  "answer_source",
  "scan_time_pt",
  "repeat",
  "platform",
  "truth_name",
  "truth_set",
  "truth_number",
  "truth_printing",
  "era",
  "finish",
  "condition",
  "holder",
  "similar_group",
  "printed_number_legibility",
  "lighting",
  "capture_path",
  "screen_moire",
  "screen_state",
  "confidence_word",
  "top1_name",
  "top1_set",
  "top1_number",
  "top1_variant_shown",
  "top1_tcgdex_id",
  "truth_in_candidates",
  "printing_scored",
  "outcome",
  "number_in_frame",
  "number_legible_in_photo",
  "top1_number_matches",
  "ocr_number_from_logs",
  "latency_s",
  "screenshot_file",
  "bug_id",
  "notes",
  "paste_pad_1",
  "paste_pad_2",
  "paste_pad_3",
  "paste_pad_4",
  "api_base_url",
] as const;

/** Empty export placeholders (AO–AR). */
export const SCAN_QA_CSV_PASTE_PAD_COLUMNS = [
  "paste_pad_1",
  "paste_pad_2",
  "paste_pad_3",
  "paste_pad_4",
] as const;

/** Spreadsheet formula columns. Template-only (AT–AW); not in the 45-column export. */
export const SCAN_QA_CSV_FORMULA_COLUMNS = [
  "counted",
  "is_correct",
  "is_correct_lenient",
  "confident_wrong",
] as const;

export const SCAN_QA_CSV_HEADER = SCAN_QA_TEMPLATE_CSV_COLUMNS.join(",");

const EMPTY_CARD: ScanQaPredictedCard = {
  id: null,
  name: null,
  set: null,
  cardNumber: null,
};

/** Dev/QA only. Expo Go `expo start` sets `__DEV__`; production store builds do not. */
export function isScanQaModeEnabled(isDev: boolean): boolean {
  return isDev;
}

export function isCardNumberReadable(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function emptyScanQaPredictedCard(): ScanQaPredictedCard {
  return { ...EMPTY_CARD };
}

export function newScanQaRunId(now = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  return `run_${day}_${Math.random().toString(36).slice(2, 8)}`;
}

export function emptyScanQaLog(now = new Date()): ScanQaLogFile {
  return {
    version: SCAN_QA_LOG_SCHEMA_VERSION,
    runId: newScanQaRunId(now),
    segment: SCAN_QA_DEFAULT_SEGMENT,
    entries: [],
  };
}

export function newScanQaLogId(now = Date.now()): string {
  return `scanqa_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function asTrimmed(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asOutcome(value: unknown): ScanQaOutcome | null {
  return typeof value === "string" && (SCAN_QA_OUTCOMES as readonly string[]).includes(value)
    ? (value as ScanQaOutcome)
    : null;
}

function asVerdict(value: unknown): ScanQaVerdict | null {
  return typeof value === "string" && (SCAN_QA_VERDICTS as readonly string[]).includes(value)
    ? (value as ScanQaVerdict)
    : null;
}

function asConsentState(value: unknown): ScanQaConsentState {
  return typeof value === "string" && (SCAN_QA_CONSENT_STATES as readonly string[]).includes(value)
    ? (value as ScanQaConsentState)
    : "unknown";
}

function asAnswerSource(value: unknown): ScanQaAnswerSource {
  return typeof value === "string" && (SCAN_QA_ANSWER_SOURCES as readonly string[]).includes(value)
    ? (value as ScanQaAnswerSource)
    : "unknown";
}

export function asTemplateSegment(value: unknown): ScanQaTemplateSegment {
  return typeof value === "string" && (SCAN_QA_TEMPLATE_SEGMENTS as readonly string[]).includes(value)
    ? (value as ScanQaTemplateSegment)
    : SCAN_QA_DEFAULT_SEGMENT;
}

export function asTemplatePlatform(value: unknown): ScanQaTemplatePlatform {
  return typeof value === "string" && (SCAN_QA_TEMPLATE_PLATFORMS as readonly string[]).includes(value)
    ? (value as ScanQaTemplatePlatform)
    : SCAN_QA_DEFAULT_PLATFORM;
}

/** Venue for CSV `platform`. whatnot / ebay_live never go in `segment`. */
export function csvPlatform(entry: ScanQaLogEntry): ScanQaTemplatePlatform {
  return asTemplatePlatform(
    (SCAN_QA_TEMPLATE_PLATFORMS as readonly string[]).includes(entry.segment)
      ? entry.segment
      : SCAN_QA_DEFAULT_PLATFORM,
  );
}

function asCard(raw: unknown): ScanQaPredictedCard | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  return {
    id: asTrimmed(row.id),
    name: asTrimmed(row.name),
    set: asTrimmed(row.set),
    cardNumber: asTrimmed(row.cardNumber),
  };
}

function asCandidates(raw: unknown): ScanQaCandidate[] {
  if (!Array.isArray(raw)) return [];
  const out: ScanQaCandidate[] = [];
  for (const [index, item] of raw.entries()) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const rank = typeof row.rank === "number" && Number.isFinite(row.rank) ? row.rank : index + 1;
    out.push({
      id: asTrimmed(row.id),
      name: asTrimmed(row.name),
      set: asTrimmed(row.set),
      cardNumber: asTrimmed(row.cardNumber),
      rank,
    });
  }
  return out.slice(0, 8);
}

function asEntry(raw: unknown): ScanQaLogEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = asTrimmed(row.id);
  const timestamp = asTrimmed(row.timestamp);
  const outcome = asOutcome(row.outcome);
  if (!id || !timestamp || !outcome) return null;
  const predicted = asCard(row.predicted) ?? emptyScanQaPredictedCard();
  const trueCard = row.trueCard == null ? null : asCard(row.trueCard);
  const scanNo = typeof row.scanNo === "number" && Number.isFinite(row.scanNo) ? Math.max(0, Math.round(row.scanNo)) : 0;
  return {
    schemaVersion: SCAN_QA_LOG_SCHEMA_VERSION,
    id,
    timestamp,
    scanId: asTrimmed(row.scanId),
    queueId: asTrimmed(row.queueId),
    runId: asTrimmed(row.runId) ?? "",
    scanNo,
    segment: asTemplateSegment(row.segment),
    consentState: asConsentState(row.consentState),
    answerSource: asAnswerSource(row.answerSource),
    apiBaseUrl: asTrimmed(row.apiBaseUrl),
    outcome,
    predicted,
    cardId: asTrimmed(row.cardId),
    confidence: asTrimmed(row.confidence),
    cardNumberReadable: row.cardNumberReadable === true,
    ocrNumber: asTrimmed(row.ocrNumber),
    candidates: asCandidates(row.candidates),
    latencyMs: typeof row.latencyMs === "number" && Number.isFinite(row.latencyMs) ? Math.round(row.latencyMs) : null,
    captureMethod: asTrimmed(row.captureMethod),
    mappingStatus: asTrimmed(row.mappingStatus),
    recognitionOk: typeof row.recognitionOk === "boolean" ? row.recognitionOk : null,
    recognitionCode: asTrimmed(row.recognitionCode),
    errorMessage: asTrimmed(row.errorMessage),
    detectionCount: typeof row.detectionCount === "number" && Number.isFinite(row.detectionCount)
      ? Math.max(0, Math.round(row.detectionCount))
      : 0,
    platform: asTrimmed(row.platform) ?? "unknown",
    deviceModel: asTrimmed(row.deviceModel),
    osVersion: asTrimmed(row.osVersion),
    appVersion: asTrimmed(row.appVersion),
    gitSha: asTrimmed(row.gitSha),
    expoGo: row.expoGo === true,
    verdict: asVerdict(row.verdict) ?? "unscored",
    trueCard,
    trueCardNote: asTrimmed(row.trueCardNote),
  };
}

export function parseScanQaLog(raw: string | null | undefined): ScanQaLogFile {
  try {
    const parsed = JSON.parse(raw ?? "") as Partial<ScanQaLogFile>;
    if (parsed?.version !== SCAN_QA_LOG_SCHEMA_VERSION || !Array.isArray(parsed.entries)) {
      return emptyScanQaLog();
    }
    const entries = parsed.entries.map(asEntry).filter((row): row is ScanQaLogEntry => row != null);
    const runId = asTrimmed(parsed.runId) ?? entries[0]?.runId ?? newScanQaRunId();
    const segment = asTemplateSegment(parsed.segment ?? entries[0]?.segment);
    return {
      version: SCAN_QA_LOG_SCHEMA_VERSION,
      runId,
      segment,
      entries: entries.map((row) => ({
        ...row,
        runId: row.runId || runId,
        segment: asTemplateSegment(row.segment || segment),
      })),
    };
  } catch {
    return emptyScanQaLog();
  }
}

export function serializeScanQaLog(file: ScanQaLogFile): string {
  return JSON.stringify({
    version: SCAN_QA_LOG_SCHEMA_VERSION,
    runId: file.runId,
    segment: file.segment,
    entries: file.entries.slice(0, SCAN_QA_LOG_MAX_ENTRIES),
  });
}

/** A manual Correct/Wrong verdict is never replaced by Confirm identity. */
export function nextScanQaVerdict(existing: ScanQaVerdict, incoming?: ScanQaVerdict | null): ScanQaVerdict {
  if (existing === "correct" || existing === "wrong") return existing;
  if (incoming && incoming !== "unscored") return incoming;
  return existing;
}

export function mergeScanQaLogEntry(
  existing: ScanQaLogEntry,
  incoming: Partial<ScanQaLogEntry>,
): ScanQaLogEntry {
  return {
    ...existing,
    ...incoming,
    id: existing.id,
    timestamp: existing.timestamp,
    schemaVersion: SCAN_QA_LOG_SCHEMA_VERSION,
    runId: existing.runId,
    scanNo: existing.scanNo,
    queueId: incoming.queueId ?? existing.queueId,
    predicted: incoming.predicted ?? existing.predicted,
    cardId: incoming.cardId ?? existing.cardId,
    candidates: incoming.candidates ?? existing.candidates,
    latencyMs: existing.latencyMs ?? incoming.latencyMs ?? null,
    verdict: nextScanQaVerdict(existing.verdict, incoming.verdict),
    trueCard: incoming.trueCard !== undefined ? incoming.trueCard : existing.trueCard,
    trueCardNote: incoming.trueCardNote !== undefined ? incoming.trueCardNote : existing.trueCardNote,
  };
}

function matchingQaLogIndex(file: ScanQaLogFile, entry: ScanQaLogEntry): number {
  return file.entries.findIndex(
    (row) =>
      row.id === entry.id ||
      (entry.scanId != null && row.scanId === entry.scanId) ||
      (entry.queueId != null && row.queueId === entry.queueId),
  );
}

export function nextScanQaScanNo(file: ScanQaLogFile): number {
  let max = 0;
  for (const row of file.entries) {
    if (row.scanNo > max) max = row.scanNo;
  }
  return max + 1;
}

export function upsertScanQaLogEntry(
  file: ScanQaLogFile,
  entry: ScanQaLogEntry,
): ScanQaLogFile {
  const index = matchingQaLogIndex(file, entry);
  if (index >= 0) {
    const entries = [...file.entries];
    entries[index] = mergeScanQaLogEntry(entries[index]!, entry);
    return { version: SCAN_QA_LOG_SCHEMA_VERSION, runId: file.runId, segment: file.segment, entries };
  }
  const scanNo = entry.scanNo > 0 ? entry.scanNo : nextScanQaScanNo(file);
  const inserted: ScanQaLogEntry = {
    ...entry,
    runId: file.runId,
    segment: entry.segment || file.segment,
    scanNo,
  };
  return {
    version: SCAN_QA_LOG_SCHEMA_VERSION,
    runId: file.runId,
    segment: file.segment,
    entries: [inserted, ...file.entries].slice(0, SCAN_QA_LOG_MAX_ENTRIES),
  };
}

export function applyScanQaVerdict(
  file: ScanQaLogFile,
  id: string,
  input: {
    verdict: ScanQaVerdict;
    trueCard?: ScanQaPredictedCard | null;
    trueCardNote?: string | null;
  },
): ScanQaLogFile {
  return {
    version: SCAN_QA_LOG_SCHEMA_VERSION,
    runId: file.runId,
    segment: file.segment,
    entries: file.entries.map((row) =>
      row.id === id
        ? {
            ...row,
            verdict: input.verdict,
            trueCard: input.trueCard !== undefined ? input.trueCard : row.trueCard,
            trueCardNote: input.trueCardNote !== undefined ? asTrimmed(input.trueCardNote) : row.trueCardNote,
          }
        : row,
    ),
  };
}

export function scanQaAccuracy(entries: readonly ScanQaLogEntry[]): ScanQaAccuracy {
  let correct = 0;
  let wrong = 0;
  let unscored = 0;
  let identified = 0;
  let noMatch = 0;
  let error = 0;
  let offlineQueued = 0;
  for (const row of entries) {
    if (row.verdict === "correct") correct += 1;
    else if (row.verdict === "wrong") wrong += 1;
    else unscored += 1;
    if (row.outcome === "identified") identified += 1;
    else if (row.outcome === "no_match") noMatch += 1;
    else if (row.outcome === "error") error += 1;
    else offlineQueued += 1;
  }
  const scored = correct + wrong;
  return {
    total: entries.length,
    scored,
    correct,
    wrong,
    unscored,
    identified,
    noMatch,
    error,
    offlineQueued,
    accuracyPct: scored === 0 ? null : Math.round((correct / scored) * 1000) / 10,
  };
}

function csvCell(value: string): string {
  const text = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function csvLine(cells: Array<string | number | boolean | null>): string {
  return cells
    .map((cell) => {
      if (cell == null) return "";
      if (typeof cell === "boolean") return cell ? "true" : "false";
      return csvCell(String(cell));
    })
    .join(",");
}

export function normalizeCollectorNumber(value: string | null | undefined): string | null {
  const trimmed = asTrimmed(value);
  if (!trimmed) return null;
  const withoutSet = trimmed.split("/")[0]?.trim() ?? trimmed;
  const stripped = withoutSet.replace(/^0+(?=\d)/, "");
  return stripped.length > 0 ? stripped.toLowerCase() : null;
}

export function top1NumberMatches(entry: ScanQaLogEntry): "Y" | "N" | "n-a" {
  const top1 = normalizeCollectorNumber(entry.predicted.cardNumber);
  const truth = normalizeCollectorNumber(entry.trueCard?.cardNumber);
  if (!top1 || !truth) return "n-a";
  return truth === top1 ? "Y" : "N";
}

export function scanTimePt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")} PT`;
}

export function capturePathLabel(method: string | null | undefined): ScanQaTemplateCapturePath | "" {
  if (method === "camera_photo") return "camera";
  if (method === "manual_scan") return "library";
  return "";
}

export function screenStateFromEntry(entry: ScanQaLogEntry): string {
  const code = `${entry.recognitionCode ?? ""} ${entry.errorMessage ?? ""} ${entry.mappingStatus ?? ""}`;
  if (entry.outcome === "error") {
    if (/timeout/i.test(code)) return "timeout";
    if (/rate.?limit|too many scans|429/i.test(code)) return "rate_limit";
    return "error";
  }
  if (entry.outcome === "no_match") {
    if (/unresolved_language|non.?english/i.test(code)) return "non_english";
    if (/no_card/i.test(code)) return "no_card";
    return "no_match";
  }
  if (entry.outcome === "offline_queued") return "";
  if (entry.mappingStatus === "ambiguous") return "ambiguous";
  if (entry.confidence === "High") return "high";
  if (entry.confidence === "Medium" || entry.confidence === "Low") return "high";
  return "high";
}

export function templateOutcome(entry: ScanQaLogEntry): ScanQaTemplateOutcome | "" {
  if (entry.verdict === "correct") return "correct";
  if (entry.verdict === "wrong") return "incorrect";
  if (entry.outcome === "no_match") return "no_match";
  if (entry.outcome === "error") return "error";
  return "";
}

export function truthInCandidates(entry: ScanQaLogEntry): string {
  const truthId = entry.trueCard?.id;
  if (!truthId) return "";
  if (entry.predicted.id === truthId) return "Y";
  return entry.candidates.some((row) => row.id === truthId) ? "Y" : "N";
}

export function consentStateFromGranted(granted: boolean | null | undefined): ScanQaConsentState {
  if (granted === true) return "on";
  if (granted === false) return "off";
  return "unknown";
}

export function answerSourceFromConsent(consent: ScanQaConsentState): ScanQaAnswerSource {
  return consent === "off" ? "in-house" : "unknown";
}

function oldestFirst(entries: readonly ScanQaLogEntry[]): ScanQaLogEntry[] {
  return [...entries].sort((a, b) => {
    if (a.scanNo !== b.scanNo) return a.scanNo - b.scanNo;
    return a.timestamp.localeCompare(b.timestamp);
  });
}

function templateRow(entry: ScanQaLogEntry): Array<string | number | boolean | null> {
  const latencyS = entry.latencyMs == null ? "" : Math.round((entry.latencyMs / 1000) * 1000) / 1000;
  return [
    entry.runId,
    entry.scanNo || "",
    "",
    asTemplateSegment(entry.segment),
    entry.consentState,
    entry.answerSource,
    scanTimePt(entry.timestamp),
    "N",
    csvPlatform(entry),
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    capturePathLabel(entry.captureMethod),
    "",
    screenStateFromEntry(entry),
    entry.confidence ?? "",
    entry.predicted.name ?? "",
    entry.predicted.set ?? "",
    entry.predicted.cardNumber ?? "",
    "",
    entry.predicted.id ?? "",
    truthInCandidates(entry),
    "",
    templateOutcome(entry),
    "",
    "",
    top1NumberMatches(entry),
    entry.ocrNumber ?? "",
    latencyS,
    "",
    "",
    entry.trueCardNote ?? "",
    "",
    "",
    "",
    "",
    entry.apiBaseUrl ?? "",
  ];
}

export function scanQaLogCsv(entries: readonly ScanQaLogEntry[]): string {
  const lines = oldestFirst(entries).map((row) => csvLine(templateRow(row)));
  return [SCAN_QA_CSV_HEADER, ...lines].join("\n");
}

export function scanQaLogJson(file: ScanQaLogFile, accuracy: ScanQaAccuracy): string {
  return JSON.stringify(
    {
      version: file.version,
      runId: file.runId,
      segment: file.segment,
      os: file.entries[0]?.platform ?? null,
      cardNumberReadableMeaning: CARD_NUMBER_READABLE_MEANING,
      accuracy,
      entries: oldestFirst(file.entries),
    },
    null,
    2,
  );
}

function predictedFromScan(scan: ScanQaScanSnapshot): ScanQaPredictedCard {
  const card = scan.mapping?.canonicalCard;
  if (card?.tcgdexId || card?.name) {
    return {
      id: asTrimmed(card.tcgdexId),
      name: asTrimmed(card.name),
      set: asTrimmed(card.setName),
      cardNumber: asTrimmed(card.localId),
    };
  }
  const detection = scan.recognition?.detections?.[0];
  if (detection) {
    return {
      id: asTrimmed(scan.mapping?.tcgdexId),
      name: asTrimmed(detection.name),
      set: asTrimmed(detection.setName),
      cardNumber: asTrimmed(detection.number),
    };
  }
  const candidate = scan.mapping?.candidates?.[0];
  if (candidate) {
    return {
      id: asTrimmed(candidate.tcgdexId),
      name: asTrimmed(candidate.name),
      set: asTrimmed(candidate.setName),
      cardNumber: asTrimmed(candidate.localId),
    };
  }
  return emptyScanQaPredictedCard();
}

function candidateFromPredicted(predicted: ScanQaPredictedCard): ScanQaCandidate | null {
  if (!predicted.id && !predicted.name && !predicted.set && !predicted.cardNumber) return null;
  return {
    id: predicted.id,
    name: predicted.name,
    set: predicted.set,
    cardNumber: predicted.cardNumber,
    rank: 1,
  };
}

function candidatesFromScan(scan: ScanQaScanSnapshot): ScanQaCandidate[] {
  const predicted = predictedFromScan(scan);
  const mapped = scan.mapping?.candidates ?? [];
  const rest =
    mapped.length > 0
      ? mapped.map((card) => ({
          id: asTrimmed(card.tcgdexId),
          name: asTrimmed(card.name),
          set: asTrimmed(card.setName),
          cardNumber: asTrimmed(card.localId),
          rank: 0,
        }))
      : (scan.recognition?.detections?.[0]?.candidates ?? []).map((card) => ({
          id: asTrimmed(card.vendorCardId),
          name: asTrimmed(card.name),
          set: asTrimmed(card.setName),
          cardNumber: asTrimmed(card.number),
          rank: 0,
        }));
  const head = candidateFromPredicted(predicted);
  const withoutDup = head?.id ? rest.filter((row) => row.id !== head.id) : rest;
  return [head, ...withoutDup]
    .filter((row): row is ScanQaCandidate => row != null)
    .map((row, index) => ({ ...row, rank: index + 1 }))
    .slice(0, 8);
}

export function outcomeFromScan(scan: ScanQaScanSnapshot): ScanQaOutcome {
  if (scan.recognition?.ok === false) return "error";
  const status = scan.mapping?.status ?? "";
  if (status === "no_match" || status === "catalog_unavailable") return "no_match";
  const predicted = predictedFromScan(scan);
  if (predicted.id || predicted.name) return "identified";
  if (scan.recognition?.ok === true && (scan.recognition.detections?.length ?? 0) === 0) return "no_match";
  return "no_match";
}

export function buildScanQaLogEntry(input: {
  id?: string;
  now?: Date;
  scan?: ScanQaScanSnapshot | null;
  outcome?: ScanQaOutcome;
  latencyMs?: number | null;
  captureMethod?: string | null;
  errorMessage?: string | null;
  queueId?: string | null;
  device: ScanQaDeviceContext;
}): ScanQaLogEntry {
  const scan = input.scan ?? null;
  const predicted = scan ? predictedFromScan(scan) : emptyScanQaPredictedCard();
  const ocrNumber = asTrimmed(scan?.recognition?.detections?.[0]?.number);
  const cardNumber = predicted.cardNumber ?? ocrNumber;
  const outcome = input.outcome ?? (scan ? outcomeFromScan(scan) : "error");
  const consentState = input.device.consentState ?? "unknown";
  return {
    schemaVersion: SCAN_QA_LOG_SCHEMA_VERSION,
    id: input.id ?? newScanQaLogId(input.now?.getTime()),
    timestamp: (input.now ?? new Date()).toISOString(),
    scanId: asTrimmed(scan?.scanId),
    queueId: asTrimmed(input.queueId),
    runId: asTrimmed(input.device.runId) ?? "",
    scanNo: 0,
    segment: asTemplateSegment(input.device.segment),
    consentState,
    answerSource: input.device.answerSource ?? answerSourceFromConsent(consentState),
    apiBaseUrl: asTrimmed(input.device.apiBaseUrl),
    outcome,
    predicted,
    cardId: null,
    confidence: asTrimmed(scan?.mapping?.confidence) ?? asTrimmed(scan?.recognition?.detections?.[0]?.confidence),
    cardNumberReadable: isCardNumberReadable(cardNumber),
    ocrNumber,
    candidates: scan ? candidatesFromScan(scan) : [],
    latencyMs: typeof input.latencyMs === "number" && Number.isFinite(input.latencyMs)
      ? Math.max(0, Math.round(input.latencyMs))
      : null,
    captureMethod: asTrimmed(input.captureMethod) ?? asTrimmed(scan?.captureMethod),
    mappingStatus: asTrimmed(scan?.mapping?.status),
    recognitionOk: typeof scan?.recognition?.ok === "boolean" ? scan.recognition.ok : null,
    recognitionCode: asTrimmed(scan?.recognition?.error?.code),
    errorMessage: asTrimmed(input.errorMessage) ?? asTrimmed(scan?.recognition?.error?.message),
    detectionCount: scan?.recognition?.detections?.length ?? 0,
    platform: input.device.platform,
    deviceModel: asTrimmed(input.device.deviceModel),
    osVersion: asTrimmed(input.device.osVersion),
    appVersion: asTrimmed(input.device.appVersion),
    gitSha: asTrimmed(input.device.gitSha),
    expoGo: input.device.expoGo === true,
    verdict: "unscored",
    trueCard: null,
    trueCardNote: null,
  };
}

export function trueCardFromNote(note: string | null | undefined): ScanQaPredictedCard | null {
  const trimmed = asTrimmed(note);
  if (!trimmed) return null;
  return { id: null, name: trimmed, set: null, cardNumber: null };
}

export function trueCardFromCanonical(card: {
  tcgdexId?: string | null;
  name?: string | null;
  setName?: string | null;
  localId?: string | null;
} | null | undefined): ScanQaPredictedCard | null {
  if (!card) return null;
  const next = {
    id: asTrimmed(card.tcgdexId),
    name: asTrimmed(card.name),
    set: asTrimmed(card.setName),
    cardNumber: asTrimmed(card.localId),
  };
  if (!next.id && !next.name && !next.set && !next.cardNumber) return null;
  return next;
}
