import type { DatabaseSync } from "node:sqlite";
import {
  getEntityById,
  getLatestVerdictForEntity as getLatestRow,
  listEntitiesOrderedByName,
} from "../db/repository.js";

export interface EntitySnapshotRef {
  hash: string;
  captured_at: string;
}

export interface EntitySummary {
  id: string;
  name: string;
  type: string;
  latest_verdict: string | null;
  snapshot: EntitySnapshotRef | null;
}

export class UnknownEntityError extends Error {
  readonly code = "unknown_entity" as const;

  constructor(entityId: string) {
    super(`unknown_entity: no entity '${entityId}'`);
    this.name = "UnknownEntityError";
  }
}

export class NoVerdictError extends Error {
  readonly code = "no_verdict" as const;

  constructor(entityId: string) {
    super(`no_verdict: no stored verdict for entity '${entityId}'`);
    this.name = "NoVerdictError";
  }
}

export function listEntitiesWithVerdicts(db: DatabaseSync): EntitySummary[] {
  const entities = listEntitiesOrderedByName(db);
  return entities.map((row) => {
    const latest = getLatestRow(db, row.entity_id);
    if (latest === null) {
      return {
        id: row.entity_id,
        name: row.name,
        type: row.type,
        latest_verdict: null,
        snapshot: null,
      };
    }
    return {
      id: row.entity_id,
      name: row.name,
      type: row.type,
      latest_verdict: latest.verdict,
      snapshot: { hash: latest.hash, captured_at: latest.capturedAt },
    };
  });
}

export function getLatestVerdictByEntity(
  db: DatabaseSync,
  entityId: string,
): { hash: string; verdictJson: string } {
  const entity = getEntityById(db, entityId);
  if (entity === null) {
    throw new UnknownEntityError(entityId);
  }
  const latest = getLatestRow(db, entityId);
  if (latest === null) {
    throw new NoVerdictError(entityId);
  }
  return { hash: latest.hash, verdictJson: latest.verdictJson };
}
