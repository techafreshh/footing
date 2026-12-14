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
    // Post coin-filter finding: 4 anomalous (R1/R2/R3 fires on the SOL
    // trail) and 4 unverifiable (single-SOL-row or unevaluable input).
    const byEntity = new Map(stored.map((s) => [s.entityId, s]));
    const anomalous = ["bitgo-holdings", "defi-dev", "forward-industries", "galaxy-digital-holdings-ltd"];
    const unverifiable = ["defi-technologies", "devvstream", "digitalx", "exodus-movement"];
    for (const id of anomalous) {
      expect(byEntity.get(id)?.verdict).toBe("anomalous");
    }
    for (const id of unverifiable) {
      expect(byEntity.get(id)?.verdict).toBe("unverifiable");
    }
    // R1 fires only on the two entities whose SOL chain actually breaks;
    // every other SOL trail chains cleanly or is a single row.
    const r1Fired = ["defi-dev", "forward-industries"];
    for (const item of stored) {
      const snapshot = item.inputs as unknown as Parameters<
        typeof classify
      >[0];
      const outcomes = evaluateAllRules(snapshot);
      expect(classify(snapshot, outcomes)).toBe(item.verdict);
      const r1 = outcomes.find((o) => o.id === "R1");
      if (r1Fired.includes(item.entityId)) {
        expect(r1?.result).toBe("fire");
      } else if (
        item.entityId === "bitgo-holdings" ||
        item.entityId === "devvstream"
      ) {
        // One SOL row each: nothing to chain.
        expect(r1?.result).toBe("not_applicable");
      } else {
        expect(r1?.result).toBe("pass");
      }
      // Identical inputs hash identically: reruns never duplicate rows.
      expect(item.hash).toBe(canonicalHash(item.inputs));
      const txs = snapshot.transactions;
      expect(txs.length).toBeGreaterThan(0);
      for (const tx of txs) {
        expect(tx.coin_id).toBe("solana");
        expect(tx.transaction_value_usd).not.toBe(0);
        expect(tx.average_entry_value_usd).not.toBe(0);
      }
    }
    // The 4 recorded SOL sells stay negative through ingest.
    const negatives = stored.flatMap((item) =>
      (
        item.inputs as unknown as {
          transactions: Array<{ signed_delta: number | null }>;
        }
      ).transactions.filter(
        (t) => typeof t.signed_delta === "number" && t.signed_delta < 0,
      ),
    );
    expect(negatives.length).toBe(4);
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
