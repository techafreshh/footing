import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The ingest/watcher/seed path is offline by construction: the only module
// allowed to touch the network is the live CoinGecko client, and no ingest
// module may hardcode the live host. This fails loudly if network access
// creeps back into the offline path.
const LIVE_HOST = "pro-api.coingecko.com"; // LIVE_HOST_DOC: declared mock-host constant, mirroring probe-record.test.ts

const GUARDED = [
  "src/ingest/normalize.ts",
  "src/ingest/enumerate.ts",
  "src/ingest/prices.ts",
  "src/ingest/snapshot.ts",
  "src/ingest/history.ts",
  "src/ingest/recordings.ts",
  "src/watcher.ts",
  "src/cli.ts",
  "src/clients/fixture-transport.ts",
  "scripts/seed-fixture-db.ts",
  "scripts/catalog-fixtures.ts",
];

describe("offline network guard", () => {
  for (const file of GUARDED) {
    it(`${file} has no live host string and no network calls`, () => {
      const source = readFileSync(join(process.cwd(), file), "utf-8");
      expect(source).not.toContain(LIVE_HOST);
      expect(source).not.toContain("fetch(");
    });
  }

  it("the live client keeps header-only key handling and redaction", () => {
    const source = readFileSync(
      join(process.cwd(), "src/clients/coingecko.ts"),
      "utf-8",
    );
    expect(source).toContain("x-cg-pro-api-key");
    expect(source).toContain("redactUrl(");
    // The key travels only as a request header, never in a query string.
    expect(source).not.toMatch(/searchParams\.set\([^)]*[Kk]ey/);
  });
});
