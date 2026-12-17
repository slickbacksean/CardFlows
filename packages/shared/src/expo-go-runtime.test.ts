import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  LIVESTREAM_SCANNER_UNAVAILABLE_DETAIL,
  LIVESTREAM_SCANNER_UNAVAILABLE_MESSAGE,
} from "./live-video-identity";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const mobileRoot = path.join(repoRoot, "apps/mobile");

function readRepoFile(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function walkSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "ios" || name === "android") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      walkSourceFiles(full, acc);
      continue;
    }
    if (/\.(ts|tsx|js|jsx)$/.test(name)) acc.push(full);
  }
  return acc;
}

const FORBIDDEN_IMPORT =
  /from\s+["']expo-sensors["']|from\s+["']@capacitor\/|from\s+["']@capgo\/|require\(\s*["']expo-sensors["']\s*\)/;

describe("Expo Go runtime guards", () => {
  it("feature-detects cardflow-live-video instead of throwing at import time", () => {
    const nativeJs = readRepoFile("apps/mobile/lib/live-video-native.ts");
    const moduleEntry = readRepoFile("apps/mobile/modules/cardflow-live-video/index.ts");
    const runtimeHost = readRepoFile("apps/mobile/lib/runtime-host.ts");
    const liveIdentify = readRepoFile("apps/mobile/lib/live-identify.ts");
    const scanTab = readRepoFile("apps/mobile/app/(tabs)/scan-tab.tsx");
    const overlay = readRepoFile("apps/mobile/components/ui/screener-overlay.tsx");

    expect(runtimeHost).toContain("executionEnvironment");
    expect(runtimeHost).toContain("storeClient");
    expect(runtimeHost).toContain("appOwnership");
    expect(nativeJs).toContain("requireOptionalNativeModule");
    expect(nativeJs).toContain('requireOptionalNativeModule<T>(name)');
    expect(nativeJs).toContain("isExpoGoRuntime");
    expect(nativeJs).toContain("CardFlowLiveVideo");
    expect(nativeJs).toContain("EXPO_GO_OPTIONAL_NATIVE_MODULES");
    expect(nativeJs).not.toMatch(/requireNativeModule\s*[<(]/);
    expect(moduleEntry).not.toMatch(/requireNativeModule\s*[<(]/);
    expect(moduleEntry).toContain("CARD_FLOW_LIVE_VIDEO_MODULE");
    expect(liveIdentify).toContain("if (!isLiveVideoNativeAvailable())");
    expect(scanTab).toContain("isLiveVideoNativeAvailable");
    expect(scanTab).toContain("unavailableBanner");
    expect(scanTab).toContain("LIVESTREAM_SCANNER_UNAVAILABLE_MESSAGE");
    expect(scanTab).toContain("LIVESTREAM_SCANNER_UNAVAILABLE_DETAIL");
    expect(overlay).toContain("LIVESTREAM_SCANNER_UNAVAILABLE_DETAIL");
    expect(LIVESTREAM_SCANNER_UNAVAILABLE_MESSAGE).toBe(
      "Live card scanning needs a development build.",
    );
    expect(LIVESTREAM_SCANNER_UNAVAILABLE_DETAIL).toBe(
      "Native livestream frame capture is off. The live page still loads.",
    );
  });

  it("keeps Capture on expo-camera and a FileSystem QA log in Expo Go", () => {
    const capture = readRepoFile("apps/mobile/app/capture.tsx");
    const qaLog = readRepoFile("apps/mobile/lib/scan-qa-log.ts");
    const api = readRepoFile("apps/mobile/lib/api.ts");
    expect(capture).toContain('from "expo-camera"');
    expect(capture).toContain("CameraView");
    expect(capture).toContain("useCameraPermissions");
    expect(capture).toContain("scanPictureSize");
    expect(capture).toContain("ANDROID_SCAN_CAMERA_RATIO");
    expect(capture).toContain("EXPO_GO_CAPTURE_TWEAKS");
    expect(capture).not.toMatch(/skipProcessing\s*:/);
    expect(capture).not.toMatch(/cardflow-live-video|CardFlowLiveVideo|requireNativeModule/);
    expect(qaLog).toContain('from "expo-file-system"');
    expect(qaLog).toContain("Share.share");
    expect(qaLog).not.toMatch(/requireNativeModule|cardflow-live-video/);
    expect(api).toContain("metroHost");
    expect(api).toContain("hostUri");
    expect(api).toContain("allowMetroDevApi");
    expect(api).toContain("EXPO_PUBLIC_DEV_API_VIA_METRO");
  });

  it("keeps grading on Expo Go camera modules and forbids removed native packages", () => {
    const finder = readRepoFile("apps/mobile/components/ui/grade-card-finder.tsx");
    const flow = readRepoFile("apps/mobile/components/ui/photo-grade-flow.tsx");
    const photos = readRepoFile("apps/mobile/lib/grade-photos.ts");
    const session = readRepoFile("apps/mobile/lib/grade-flow-session.ts");
    const mobilePackage = readRepoFile("apps/mobile/package.json");
    const rootPackage = readRepoFile("package.json");

    expect(finder).toContain('from "expo-camera"');
    expect(finder).toContain("CameraView");
    expect(finder).not.toMatch(/cardflow-live-video|CardFlowLiveVideo|expo-sensors/);
    // The tilt guide reaches expo-sensors only through the feature-detected loader.
    expect(finder).toContain('from "@/lib/device-level"');
    expect(flow).toContain("GradeCardFinder");
    expect(flow).not.toMatch(/cardflow-live-video|expo-sensors|@capacitor|@capgo/);
    expect(photos).toContain('from "expo-image-picker"');
    expect(photos).toContain('from "expo-image-manipulator"');
    expect(photos).not.toMatch(/expo-sensors|@capacitor|@capgo/);
    expect(session).toContain("createGradeFlowSession");
    expect(session).not.toMatch(/expo-sensors|@capacitor|@capgo|cardflow-live-video/);
    expect(flow).toContain("gradeFlowSession");
    expect(flow).toContain("GRADE_FLOW_RETRY_LABEL");
    // expo-sensors is listed for the motionPermission plugin (and PR 39 DeviceMotion).
    // JS must not import it at top level so Expo Go still loads when the native
    // module is missing. PR 39 reaches it only through lib/device-level.ts.
    expect(mobilePackage).toContain("expo-sensors");
    expect(mobilePackage).toContain("expo-image-manipulator");
    expect(mobilePackage).not.toMatch(/@capacitor|@capgo/);
    expect(rootPackage).not.toMatch(/expo-sensors|@capacitor\/|@capgo\//);

    const sentry = readRepoFile("apps/mobile/lib/sentry.ts");
    const layout = readRepoFile("apps/mobile/app/_layout.tsx");
    expect(layout).toContain("initMobileSentry");
    expect(sentry).toContain("EXPO_PUBLIC_SENTRY_DSN");
    expect(sentry).not.toMatch(/from\s+["']@sentry\/react-native["']/);
    expect(sentry).toContain('require("@sentry/react-native")');
    expect(sentry).toContain("enableNative: native");
    expect(sentry).toContain("replaysSessionSampleRate: 0");
    expect(sentry).toContain("attachScreenshot: false");

    const sources = walkSourceFiles(path.join(mobileRoot, "app"))
      .concat(walkSourceFiles(path.join(mobileRoot, "components")))
      .concat(walkSourceFiles(path.join(mobileRoot, "lib")));
    expect(sources.length).toBeGreaterThan(20);
    const deviceLevel = readRepoFile("apps/mobile/lib/device-level.ts");
    expect(finder).toContain('from "@/lib/device-level"');
    expect(deviceLevel).not.toMatch(/from\s+["']expo-sensors["']\s*;/);
    expect(deviceLevel).toMatch(
      /requireOptionalNativeModule\("ExponentDeviceMotion"\)[\s\S]*require\("expo-sensors"\)/,
    );
    for (const file of sources) {
      if (file.endsWith(path.join("lib", "device-level.ts"))) continue;
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(FORBIDDEN_IMPORT);
    }
  });
});
