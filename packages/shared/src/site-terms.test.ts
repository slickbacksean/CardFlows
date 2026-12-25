import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { termsHtml } from "./site-terms";
import { PRIVACY_URL, SUPPORT_URL, TERMS_SECTIONS, TERMS_URL } from "./terms";
import { PREMIUM_LEGAL_URLS } from "./premium";
import { NON_AFFILIATION_DISCLAIMER } from "./legal-copy";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel: string) => readFileSync(path.join(REPO, rel), "utf8");

describe("pokesniper.app static site", () => {
  it("site/terms/index.html matches the in-app Terms (run `pnpm site:build` after edits)", () => {
    expect(read("site/terms/index.html")).toBe(termsHtml());
    for (const s of TERMS_SECTIONS) expect(termsHtml()).toContain(s.heading);
  });
  it("legal URLs point at the published pages", () => {
    expect(TERMS_URL).toBe("https://pokesniper.app/terms");
    expect(PRIVACY_URL).toBe("https://pokesniper.app/privacy");
    expect(SUPPORT_URL).toBe("https://pokesniper.app/support");
    expect(PREMIUM_LEGAL_URLS).toEqual({ terms: TERMS_URL, privacy: PRIVACY_URL });
  });
  it("has every required page and the CNAME", () => {
    for (const f of ["index.html", "404.html", "privacy/index.html", "support/index.html", "delete-account/index.html", "style.css"]) {
      expect(read(`site/${f}`).length).toBeGreaterThan(100);
    }
    expect(read("site/CNAME").trim()).toBe("pokesniper.app");
  });
  it("legal footers and store listing copy carry the Play Store disclaimer", () => {
    const pages = [
      "index.html",
      "404.html",
      "privacy/index.html",
      "support/index.html",
      "delete-account/index.html",
      "terms/index.html",
    ];
    for (const f of pages) {
      expect(read(`site/${f}`)).toContain(NON_AFFILIATION_DISCLAIMER);
    }
    const listing = JSON.parse(read("apps/mobile/store/metadata.json")) as {
      apple: { name: string; subtitle: string; description: string };
      google: { title: string; shortDescription: string; fullDescription: string };
    };
    const titleFields = [
      listing.apple.name,
      listing.apple.subtitle,
      listing.google.title,
      listing.google.shortDescription,
    ];
    for (const field of titleFields) {
      expect(field).not.toMatch(/Pokémon|Pokemon|Nintendo|GAME FREAK|Game Freak|Creatures Inc/i);
    }
    expect(listing.apple.description).toContain(NON_AFFILIATION_DISCLAIMER);
    expect(listing.google.fullDescription).toContain(NON_AFFILIATION_DISCLAIMER);
    expect(read("docs/STORE_LISTING.md")).toContain(NON_AFFILIATION_DISCLAIMER);
  });
  it("site copy follows the estimate rules", () => {
    for (const f of ["index.html", "privacy/index.html", "support/index.html", "delete-account/index.html"]) {
      const text = read(`site/${f}`).replace(/<[^>]+>/g, " ");
      expect(text).not.toMatch(/\b(PSA|BGS|CGC)\b/);
      expect(text).not.toMatch(/\bprofit\b/i);
      const ai = text.match(/\bAI\b/g) ?? [];
      if (ai.length) expect(f).toBe("privacy/index.html");
    }
  });
});
