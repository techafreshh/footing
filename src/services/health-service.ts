import type { DatabaseSync } from "node:sqlite";
import type { FootingConfig } from "../config.js";
import { getCounts, type LedgerCounts } from "../db/repository.js";
import { ENGINE_VERSION } from "../version.js";

export type { LedgerCounts };

export function getHealthCounts(db: DatabaseSync): LedgerCounts {
  return getCounts(db);
}

export function getHealth(store: DatabaseSync | undefined, config: FootingConfig): {
  status: string;
  engine_version: string;
  thresholds: FootingConfig["rules"];
  warnings: string[];
  counts: LedgerCounts;
} {
  const counts: LedgerCounts =
    store === undefined ? { entities: 0, snapshots: 0, verdicts: 0 } : getCounts(store);
  return {
    status: "degraded",
    engine_version: ENGINE_VERSION,
    thresholds: config.rules,
    warnings: ["no_runs_yet"],
    counts,
  };
}
