import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config.js";
import { loadRecordedSnapshots } from "../../src/ingest/recordings.js";

const RECORDED = join(process.cwd(), "fixtures/recorded");
const MANIFEST = join(process.cwd(), "fixtures/manifest.json");
const CONFIG = loadConfig();

const MANIFEST_RAW = readFileSync(MANIFEST, "utf-8");
const MANIFEST_RECORDED_AT = (
  JSON.parse(MANIFEST_RAW) as Record<string, { recorded_at?: unknown }>
)["companies-solana"]?.recorded_at;

// Every manifest read in this codebase is immediately JSON.parsed with no
// caching, so counting parses of the manifest-shaped object counts reads.
// No recorded body carries a top-level "companies-solana" key, which makes
// the filter exact.
function spyOnManifestParses(): { count: () => number; restore: () => void } {
  let count = 0;
  const realParse = JSON.parse;
  const spy = vi.spyOn(JSON, "parse").mockImplementation(((
    ...args: [text: string, reviver?: (key: string, value: unknown) => unknown]
  ): unknown => {
    const parsed =
      args.length > 1
        ? realParse(args[0] as string, args[1])
        : realParse(args[0] as string);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      "companies-solana" in parsed
    ) {
      count += 1;
    }
    return parsed;
  }) as typeof JSON.parse);
  return {
    count: () => count,
    restore: () => spy.mockRestore(),
  };
}

describe("loadRecordedSnapshots manifest reads", () => {
  it("parses the manifest once per call and derives capturedAt from it", async () => {
    const manifest = spyOnManifestParses();
    try {
      const universe = await loadRecordedSnapshots({
        recordedDir: RECORDED,
        manifestPath: MANIFEST,
        config: CONFIG,
      });
      // Two parses total: one inside createFixtureTransport, one hoisted in
      // loadRecordedSnapshots. Eight entities resolve, so any per-entity
      // re-read would push this to 10.
      expect(manifest.count()).toBe(2);
      expect(universe.capturedAt).toBe(MANIFEST_RECORDED_AT);
      expect(universe.evaluated).toHaveLength(8);
      // The committed manifest marks nothing cap_limited and no trail pages
      // out, so no snapshot is truncated.
      for (const item of universe.evaluated) {
        expect(item.snapshot.truncated).toBe(false);
      }
    } finally {
      manifest.restore();
    }
  });

  it("routes a synthetic cap_limited entry to that entity only, still with one read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "footing-manifest-"));
    try {
      const edited = JSON.parse(MANIFEST_RAW) as Record<
        string,
        Record<string, unknown>
      >;
      const key = "history-companies-forward-industries-p1";
      edited[key] = { ...edited[key], cap_limited: true };
      const synthetic = join(dir, "manifest.json");
      writeFileSync(synthetic, JSON.stringify(edited));
      const manifest = spyOnManifestParses();
      try {
        const universe = await loadRecordedSnapshots({
          recordedDir: RECORDED,
          manifestPath: synthetic,
          config: CONFIG,
        });
        expect(manifest.count()).toBe(2);
        expect(universe.capturedAt).toBe(MANIFEST_RECORDED_AT);
        const truncatedByEntity = new Map(
          universe.evaluated.map((item) => [
            item.listing.entityId,
            item.snapshot.truncated,
          ]),
        );
        expect(truncatedByEntity.get("forward-industries")).toBe(true);
        for (const [entityId, truncated] of truncatedByEntity) {
          if (entityId !== "forward-industries") {
            expect(truncated).toBe(false);
          }
        }
      } finally {
        manifest.restore();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
