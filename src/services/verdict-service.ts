import type { DatabaseSync } from "node:sqlite";
import {
  getLatestVerdictForEntity as getLatestRow,
  getSnapshotInputs,
  getVerdictJson,
  insertSnapshot,
  insertVerdict,
  upsertEntity,
} from "../db/repository.js";
import { canonicalHash, canonicalize } from "../domain/canonical.js";
import { assembleVerdict } from "../domain/verdict.js";
import type { Snapshot } from "../domain/types.js";
import { evaluateAllRules } from "../rules/index.js";

export class ReplayMismatchError extends Error {
  readonly code = "replay_mismatch" as const;

  constructor(hash: string) {
    super(`replay_mismatch: stored verdict for '${hash}' differs from recomputation`);
    this.name = "ReplayMismatchError";
  }
}

export class UnknownVerdictError extends Error {
  readonly code = "unknown_hash" as const;

  constructor(hash: string) {
    super(`unknown_hash: no stored verdict for '${hash}'`);
    this.name = "UnknownVerdictError";
  }
}

export function storeSnapshotAndVerdict(
  db: DatabaseSync,
  snapshot: Snapshot,
): { hash: string; verdictJson: string } {
  const hash = canonicalHash(snapshot);
  const rules = evaluateAllRules(snapshot);
  const assembled = assembleVerdict(snapshot, rules);
  const verdictJson = canonicalize(assembled);
  upsertEntity(db, snapshot.entity);
  insertSnapshot(db, snapshot, hash);
  insertVerdict(db, hash, snapshot.entity.id, assembled.verdict, verdictJson);
  return { hash, verdictJson };
}

export function replayVerdict(db: DatabaseSync, hash: string): string {
  const inputs = getSnapshotInputs(db, hash);
  const stored = getVerdictJson(db, hash);
  if (inputs === null || stored === null) {
    throw new UnknownVerdictError(hash);
  }
  const snapshot = JSON.parse(inputs) as Snapshot;
  const fresh = canonicalize(assembleVerdict(snapshot, evaluateAllRules(snapshot)));
  if (fresh !== stored) {
    throw new ReplayMismatchError(hash);
  }
  return fresh;
}

export function getLatestVerdictForEntity(
  db: DatabaseSync,
  entityId: string,
): { hash: string; verdictJson: string } | null {
  const row = getLatestRow(db, entityId);
  if (row === null) {
    return null;
  }
  return { hash: row.hash, verdictJson: row.verdictJson };
}
