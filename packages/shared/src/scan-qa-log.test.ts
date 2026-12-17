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
  CARD_NUMBER_READABLE_MEANING,
  SCAN_QA_CSV_FORMULA_COLUMNS,
  SCAN_QA_CSV_HEADER,
  SCAN_QA_CSV_PASTE_PAD_COLUMNS,
  SCAN_QA_LOG_MAX_ENTRIES,
  SCAN_QA_TEMPLATE_CAPTURE_PATHS,
  SCAN_QA_TEMPLATE_CSV_COLUMNS,
  SCAN_QA_TEMPLATE_OUTCOMES,
  SCAN_QA_TEMPLATE_PLATFORMS,
  SCAN_QA_TEMPLATE_SEGMENTS,
  asTemplatePlatform,
  asTemplateSegment,
  csvPlatform,
  applyScanQaVerdict,
  buildScanQaLogEntry,
  emptyScanQaLog,
  isCardNumberReadable,
  isScanQaModeEnabled,
  mergeScanQaLogEntry,
  nextScanQaVerdict,
  outcomeFromScan,
  parseScanQaLog,
  scanQaAccuracy,
  scanQaLogCsv,
  scanQaLogJson,
  serializeScanQaLog,
  top1NumberMatches,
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

const TEMPLATE_CSV_PATH = "qa/android-card-accuracy-results-template.csv";

function excelColumnLetter(index1: number): string {
  let n = index1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const DEVICE: ScanQaDeviceContext = {
  platform: "android",
  deviceModel: "SM-A136U",
  osVersion: "14",
  appVersion: "1.0.0",
  gitSha: "abc1234",
  expoGo: true,
  apiBaseUrl: "https://api.pokesniper.app",
  consentState: "off",
  answerSource: "in-house",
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
  it("records predicted card, confidence, OCR number, and top-1 in candidates", () => {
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
    expect(entry.cardId).toBeNull();
    expect(entry.predicted.id).toBe("base1-58");
    expect(entry.confidence).toBe("High");
    expect(entry.cardNumberReadable).toBe(true);
    expect(entry.ocrNumber).toBe("58");
    expect(top1NumberMatches(entry)).toBe("n-a");
    expect(entry.outcome).toBe("identified");
    expect(entry.latencyMs).toBe(1842);
    expect(entry.candidates[0]).toMatchObject({ id: "base1-58", rank: 1 });
    expect(entry.candidates[1]).toMatchObject({ id: "jungle-60", rank: 2 });
    expect(entry.expoGo).toBe(true);
    expect(entry.deviceModel).toBe("SM-A136U");
    expect(entry.gitSha).toBe("abc1234");
    expect(entry.apiBaseUrl).toBe("https://api.pokesniper.app");
    expect(entry.consentState).toBe("off");
    expect(entry.answerSource).toBe("in-house");
    expect(entry.verdict).toBe("unscored");
    expect(CARD_NUMBER_READABLE_MEANING).toMatch(/ocr_number_from_logs/);
    expect(CARD_NUMBER_READABLE_MEANING).toMatch(/number_in_frame/);
  });

  it("matches the Android accuracy template header with api_base_url at AS", () => {
    const templateHeader = readRepoFile(TEMPLATE_CSV_PATH).split(/\r?\n/)[0] ?? "";
    const templateCols = templateHeader.split(",");
    expect(templateCols).toHaveLength(49);
    expect(SCAN_QA_CSV_HEADER).toBe(templateCols.slice(0, 45).join(","));
    expect([...SCAN_QA_TEMPLATE_CSV_COLUMNS]).toEqual(templateCols.slice(0, 45));
    expect(excelColumnLetter(templateCols.indexOf("paste_pad_1") + 1)).toBe("AO");
    expect(excelColumnLetter(templateCols.indexOf("paste_pad_2") + 1)).toBe("AP");
    expect(excelColumnLetter(templateCols.indexOf("paste_pad_3") + 1)).toBe("AQ");
    expect(excelColumnLetter(templateCols.indexOf("paste_pad_4") + 1)).toBe("AR");
    expect(excelColumnLetter(templateCols.indexOf("api_base_url") + 1)).toBe("AS");
    expect(excelColumnLetter(templateCols.indexOf("counted") + 1)).toBe("AT");
    expect(excelColumnLetter(templateCols.indexOf("is_correct") + 1)).toBe("AU");
    expect(excelColumnLetter(templateCols.indexOf("is_correct_lenient") + 1)).toBe("AV");
    expect(excelColumnLetter(templateCols.indexOf("confident_wrong") + 1)).toBe("AW");
    expect(templateCols.slice(40, 45)).toEqual([...SCAN_QA_CSV_PASTE_PAD_COLUMNS, "api_base_url"]);
    expect(templateCols.slice(45, 49)).toEqual([...SCAN_QA_CSV_FORMULA_COLUMNS]);
    expect(SCAN_QA_CSV_HEADER).not.toMatch(/counted|is_correct|confident_wrong/);

    const entry = buildScanQaLogEntry({
      id: "col-check",
      now: new Date("2026-12-17T15:00:00.000Z"),
      scan: identifiedScan(),
      device: DEVICE,
    });
    const cells = (scanQaLogCsv([entry]).split("\n")[1] ?? "").split(",");
    expect(cells).toHaveLength(45);
    expect(cells[3]).toBe("physical");
    expect(cells[8]).toBe("physical");
    for (const col of SCAN_QA_CSV_PASTE_PAD_COLUMNS) {
      expect(cells[templateCols.indexOf(col)]).toBe("");
    }
    expect(cells[templateCols.indexOf("api_base_url")]).toBe("https://api.pokesniper.app");
  });

  it("keeps segment physical|livestream_screen and platform physical|whatnot|ebay_live", () => {
    expect(asTemplateSegment("physical")).toBe("physical");
    expect(asTemplateSegment("livestream_screen")).toBe("livestream_screen");
    expect(asTemplateSegment("whatnot")).toBe("physical");
    expect(asTemplateSegment("ebay_live")).toBe("physical");
    expect(asTemplatePlatform("physical")).toBe("physical");
    expect(asTemplatePlatform("whatnot")).toBe("whatnot");
    expect(asTemplatePlatform("ebay_live")).toBe("ebay_live");
    expect(asTemplatePlatform("livestream_screen")).toBe("physical");
    const physical = buildScanQaLogEntry({ scan: identifiedScan(), device: DEVICE });
    expect(physical.segment).toBe("physical");
    expect(csvPlatform(physical)).toBe("physical");
    expect(csvPlatform({ ...physical, segment: "whatnot" })).toBe("whatnot");
    expect(asTemplateSegment("whatnot")).not.toBe("whatnot");
  });

  it("compares top1_number_matches to tester truth, not OCR vs prediction", () => {
    const entry = buildScanQaLogEntry({ scan: identifiedScan(), device: DEVICE });
    expect(entry.ocrNumber).toBe("58");
    expect(entry.predicted.cardNumber).toBe("58");
    expect(top1NumberMatches(entry)).toBe("n-a");
    expect(
      top1NumberMatches({
        ...entry,
        trueCard: { id: "base1-58", name: "Pikachu", set: "Base Set", cardNumber: "58" },
      }),
    ).toBe("Y");
    expect(
      top1NumberMatches({
        ...entry,
        trueCard: { id: "base1-4", name: "Charizard", set: "Base Set", cardNumber: "4" },
      }),
    ).toBe("N");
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
    expect(top1NumberMatches(entry)).toBe("n-a");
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
      buildScanQaLogEntry({
        outcome: "offline_queued",
        captureMethod: "camera_photo",
        queueId: "queue-1",
        device: DEVICE,
      }).queueId,
    ).toBe("queue-1");
  });

  it("upserts by scanId, scores a verdict, and exports template-ordered CSV oldest-first", () => {
    const first = buildScanQaLogEntry({
      id: "a",
      now: new Date("2026-12-17T15:00:00.000Z"),
      scan: identifiedScan(),
      latencyMs: 900,
      device: DEVICE,
    });
    let file = upsertScanQaLogEntry(emptyScanQaLog(new Date("2026-12-17T15:00:00.000Z")), first);
    file = {
      ...file,
      runId: "run_2026-12-17_test",
      entries: file.entries.map((row) => ({ ...row, runId: "run_2026-12-17_test" })),
    };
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
    expect(file.entries[0]?.scanNo).toBe(1);

    file = applyScanQaVerdict(file, "a", {
      verdict: "wrong",
      trueCard: trueCardFromCanonical({ tcgdexId: "base1-4", name: "Charizard", setName: "Base Set", localId: "4" }),
      trueCardNote: "Base Set 4",
    });
    expect(file.entries[0]?.verdict).toBe("wrong");
    expect(file.entries[0]?.trueCard?.id).toBe("base1-4");

    const later = buildScanQaLogEntry({
      id: "c",
      now: new Date("2026-12-17T15:01:00.000Z"),
      scan: { ...identifiedScan(), scanId: "scan-2" },
      device: DEVICE,
    });
    file = upsertScanQaLogEntry(file, { ...later, runId: file.runId });
    expect(file.entries[0]?.scanId).toBe("scan-2");
    expect(file.entries[0]?.scanNo).toBe(2);
    expect(file.entries[1]?.scanNo).toBe(1);

    const templateHeader = readRepoFile(TEMPLATE_CSV_PATH).split(/\r?\n/)[0] ?? "";
    expect(SCAN_QA_CSV_HEADER).toBe(templateHeader.split(",").slice(0, 45).join(","));
    expect(SCAN_QA_TEMPLATE_CSV_COLUMNS).toHaveLength(45);
    expect(SCAN_QA_TEMPLATE_SEGMENTS).toEqual(["physical", "livestream_screen"]);
    expect(SCAN_QA_TEMPLATE_PLATFORMS).toEqual(["physical", "whatnot", "ebay_live"]);
    expect(SCAN_QA_TEMPLATE_CAPTURE_PATHS).toEqual(["camera", "library"]);
    expect(SCAN_QA_TEMPLATE_OUTCOMES).toEqual([
      "correct",
      "wrong_printing",
      "incorrect",
      "no_match",
      "error",
      "excluded",
    ]);
    const csv = scanQaLogCsv(file.entries);
    const lines = csv.split("\n");
    expect(lines[0]).toBe(SCAN_QA_CSV_HEADER);
    expect(lines[1]?.startsWith("run_2026-12-17_test,1,,physical,")).toBe(true);
    expect(lines[2]?.startsWith("run_2026-12-17_test,2,,physical,")).toBe(true);
    expect(csv).toContain("base1-58");
    expect(csv).not.toContain("Charizard");
    expect(csv).toContain("incorrect");
    expect(csv).toContain("https://api.pokesniper.app");
    expect(csv).toContain(",camera,");
    expect(csv).not.toContain("in-app camera");
    expect(csv).toContain("in-house");
    expect(csv).toContain("ocr_number_from_logs");
    expect(csv).not.toMatch(/,android,/);
    expect(csv).not.toContain("whatnot");
    expect(csv).not.toContain("ebay_live");
    expect(csv).not.toContain("livestream_screen");
    for (const col of SCAN_QA_CSV_FORMULA_COLUMNS) {
      expect(templateHeader).toContain(col);
    }
    const dataLine = lines[1] ?? "";
    const cells = dataLine.split(",");
    expect(cells).toHaveLength(45);
    expect(cells[2]).toBe("");
    expect(cells[3]).toBe("physical");
    expect(cells[8]).toBe("physical");
    expect(cells[9]).toBe("");
    expect(cells[10]).toBe("");
    expect(cells[11]).toBe("");
    expect(cells[20]).toBe("camera");
    expect(cells[28]).toBe("base1-58");
    expect(cells[34]).toBe("N");
    expect(cells[40]).toBe("");
    expect(cells[41]).toBe("");
    expect(cells[42]).toBe("");
    expect(cells[43]).toBe("");
    expect(cells[44]).toBe("https://api.pokesniper.app");
    expect((lines[2] ?? "").split(",")[34]).toBe("n-a");

    const quoted = scanQaLogCsv([
      { ...first, runId: "run_x", scanNo: 1, predicted: { ...first.predicted, name: 'Pika "chu"' } },
    ]);
    expect(quoted).toContain('"Pika ""chu"""');

    const accuracy = scanQaAccuracy(file.entries);
    expect(accuracy).toMatchObject({ total: 2, scored: 1, correct: 0, wrong: 1, accuracyPct: 0 });
    const json = JSON.parse(scanQaLogJson(file, accuracy)) as {
      accuracy: { wrong: number };
      entries: ScanQaLogEntry[];
      os: string | null;
      cardNumberReadableMeaning: string;
    };
    expect(json.accuracy.wrong).toBe(1);
    expect(json.os).toBe("android");
    expect(json.entries[0]?.predicted.id).toBe("base1-58");
    expect(json.entries[0]?.cardId).toBeNull();
    expect(json.cardNumberReadableMeaning).toContain("ocr_number_from_logs");
    expect(json.cardNumberReadableMeaning).toMatch(/tester's truth_number/);

    expect(parseScanQaLog(serializeScanQaLog(file)).entries[0]?.scanId).toBe("scan-2");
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

  it("does not let Confirm identity overwrite a manual Correct/Wrong verdict", () => {
    expect(nextScanQaVerdict("correct", "wrong")).toBe("correct");
    expect(nextScanQaVerdict("wrong", "correct")).toBe("wrong");
    expect(nextScanQaVerdict("unscored", "correct")).toBe("correct");
    const scored = buildScanQaLogEntry({ id: "a", scan: identifiedScan(), device: DEVICE });
    const merged = mergeScanQaLogEntry({ ...scored, verdict: "wrong" }, { verdict: "correct", confidence: "High" });
    expect(merged.verdict).toBe("wrong");
    expect(merged.confidence).toBe("High");
  });

  it("upserts an offline-queued row by queueId so a replay logs once", () => {
    const queued = buildScanQaLogEntry({
      id: "offline-row",
      outcome: "offline_queued",
      queueId: "queue-9",
      captureMethod: "camera_photo",
      device: DEVICE,
    });
    let file = upsertScanQaLogEntry(emptyScanQaLog(), queued);
    const identified = buildScanQaLogEntry({
      id: "new-id",
      scan: identifiedScan(),
      queueId: "queue-9",
      device: DEVICE,
    });
    file = upsertScanQaLogEntry(file, identified);
    expect(file.entries).toHaveLength(1);
    expect(file.entries[0]?.id).toBe("offline-row");
    expect(file.entries[0]?.outcome).toBe("identified");
    expect(file.entries[0]?.scanId).toBe("scan-1");
    expect(file.entries[0]?.queueId).toBe("queue-9");
    expect(file.entries[0]?.scanNo).toBe(1);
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
    const config = readRepoFile("apps/mobile/app.config.ts");
    const queue = readRepoFile("apps/mobile/lib/scan-queue.ts");

    expect(lib).toContain('from "expo-file-system"');
    expect(lib).toContain("SCAN_QA_LOG_FILE_NAME");
    expect(lib).toContain("Share.share");
    expect(lib).toContain("Clipboard.setStringAsync");
    expect(lib).toContain("extraString(\"gitSha\")");
    expect(lib).toContain("apiUrl()");
    expect(lib).toContain("entry.verdict === \"correct\" || entry.verdict === \"wrong\"");
    expect(lib).not.toMatch(/requireNativeModule|cardflow-live-video|CardFlowLiveVideo/);

    expect(capture).toContain("recordScanQaFromScan");
    expect(capture).toContain("scanPictureSize");
    expect(capture).toContain("ANDROID_SCAN_CAMERA_RATIO");
    expect(capture).toContain("EXPO_GO_CAPTURE_TWEAKS");
    expect(capture).toContain("useIsFocused");
    expect(capture).not.toMatch(/skipProcessing\s*:/);
    expect(capture).toContain('from "expo-camera"');
    expect(capture).not.toMatch(/cardflow-live-video|CardFlowLiveVideo|requireNativeModule/);
    expect(capture).toContain("queueId: queuedId");

    expect(confirm).toContain("ScanQaScoreBar");
    expect(confirm).toContain("isScanQaModeEnabled");
    expect(confirm).toContain("recordScanQaVerdict");
    expect(confirm).toContain("findScanQaEntry(data.scan.scanId)");
    expect(confirm).not.toContain("recordScanQaFromScan");

    expect(queue).toContain("queueId: item.id");

    expect(screen).toContain("Export CSV");
    expect(screen).toContain("Export JSON");
    expect(screen).toContain("Clear log");
    expect(screen).toContain("isScanQaModeEnabled(__DEV__)");
    expect(screen).toContain("<Redirect href=\"/(tabs)/collection\" />");

    expect(settings).toContain('router.push("/scan-qa-log")');
    expect(settings).toContain("{__DEV__ ?");
    expect(layout).toMatch(/\{__DEV__ \? <Stack\.Screen name="scan-qa-log"/);
    expect(wipe).toContain("scan_qa_log:");
    expect(config).toContain("gitSha: gitShaForExtra(process.env)");
  });
});
