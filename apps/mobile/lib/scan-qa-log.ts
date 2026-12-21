/**
 * On-device QA scan log. Expo Go compatible: expo-file-system, Share, clipboard.
 * Never imported from production-only native modules. Hidden unless `__DEV__`.
 */
import { useSyncExternalStore } from "react";
import { Platform, Share } from "react-native";
import * as Clipboard from "expo-clipboard";
import Constants from "expo-constants";
import * as Device from "expo-device";
import { File, Paths } from "expo-file-system";
import {
  SCAN_QA_LOG_FILE_NAME,
  answerSourceFromConsent,
  applyScanQaVerdict as applyVerdict,
  buildScanQaLogEntry,
  consentStateFromGranted,
  emptyScanQaLog,
  isScanQaModeEnabled,
  parseScanQaLog,
  scanQaAccuracy,
  scanQaLogCsv,
  scanQaLogJson,
  serializeScanQaLog,
  trueCardFromCanonical,
  trueCardFromNote,
  upsertScanQaLogEntry,
  type ScanQaConsentState,
  type ScanQaDeviceContext,
  type ScanQaLogEntry,
  type ScanQaLogFile,
  type ScanQaOutcome,
  type ScanQaPredictedCard,
  type ScanQaScanSnapshot,
  type ScanQaVerdict,
} from "@cardflow/shared";
import { apiUrl } from "./api";
import { peekCardSightConsent } from "./cardsight-consent";
import { isExpoGoRuntime } from "./runtime-host";

let state: ScanQaLogFile | null = null;
const listeners = new Set<() => void>();

function logFile() {
  return new File(Paths.document, SCAN_QA_LOG_FILE_NAME);
}

function load(): ScanQaLogFile {
  if (state) return state;
  try {
    const file = logFile();
    state = file.exists ? parseScanQaLog(file.textSync()) : emptyScanQaLog();
  } catch {
    state = emptyScanQaLog();
  }
  return state;
}

function save(next: ScanQaLogFile) {
  state = next;
  try {
    logFile().write(serializeScanQaLog(next));
  } catch {
    // Stay in memory; the next save persists everything.
  }
  for (const listener of listeners) listener();
}

function extraString(key: string): string | null {
  const extra = Constants.expoConfig?.extra as Record<string, unknown> | undefined;
  const value = extra?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function consentForQa(): ScanQaConsentState {
  return consentStateFromGranted(peekCardSightConsent()?.granted);
}

export function scanQaDeviceContext(): ScanQaDeviceContext {
  const consentState = consentForQa();
  const file = load();
  return {
    platform: Platform.OS,
    deviceModel: Device.modelName ?? Device.modelId ?? null,
    osVersion: Device.osVersion ?? (Platform.Version != null ? String(Platform.Version) : null),
    appVersion: Constants.expoConfig?.version ?? Constants.nativeAppVersion ?? null,
    gitSha: extraString("gitSha"),
    expoGo: isExpoGoRuntime(),
    apiBaseUrl: apiUrl(),
    consentState,
    answerSource: answerSourceFromConsent(consentState),
    runId: file.runId,
    segment: file.segment,
  };
}

export function peekScanQaLog(): ScanQaLogFile {
  return load();
}

export function subscribeScanQaLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useScanQaLog(): ScanQaLogFile {
  return useSyncExternalStore(subscribeScanQaLog, peekScanQaLog, peekScanQaLog);
}

export function isScanQaModeOn(): boolean {
  return isScanQaModeEnabled(__DEV__);
}

export function recordScanQaFromScan(input: {
  scan: ScanQaScanSnapshot;
  latencyMs?: number | null;
  captureMethod?: string | null;
  outcome?: ScanQaOutcome;
  queueId?: string | null;
}): ScanQaLogEntry | null {
  if (!isScanQaModeOn()) return null;
  const entry = buildScanQaLogEntry({
    scan: input.scan,
    latencyMs: input.latencyMs,
    captureMethod: input.captureMethod,
    outcome: input.outcome,
    queueId: input.queueId,
    device: scanQaDeviceContext(),
  });
  save(upsertScanQaLogEntry(load(), entry));
  return load().entries.find((row) => row.scanId === entry.scanId || row.queueId === entry.queueId || row.id === entry.id) ?? entry;
}

export function recordScanQaError(input: {
  captureMethod?: string | null;
  latencyMs?: number | null;
  errorMessage: string;
}): ScanQaLogEntry | null {
  if (!isScanQaModeOn()) return null;
  const entry = buildScanQaLogEntry({
    outcome: "error",
    captureMethod: input.captureMethod,
    latencyMs: input.latencyMs,
    errorMessage: input.errorMessage,
    device: scanQaDeviceContext(),
  });
  save(upsertScanQaLogEntry(load(), entry));
  return entry;
}

export function recordScanQaOffline(input: {
  captureMethod?: string | null;
  queueId?: string | null;
}): ScanQaLogEntry | null {
  if (!isScanQaModeOn()) return null;
  const entry = buildScanQaLogEntry({
    outcome: "offline_queued",
    captureMethod: input.captureMethod,
    queueId: input.queueId,
    device: scanQaDeviceContext(),
  });
  save(upsertScanQaLogEntry(load(), entry));
  return entry;
}

export function findScanQaEntry(scanId: string | null | undefined): ScanQaLogEntry | null {
  if (!scanId) return null;
  return load().entries.find((row) => row.scanId === scanId) ?? null;
}

export function recordScanQaVerdict(input: {
  id: string;
  verdict: ScanQaVerdict;
  trueCard?: ScanQaPredictedCard | null;
  trueCardNote?: string | null;
}): void {
  if (!isScanQaModeOn()) return;
  save(applyVerdict(load(), input.id, input));
}

export function scoreScanQaFromConfirm(input: {
  scanId: string;
  predictedId: string | null;
  confirmed: {
    tcgdexId?: string | null;
    name?: string | null;
    setName?: string | null;
    localId?: string | null;
  };
}): void {
  const entry = findScanQaEntry(input.scanId);
  if (!entry) return;
  if (entry.verdict === "correct" || entry.verdict === "wrong") return;
  const confirmedId = input.confirmed.tcgdexId ?? null;
  const correct = Boolean(input.predictedId && confirmedId && input.predictedId === confirmedId);
  recordScanQaVerdict({
    id: entry.id,
    verdict: correct ? "correct" : "wrong",
    trueCard: trueCardFromCanonical(input.confirmed),
  });
}

export function noteForTrueCard(note: string): ScanQaPredictedCard | null {
  return trueCardFromNote(note);
}

export function clearScanQaLog(): void {
  state = emptyScanQaLog();
  try {
    const file = logFile();
    if (file.exists) file.delete();
  } catch {
    // Already gone.
  }
  for (const listener of listeners) listener();
}

export async function exportScanQaLog(
  format: "csv" | "json",
): Promise<{ shared: boolean; copied: boolean; count: number }> {
  const file = load();
  const accuracy = scanQaAccuracy(file.entries);
  const body = format === "csv" ? scanQaLogCsv(file.entries) : scanQaLogJson(file, accuracy);
  const title = format === "csv" ? "PokeSniper scan QA.csv" : "PokeSniper scan QA.json";
  try {
    const result = await Share.share({ message: body, title });
    if (result.action !== Share.dismissedAction) {
      return { shared: true, copied: false, count: file.entries.length };
    }
  } catch {
    // Fall through to clipboard.
  }
  await Clipboard.setStringAsync(body);
  return { shared: false, copied: true, count: file.entries.length };
}
