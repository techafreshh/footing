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
