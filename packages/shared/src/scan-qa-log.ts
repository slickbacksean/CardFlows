/**
 * Dev/QA scan session log. Pure helpers: persist, share, and device I/O live
 * in the Expo app. Production (`!__DEV__`) never shows this surface.
 *
 * Records predicted identity, confidence, whether the printed card number was
 * readable, QA verdicts, and enough device/app context to score a 100–150 card
 * physical test afterwards.
 */

export const SCAN_QA_LOG_SCHEMA_VERSION = 1;
export const SCAN_QA_LOG_MAX_ENTRIES = 400;
export const SCAN_QA_LOG_FILE_NAME = "scan-qa-log-v1.json";

export const SCAN_QA_OUTCOMES = [
  "identified",
  "no_match",
  "error",
  "offline_queued",
] as const;
export type ScanQaOutcome = (typeof SCAN_QA_OUTCOMES)[number];

export const SCAN_QA_VERDICTS = ["unscored", "correct", "wrong"] as const;
export type ScanQaVerdict = (typeof SCAN_QA_VERDICTS)[number];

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
  outcome: ScanQaOutcome;
  predicted: ScanQaPredictedCard;
  confidence: string | null;
  cardNumberReadable: boolean;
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
  entries: ScanQaLogEntry[];
}

export interface ScanQaDeviceContext {
  platform: string;
  deviceModel: string | null;
  osVersion: string | null;
  appVersion: string | null;
  gitSha: string | null;
  expoGo: boolean;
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

export const SCAN_QA_CSV_HEADER = [
  "timestamp",
  "scanId",
  "outcome",
  "predictedId",
  "predictedName",
  "predictedSet",
  "predictedNumber",
  "confidence",
  "cardNumberReadable",
  "verdict",
  "trueCardId",
  "trueCardName",
  "trueCardSet",
  "trueCardNumber",
  "trueCardNote",
  "candidates",
  "latencyMs",
  "captureMethod",
  "mappingStatus",
  "recognitionOk",
  "recognitionCode",
  "errorMessage",
  "detectionCount",
  "platform",
  "deviceModel",
  "osVersion",
  "appVersion",
  "gitSha",
  "expoGo",
].join(",");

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

export function emptyScanQaLog(): ScanQaLogFile {
  return { version: SCAN_QA_LOG_SCHEMA_VERSION, entries: [] };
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
  return {
    schemaVersion: SCAN_QA_LOG_SCHEMA_VERSION,
    id,
    timestamp,
    scanId: asTrimmed(row.scanId),
    outcome,
    predicted,
    confidence: asTrimmed(row.confidence),
    cardNumberReadable: row.cardNumberReadable === true,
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
    return {
      version: SCAN_QA_LOG_SCHEMA_VERSION,
      entries: parsed.entries.map(asEntry).filter((row): row is ScanQaLogEntry => row != null),
    };
  } catch {
    return emptyScanQaLog();
  }
}

export function serializeScanQaLog(file: ScanQaLogFile): string {
  return JSON.stringify({
    version: SCAN_QA_LOG_SCHEMA_VERSION,
    entries: file.entries.slice(0, SCAN_QA_LOG_MAX_ENTRIES),
  });
}

export function mergeScanQaLogEntry(
  existing: ScanQaLogEntry,
  incoming: Partial<ScanQaLogEntry>,
): ScanQaLogEntry {
  const nextVerdict =
    incoming.verdict && incoming.verdict !== "unscored" ? incoming.verdict : existing.verdict;
  return {
    ...existing,
    ...incoming,
    id: existing.id,
    timestamp: existing.timestamp,
    schemaVersion: SCAN_QA_LOG_SCHEMA_VERSION,
    predicted: incoming.predicted ?? existing.predicted,
    candidates: incoming.candidates ?? existing.candidates,
    latencyMs: existing.latencyMs ?? incoming.latencyMs ?? null,
    verdict: nextVerdict,
    trueCard: incoming.trueCard !== undefined ? incoming.trueCard : existing.trueCard,
    trueCardNote: incoming.trueCardNote !== undefined ? incoming.trueCardNote : existing.trueCardNote,
  };
}

export function upsertScanQaLogEntry(
  file: ScanQaLogFile,
  entry: ScanQaLogEntry,
): ScanQaLogFile {
  const index = file.entries.findIndex(
    (row) => row.id === entry.id || (entry.scanId != null && row.scanId === entry.scanId),
  );
  if (index >= 0) {
    const entries = [...file.entries];
    entries[index] = mergeScanQaLogEntry(entries[index]!, entry);
    return { version: SCAN_QA_LOG_SCHEMA_VERSION, entries };
  }
  return {
    version: SCAN_QA_LOG_SCHEMA_VERSION,
    entries: [entry, ...file.entries].slice(0, SCAN_QA_LOG_MAX_ENTRIES),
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

function formatCandidates(candidates: readonly ScanQaCandidate[]): string {
  return candidates
    .map((row) => {
      const label = [row.id, row.name, row.set, row.cardNumber].filter(Boolean).join(" ");
      return `${row.rank}:${label}`;
    })
    .join(" | ");
}

export function scanQaLogCsv(entries: readonly ScanQaLogEntry[]): string {
  const lines = entries.map((row) =>
    csvLine([
      row.timestamp,
      row.scanId,
      row.outcome,
      row.predicted.id,
      row.predicted.name,
      row.predicted.set,
      row.predicted.cardNumber,
      row.confidence,
      row.cardNumberReadable,
      row.verdict,
      row.trueCard?.id ?? null,
      row.trueCard?.name ?? null,
      row.trueCard?.set ?? null,
      row.trueCard?.cardNumber ?? null,
      row.trueCardNote,
      formatCandidates(row.candidates),
      row.latencyMs,
      row.captureMethod,
      row.mappingStatus,
      row.recognitionOk,
      row.recognitionCode,
      row.errorMessage,
      row.detectionCount,
      row.platform,
      row.deviceModel,
      row.osVersion,
      row.appVersion,
      row.gitSha,
      row.expoGo,
    ]),
  );
  return [SCAN_QA_CSV_HEADER, ...lines].join("\n");
}

export function scanQaLogJson(file: ScanQaLogFile, accuracy: ScanQaAccuracy): string {
  return JSON.stringify({ version: file.version, accuracy, entries: file.entries }, null, 2);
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

function candidatesFromScan(scan: ScanQaScanSnapshot): ScanQaCandidate[] {
  const mapped = scan.mapping?.candidates ?? [];
  if (mapped.length > 0) {
    return mapped.slice(0, 8).map((card, index) => ({
      id: asTrimmed(card.tcgdexId),
      name: asTrimmed(card.name),
      set: asTrimmed(card.setName),
      cardNumber: asTrimmed(card.localId),
      rank: index + 1,
    }));
  }
  const detectionCandidates = scan.recognition?.detections?.[0]?.candidates ?? [];
  return detectionCandidates.slice(0, 8).map((card, index) => ({
    id: asTrimmed(card.vendorCardId),
    name: asTrimmed(card.name),
    set: asTrimmed(card.setName),
    cardNumber: asTrimmed(card.number),
    rank: index + 1,
  }));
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
  device: ScanQaDeviceContext;
}): ScanQaLogEntry {
  const scan = input.scan ?? null;
  const predicted = scan ? predictedFromScan(scan) : emptyScanQaPredictedCard();
  const detectionNumber = scan?.recognition?.detections?.[0]?.number;
  const cardNumber = predicted.cardNumber ?? asTrimmed(detectionNumber);
  const outcome = input.outcome ?? (scan ? outcomeFromScan(scan) : "error");
  return {
    schemaVersion: SCAN_QA_LOG_SCHEMA_VERSION,
    id: input.id ?? newScanQaLogId(input.now?.getTime()),
    timestamp: (input.now ?? new Date()).toISOString(),
    scanId: asTrimmed(scan?.scanId),
    outcome,
    predicted,
    confidence: asTrimmed(scan?.mapping?.confidence) ?? asTrimmed(scan?.recognition?.detections?.[0]?.confidence),
    cardNumberReadable: isCardNumberReadable(cardNumber),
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
