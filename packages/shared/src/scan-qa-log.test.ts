import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ANDROID_SCAN_CAMERA_RATIO,
  SCAN_STILL_MAX_LONG_EDGE_PX,
  scanPictureSize,
} from "./grade-still";
import {
  SCAN_QA_CSV_HEADER,
  SCAN_QA_LOG_MAX_ENTRIES,
  applyScanQaVerdict,
  buildScanQaLogEntry,
  emptyScanQaLog,
  isCardNumberReadable,
  isScanQaModeEnabled,
  outcomeFromScan,
  parseScanQaLog,
  scanQaAccuracy,
  scanQaLogCsv,
  scanQaLogJson,
  serializeScanQaLog,
  trueCardFromCanonical,
  trueCardFromNote,
  upsertScanQaLogEntry,
  type ScanQaDeviceContext,
  type ScanQaLogEntry,
} from "./scan-qa-log";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function readRepoFile(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

const DEVICE: ScanQaDeviceContext = {
  platform: "android",
  deviceModel: "SM-A136U",
  osVersion: "14",
  appVersion: "1.0.0",
  gitSha: "abc1234",
  expoGo: true,
};

function identifiedScan() {
  return {
    scanId: "scan-1",
    captureMethod: "camera_photo" as const,
    recognition: {
      ok: true,
      detections: [
        {
          name: "Pikachu",
          setName: "Base Set",
          number: "58",
          confidence: "High",
          candidates: [
            { name: "Pikachu", setName: "Base Set", number: "58", vendorCardId: "base1-58" },
            { name: "Pikachu", setName: "Jungle", number: "60", vendorCardId: "jungle-60" },
          ],
        },
      ],
      error: null,
    },
    mapping: {
      ok: true,
      confidence: "High",
      status: "matched",
      tcgdexId: "base1-58",
      canonicalCard: {
        tcgdexId: "base1-58",
        name: "Pikachu",
        setName: "Base Set",
        localId: "58",
      },
      candidates: [
        { tcgdexId: "jungle-60", name: "Pikachu", setName: "Jungle", localId: "60" },
      ],
    },
  };
}

describe("scan QA log schema and export", () => {
  it("records predicted card, confidence, and whether the card number was readable", () => {
    const entry = buildScanQaLogEntry({
      id: "scanqa_test",
      now: new Date("2026-12-17T15:00:00.000Z"),
      scan: identifiedScan(),
      latencyMs: 1842.4,
      device: DEVICE,
    });
    expect(entry.predicted).toEqual({
      id: "base1-58",
      name: "Pikachu",
      set: "Base Set",
      cardNumber: "58",
    });
    expect(entry.confidence).toBe("High");
    expect(entry.cardNumberReadable).toBe(true);
    expect(entry.outcome).toBe("identified");
    expect(entry.latencyMs).toBe(1842);
    expect(entry.candidates[0]).toMatchObject({ id: "jungle-60", rank: 1 });
    expect(entry.expoGo).toBe(true);
    expect(entry.deviceModel).toBe("SM-A136U");
    expect(entry.gitSha).toBe("abc1234");
    expect(entry.verdict).toBe("unscored");
  });

  it("treats a blank printed number as not readable", () => {
    expect(isCardNumberReadable("58")).toBe(true);
    expect(isCardNumberReadable("  ")).toBe(false);
    expect(isCardNumberReadable(null)).toBe(false);
    const entry = buildScanQaLogEntry({
      scan: {
        recognition: { ok: true, detections: [{ name: "Pikachu", setName: "Base Set", number: null, confidence: "Low" }] },
        mapping: { status: "no_match", confidence: "Unresolved", canonicalCard: null, candidates: [] },
      },
      device: DEVICE,
    });
    expect(entry.cardNumberReadable).toBe(false);
    expect(entry.outcome).toBe("no_match");
  });

  it("records error and offline-queued outcomes", () => {
    expect(
      buildScanQaLogEntry({
        outcome: "error",
        errorMessage: "Couldn't reach PokeSniper",
        device: DEVICE,
      }).outcome,
    ).toBe("error");
    expect(outcomeFromScan({ recognition: { ok: false, error: { code: "timeout" } } })).toBe("error");
    expect(
      buildScanQaLogEntry({ outcome: "offline_queued", captureMethod: "camera_photo", device: DEVICE }).outcome,
    ).toBe("offline_queued");
  });

  it("upserts by scanId, scores a verdict, and exports CSV + JSON", () => {
    const first = buildScanQaLogEntry({
      id: "a",
      now: new Date("2026-12-17T15:00:00.000Z"),
      scan: identifiedScan(),
      latencyMs: 900,
      device: DEVICE,
    });
    let file = upsertScanQaLogEntry(emptyScanQaLog(), first);
    file = upsertScanQaLogEntry(file, {
      ...first,
      id: "b",
      confidence: "Medium",
      latencyMs: null,
    });
    expect(file.entries).toHaveLength(1);
    expect(file.entries[0]?.id).toBe("a");
    expect(file.entries[0]?.confidence).toBe("Medium");
    expect(file.entries[0]?.latencyMs).toBe(900);

    file = applyScanQaVerdict(file, "a", {
      verdict: "wrong",
      trueCard: trueCardFromCanonical({ tcgdexId: "base1-4", name: "Charizard", setName: "Base Set", localId: "4" }),
      trueCardNote: "Base Set 4",
    });
    expect(file.entries[0]?.verdict).toBe("wrong");
    expect(file.entries[0]?.trueCard?.id).toBe("base1-4");

    const csv = scanQaLogCsv(file.entries);
    expect(csv.startsWith(SCAN_QA_CSV_HEADER)).toBe(true);
    expect(csv).toContain("base1-58");
    expect(csv).toContain("Charizard");
    expect(csv).toContain("wrong");
    expect(csv).toContain("true");
    expect(csv).toContain("SM-A136U");

    const quoted = scanQaLogCsv([
      { ...first, predicted: { ...first.predicted, name: 'Pika "chu"' } },
    ]);
    expect(quoted).toContain('"Pika ""chu"""');

    const accuracy = scanQaAccuracy(file.entries);
    expect(accuracy).toMatchObject({ total: 1, scored: 1, correct: 0, wrong: 1, accuracyPct: 0 });
    const json = JSON.parse(scanQaLogJson(file, accuracy)) as {
      accuracy: { wrong: number };
      entries: ScanQaLogEntry[];
    };
    expect(json.accuracy.wrong).toBe(1);
    expect(json.entries[0]?.predicted.id).toBe("base1-58");

    expect(parseScanQaLog(serializeScanQaLog(file)).entries[0]?.scanId).toBe("scan-1");
    expect(parseScanQaLog("not json").entries).toEqual([]);
    expect(trueCardFromNote("  Base Set 4 ")).toEqual({
      id: null,
      name: "Base Set 4",
      set: null,
      cardNumber: null,
    });
  });

  it("computes accuracy only from scored rows", () => {
    const rows: ScanQaLogEntry[] = [
      buildScanQaLogEntry({ id: "1", scan: identifiedScan(), device: DEVICE }),
      { ...buildScanQaLogEntry({ id: "2", scan: identifiedScan(), device: DEVICE }), verdict: "correct" },
      { ...buildScanQaLogEntry({ id: "3", outcome: "no_match", device: DEVICE }), verdict: "wrong" },
    ];
    expect(scanQaAccuracy(rows)).toMatchObject({
      total: 3,
      scored: 2,
      correct: 1,
      wrong: 1,
      unscored: 1,
      accuracyPct: 50,
    });
    expect(scanQaAccuracy([]).accuracyPct).toBeNull();
  });

  it("gates the QA surface on __DEV__ and caps the log", () => {
    expect(isScanQaModeEnabled(true)).toBe(true);
    expect(isScanQaModeEnabled(false)).toBe(false);
    expect(SCAN_QA_LOG_MAX_ENTRIES).toBeGreaterThanOrEqual(150);
    let file = emptyScanQaLog();
    for (let i = 0; i < SCAN_QA_LOG_MAX_ENTRIES + 5; i += 1) {
      file = upsertScanQaLogEntry(
        file,
        buildScanQaLogEntry({ id: `id-${i}`, scan: { scanId: `scan-${i}` }, device: DEVICE }),
      );
    }
    expect(file.entries).toHaveLength(SCAN_QA_LOG_MAX_ENTRIES);
    expect(file.entries[0]?.scanId).toBe(`scan-${SCAN_QA_LOG_MAX_ENTRIES + 4}`);
  });
});

describe("scan still size for low-end Android", () => {
  it("avoids 50 MP capture sizes and prefers ~1920 on the long edge", () => {
    expect(SCAN_STILL_MAX_LONG_EDGE_PX).toBe(1920);
    expect(ANDROID_SCAN_CAMERA_RATIO).toBe("4:3");
    expect(scanPictureSize(["8000x6000", "4000x3000", "1920x1440", "1280x960"])).toBe("1920x1440");
    expect(scanPictureSize(["8000x6000", "4032x3024"])).toBe("4032x3024");
    expect(scanPictureSize(["Photo", "3840x2160"])).toBe("Photo");
    expect(scanPictureSize([])).toBeUndefined();
  });
});

describe("Expo Go scan QA wiring", () => {
  it("persists with expo-file-system, shares with the system sheet, and stays off in production", () => {
    const lib = readRepoFile("apps/mobile/lib/scan-qa-log.ts");
    const capture = readRepoFile("apps/mobile/app/capture.tsx");
    const confirm = readRepoFile("apps/mobile/app/scan/[scanId].tsx");
    const screen = readRepoFile("apps/mobile/app/scan-qa-log.tsx");
    const settings = readRepoFile("apps/mobile/app/settings.tsx");
    const layout = readRepoFile("apps/mobile/app/_layout.tsx");
    const wipe = readRepoFile("apps/mobile/lib/account-deletion.ts");

    expect(lib).toContain('from "expo-file-system"');
    expect(lib).toContain("SCAN_QA_LOG_FILE_NAME");
    expect(lib).toContain("Share.share");
    expect(lib).toContain("Clipboard.setStringAsync");
    expect(lib).not.toMatch(/requireNativeModule|cardflow-live-video|CardFlowLiveVideo/);

    expect(capture).toContain("recordScanQaFromScan");
    expect(capture).toContain("scanPictureSize");
    expect(capture).toContain("ANDROID_SCAN_CAMERA_RATIO");
    expect(capture).toContain("useIsFocused");
    expect(capture).toContain("skipProcessing");
    expect(capture).toContain('from "expo-camera"');
    expect(capture).not.toMatch(/cardflow-live-video|CardFlowLiveVideo|requireNativeModule/);

    expect(confirm).toContain("ScanQaScoreBar");
    expect(confirm).toContain("isScanQaModeEnabled");
    expect(confirm).toContain("recordScanQaVerdict");

    expect(screen).toContain("Export CSV");
    expect(screen).toContain("Export JSON");
    expect(screen).toContain("Clear log");
    expect(screen).toContain("isScanQaModeEnabled(__DEV__)");

    expect(settings).toContain('router.push("/scan-qa-log")');
    expect(settings).toContain("{__DEV__ ?");
    expect(layout).toContain('name="scan-qa-log"');
    expect(wipe).toContain("scan_qa_log:");
  });
});
