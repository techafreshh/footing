import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createFixtureTransport } from "../../src/clients/fixture-transport.js";
import { fixedClock } from "../../src/clock.js";
import { loadConfig } from "../../src/config.js";
import {
  closeDatabase,
  openDatabase,
} from "../../src/db/database.js";
import { countRuns, countSnapshots } from "../../src/db/repository.js";
import { canonicalHash } from "../../src/domain/canonical.js";
import { classify } from "../../src/domain/verdict.js";
import { evaluateAllRules } from "../../src/rules/index.js";
import { watchOnce } from "../../src/watcher.js";

const RECORDED = join(process.cwd(), "fixtures/recorded");
const MANIFEST = join(process.cwd(), "fixtures/manifest.json");
const CLOCK_ISO = "2026-12-07T19:02:21.000Z";

const openDbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    try {
      closeDatabase(db);
    } catch {
      // Best effort cleanup between cases.
    }
  }
});

function freshDb(): DatabaseSync {
  const path = join(
    mkdtempSync(join(tmpdir(), "footing-watcher-")),
    "test.sqlite",
  );
  const db = openDatabase(path);
  openDbs.push(db);
  return db;
}

function storedSnapshots(db: DatabaseSync): Array<{
  hash: string;
  entityId: string;
  inputs: Record<string, unknown>;
  verdict: string;
}> {
  const rows = db
    .prepare(
      "SELECT s.hash AS hash, s.entity_id AS entityId, s.inputs_json AS inputsJson, " +
        "v.verdict AS verdict FROM snapshots s " +
        "JOIN verdicts v ON v.hash = s.hash ORDER BY s.entity_id",
    )
    .all() as Array<{
    hash: string;
    entityId: string;
    inputsJson: string;
    verdict: string;
  }>;
  return rows.map((r) => ({
    hash: r.hash,
    entityId: r.entityId,
    inputs: JSON.parse(r.inputsJson) as Record<string, unknown>,
    verdict: r.verdict,
  }));
}

describe("watchOnce with the fixture transport", () => {
  it("is idempotent across two frozen-clock runs and stores the Phase 0 finding", async () => {
    const config = loadConfig();
    const transport = () =>
      createFixtureTransport({ recordedDir: RECORDED, manifestPath: MANIFEST });
    const db = freshDb();

    const first = await watchOnce({
      transport: transport(),
      clock: fixedClock(CLOCK_ISO),
      store: db,
      config,
    });
    expect(first.status).toBe("ok");
    expect(first.resolved).toBe(8);
    expect(first.unresolved).toBe(16);
    expect(first.verdicts).toBe(8);
    const snapshotsAfterFirst = countSnapshots(db);

    const second = await watchOnce({
      transport: transport(),
      clock: fixedClock(CLOCK_ISO),
      store: db,
      config,
    });
    expect(second.status).toBe("ok");
    expect(countRuns(db)).toBe(2);
    expect(countSnapshots(db)).toBe(snapshotsAfterFirst);
    expect(snapshotsAfterFirst).toBe(8);

    const stored = storedSnapshots(db);
    expect(stored).toHaveLength(8);
    for (const item of stored) {
      // Every resolved snapshot is anomalous with R1 fired: the product finding.
      expect(item.verdict).toBe("anomalous");
      const snapshot = item.inputs as unknown as Parameters<
        typeof classify
      >[0];
      const outcomes = evaluateAllRules(snapshot);
      expect(classify(snapshot, outcomes)).toBe("anomalous");
      expect(outcomes.find((o) => o.id === "R1")?.result).toBe("fire");
      // Identical inputs hash identically: reruns never duplicate rows.
      expect(item.hash).toBe(canonicalHash(item.inputs));
      const txs = snapshot.transactions;
      expect(txs.length).toBeGreaterThan(0);
      for (const tx of txs) {
        expect(tx.transaction_value_usd).not.toBe(0);
        expect(tx.average_entry_value_usd).not.toBe(0);
      }
    }
    // The 29 recorded sells stay negative through ingest.
    const negatives = stored.flatMap((item) =>
      (
        item.inputs as unknown as {
          transactions: Array<{ signed_delta: number | null }>;
        }
      ).transactions.filter(
        (t) => typeof t.signed_delta === "number" && t.signed_delta < 0,
      ),
    );
    expect(negatives.length).toBe(29);
    // Unresolved listings produce no snapshot or verdict.
    const entityIds = stored.map((s) => s.entityId);
    expect(new Set(entityIds).size).toBe(8);
    expect(entityIds).not.toContain("upexi");
  });

  it("uses the frozen clock for captured_at", async () => {
    const config = loadConfig();
    const db = freshDb();
    await watchOnce({
      transport: createFixtureTransport({
        recordedDir: RECORDED,
        manifestPath: MANIFEST,
      }),
      clock: fixedClock(CLOCK_ISO),
      store: db,
      config,
    });
    const stored = storedSnapshots(db);
    expect(stored.length).toBeGreaterThan(0);
    for (const item of stored) {
      expect(
        (item.inputs as unknown as { captured_at: string }).captured_at,
      ).toBe(CLOCK_ISO);
    }
  });
});
