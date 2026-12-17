import { describe, expect, it } from "vitest";
import { listingDraftStatusLabel } from "./listing-draft";
import { metroDevApiUrl, resolveClientApiUrl } from "./client-api-url";

const LOOPBACK = "http://127.0.0.1:3001";
const CONFIGURED = "https://api.cardflow.example";

describe("resolveClientApiUrl", () => {
  it("honors the configured URL on web and keeps loopback for a dev simulator", () => {
    expect(
      resolveClientApiUrl({
        configured: CONFIGURED,
        platform: "web",
        isDev: true,
        isPhysical: false,
        defaultUrl: LOOPBACK,
      }),
    ).toBe(CONFIGURED);
    expect(
      resolveClientApiUrl({
        configured: "http://192.168.1.8:3001",
        platform: "ios",
        isDev: true,
        isPhysical: false,
        defaultUrl: LOOPBACK,
      }),
    ).toBe(LOOPBACK);
    expect(
      resolveClientApiUrl({
        configured: CONFIGURED,
        platform: "ios",
        isDev: false,
        isPhysical: false,
        defaultUrl: LOOPBACK,
      }),
    ).toBe(CONFIGURED);
    expect(
      resolveClientApiUrl({
        configured: "http://192.168.1.8:3001",
        platform: "ios",
        isDev: true,
        isPhysical: true,
        defaultUrl: LOOPBACK,
        allowMetroDevApi: true,
      }),
    ).toBe("http://192.168.1.8:8081");
  });

  it("never silently uses Metro's LAN host unless allowMetroDevApi is set", () => {
    expect(metroDevApiUrl("192.168.1.8:8081")).toBe("http://192.168.1.8:8081");
    expect(metroDevApiUrl("exp://192.168.1.8:8081")).toBe("http://192.168.1.8:8081");
    expect(metroDevApiUrl("127.0.0.1:8081")).toBeNull();
    expect(
      resolveClientApiUrl({
        configured: null,
        platform: "android",
        isDev: true,
        isPhysical: true,
        defaultUrl: "http://10.0.2.2:3001",
        metroHost: "192.168.1.8:8081",
      }),
    ).toBe("http://10.0.2.2:3001");
    expect(
      resolveClientApiUrl({
        configured: null,
        platform: "android",
        isDev: true,
        isPhysical: true,
        defaultUrl: "http://10.0.2.2:3001",
        metroHost: "192.168.1.8:8081",
        allowMetroDevApi: true,
      }),
    ).toBe("http://192.168.1.8:8081");
    expect(
      resolveClientApiUrl({
        configured: CONFIGURED,
        platform: "android",
        isDev: true,
        isPhysical: true,
        defaultUrl: "http://10.0.2.2:3001",
        metroHost: "192.168.1.8:8081",
      }),
    ).toBe(CONFIGURED);
    expect(
      resolveClientApiUrl({
        configured: "http://192.168.1.8:3001",
        platform: "android",
        isDev: true,
        isPhysical: true,
        defaultUrl: "http://10.0.2.2:3001",
        metroHost: "192.168.1.8:8081",
      }),
    ).toBe("http://192.168.1.8:3001");
    expect(
      resolveClientApiUrl({
        configured: "http://192.168.1.8:3001",
        platform: "android",
        isDev: true,
        isPhysical: true,
        defaultUrl: "http://10.0.2.2:3001",
        metroHost: "192.168.1.8:8081",
        allowMetroDevApi: true,
      }),
    ).toBe("http://192.168.1.8:8081");
  });
});

describe("listingDraftStatusLabel", () => {
  it("does not show the raw ready_for_review state", () => {
    expect(listingDraftStatusLabel("ready_for_review")).toBe("Ready for review");
    expect(listingDraftStatusLabel("draft")).toBe("Draft");
    expect(listingDraftStatusLabel("ready_for_review")).not.toBe("ready_for_review");
  });
});
