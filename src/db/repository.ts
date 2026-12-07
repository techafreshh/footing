import type { DatabaseSync } from "node:sqlite";
import { canonicalize } from "../domain/canonical.js";
import type { Snapshot, SnapshotEntity, Verdict } from "../domain/types.js";

// Insert-only ledger access: every write below is INSERT OR IGNORE and every
// read is SELECT. Stored snapshot and verdict bytes are never rewritten.
export function upsertEntity(db: DatabaseSync, entity: SnapshotEntity): void {
  db.prepare(
    "INSERT OR IGNORE INTO entities(entity_id, name, coin, type) VALUES (?, ?, ?, ?)",
  ).run(entity.id, entity.name, entity.coin, entity.type);
}

export function insertSnapshot(db: DatabaseSync, snapshot: Snapshot, hash: string): void {
  db.prepare(
    "INSERT OR IGNORE INTO snapshots(hash, entity_id, captured_at, inputs_json, rule_config_json) VALUES (?, ?, ?, ?, ?)",
  ).run(
    hash,
    snapshot.entity.id,
    snapshot.captured_at,
    canonicalize(snapshot),
    canonicalize(snapshot.rule_config),
  );
}

export function insertVerdict(
  db: DatabaseSync,
  hash: string,
  entityId: string,
  verdict: Verdict,
  verdictJson: string,
): void {
  db.prepare(
    "INSERT OR IGNORE INTO verdicts(hash, entity_id, verdict, verdict_json) VALUES (?, ?, ?, ?)",
  ).run(hash, entityId, verdict, verdictJson);
}

export function getSnapshotInputs(db: DatabaseSync, hash: string): string | null {
  const row = db
    .prepare("SELECT inputs_json AS inputsJson FROM snapshots WHERE hash = ?")
    .get(hash) as { inputsJson: string } | undefined;
  return row?.inputsJson ?? null;
}

export function getVerdictJson(db: DatabaseSync, hash: string): string | null {
  const row = db
    .prepare("SELECT verdict_json AS verdictJson FROM verdicts WHERE hash = ?")
    .get(hash) as { verdictJson: string } | undefined;
  return row?.verdictJson ?? null;
}

export function getVerdictRow(
  db: DatabaseSync,
  hash: string,
): { verdict: string; verdictJson: string } | null {
  const row = db
    .prepare("SELECT verdict AS verdict, verdict_json AS verdictJson FROM verdicts WHERE hash = ?")
    .get(hash) as { verdict: string; verdictJson: string } | undefined;
  return row ?? null;
}

export interface LedgerCounts {
  entities: number;
  snapshots: number;
  verdicts: number;
}

function countRows(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  return row.n;
}

export function getCounts(db: DatabaseSync): LedgerCounts {
  return {
    entities: countRows(db, "entities"),
    snapshots: countRows(db, "snapshots"),
    verdicts: countRows(db, "verdicts"),
  };
}

// Watcher run accounting. The runs table is operational state (started and
// finished by the same pass), not ledger content: insertRun opens the row
// and finishRun rewrites that same row by id with INSERT OR REPLACE. The
// immutable ledger tables above stay INSERT OR IGNORE plus SELECT only.
export function insertRun(db: DatabaseSync, startedAt: string): number {
  const result = db
    .prepare("INSERT INTO runs(started_at, status) VALUES (?, ?)")
    .run(startedAt, "running");
  return Number(result.lastInsertRowid);
}

export function finishRun(
  db: DatabaseSync,
  id: number,
  startedAt: string,
  finishedAt: string,
  status: string,
  statsJson: string,
): void {
  db.prepare(
    "INSERT OR REPLACE INTO runs(id, started_at, finished_at, status, stats_json) VALUES (?, ?, ?, ?, ?)",
  ).run(id, startedAt, finishedAt, status, statsJson);
}

export function countRuns(db: DatabaseSync): number {
  return countRows(db, "runs");
}

export function countSnapshots(db: DatabaseSync): number {
  return countRows(db, "snapshots");
}

// Observed (coin_id, UTC-day) prices. First write wins; misses are never
// stored, so a stored row is always an observed market price.
export function upsertPrice(
  db: DatabaseSync,
  coinId: string,
  day: string,
  priceUsd: number,
): void {
  db.prepare(
    "INSERT OR IGNORE INTO prices(coin_id, day, price_usd) VALUES (?, ?, ?)",
  ).run(coinId, day, priceUsd);
}

export function getPrice(
  db: DatabaseSync,
  coinId: string,
  day: string,
): number | null {
  const row = db
    .prepare("SELECT price_usd AS priceUsd FROM prices WHERE coin_id = ? AND day = ?")
    .get(coinId, day) as { priceUsd: number } | undefined;
  return row?.priceUsd ?? null;
}
