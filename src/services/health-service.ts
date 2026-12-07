import type { DatabaseSync } from "node:sqlite";
import type { FootingConfig } from "../config.js";
import {
  getCounts,
  getLastRun,
  listEntitiesOrderedByName,
  type LedgerCounts,
} from "../db/repository.js";
import { loadAllowlist, lookupAllowlist } from "../allowlist.js";
import { ENGINE_VERSION } from "../version.js";

export type { LedgerCounts };

export interface Denominators {
  tracked: number;
  listed: number;
  with_treasury_address: number;
  enumeration_complete: boolean;
}

export interface LastRunInfo {
  id: number;
  started_at: string | null;
  finished_at: string | null;
  status: string | null;
  stats: Record<string, unknown> | null;
  entities_total: number;
  entities_ok: number;
  entities_partial: number;
}

export function getHealthCounts(db: DatabaseSync): LedgerCounts {
  return getCounts(db);
}

function parseStats(statsJson: string | null): Record<string, unknown> | null {
  if (statsJson === null || statsJson === "") {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(statsJson);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function unresolvedFromStats(stats: Record<string, unknown> | null): number | null {
  if (stats === null) {
    return null;
  }
  const value = stats["unresolved"];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function getDenominators(
  store: DatabaseSync | undefined,
  config: FootingConfig,
): Denominators {
  if (store === undefined) {
    return {
      tracked: 0,
      listed: 0,
      with_treasury_address: 0,
      enumeration_complete: false,
    };
  }
  const tracked = getCounts(store).entities;
  const lastRun = getLastRun(store);
  const stats = parseStats(lastRun?.stats_json ?? null);
  const unresolved = unresolvedFromStats(stats);
  const listed = unresolved === null ? tracked : tracked + unresolved;
  let allowlisted = 0;
  try {
    const allowlist = loadAllowlist(config.chain.allowlist);
    const entities = listEntitiesOrderedByName(store);
    for (const row of entities) {
      if (lookupAllowlist(allowlist, row.entity_id) !== undefined) {
        allowlisted += 1;
      }
    }
  } catch {
    allowlisted = 0;
  }
  const enumeration_complete =
    lastRun !== null &&
    lastRun.status === "ok" &&
    unresolved !== null &&
    unresolved === 0;
  return {
    tracked,
    listed,
    with_treasury_address: allowlisted,
    enumeration_complete,
  };
}

export function getLastRunInfo(store: DatabaseSync | undefined): LastRunInfo | null {
  if (store === undefined) {
    return null;
  }
  const row = getLastRun(store);
  if (row === null) {
    return null;
  }
  const stats = parseStats(row.stats_json);
  let entities_total = 0;
  let entities_ok = 0;
  let entities_partial = 0;
  if (stats !== null) {
    const resolved = stats["resolved"];
    const unresolved = stats["unresolved"];
    const verdicts = stats["verdicts"];
    const fetchErrors = stats["fetchErrors"];
    const r = typeof resolved === "number" && Number.isFinite(resolved) ? resolved : 0;
    const u =
      typeof unresolved === "number" && Number.isFinite(unresolved) ? unresolved : 0;
    const v = typeof verdicts === "number" && Number.isFinite(verdicts) ? verdicts : 0;
    const f =
      typeof fetchErrors === "number" && Number.isFinite(fetchErrors) ? fetchErrors : 0;
    entities_total = r + u;
    entities_ok = v;
    entities_partial = f;
  }
  return {
    id: row.id,
    started_at: row.started_at,
    finished_at: row.finished_at,
    status: row.status,
    stats,
    entities_total,
    entities_ok,
    entities_partial,
  };
}

export function getHealth(
  store: DatabaseSync | undefined,
  config: FootingConfig,
): {
  status: string;
  engine_version: string;
  thresholds: FootingConfig["rules"];
  warnings: string[];
  counts: LedgerCounts;
  denominators: Denominators;
  last_run: LastRunInfo | null;
} {
  const counts: LedgerCounts =
    store === undefined ? { entities: 0, snapshots: 0, verdicts: 0 } : getCounts(store);
  const denominators = getDenominators(store, config);
  const last_run = getLastRunInfo(store);
  let status = "degraded";
  let warnings: string[] = ["no_runs_yet"];
  if (store !== undefined && last_run !== null) {
    if (last_run.status === "ok" && denominators.enumeration_complete) {
      status = "ok";
      warnings = [];
    } else {
      status = "degraded";
      warnings = [];
      if (last_run.status !== "ok") {
        warnings.push(`last_run_${last_run.status ?? "unknown"}`);
      }
      if (!denominators.enumeration_complete) {
        warnings.push("enumeration_incomplete");
      }
      if (warnings.length === 0) {
        warnings.push("degraded");
      }
    }
  }
  return {
    status,
    engine_version: ENGINE_VERSION,
    thresholds: config.rules,
    warnings,
    counts,
    denominators,
    last_run,
  };
}
