import { readFileSync } from "node:fs";
import { fixedClock } from "../clock.js";
import type { FootingConfig } from "../config.js";
import { createFixtureTransport } from "../clients/fixture-transport.js";
import { classify } from "../domain/verdict.js";
import type { RuleOutcome, Snapshot, Verdict } from "../domain/types.js";
import { evaluateAllRules } from "../rules/index.js";
import { enumerateListings } from "./enumerate.js";
import type { ResolvedListing, UnresolvedListing } from "./enumerate.js";
import { collectHistoryPages } from "./history.js";
import { createPriceCache } from "./prices.js";
import { buildSnapshot } from "./snapshot.js";

// Raw-recording adapter shared by the seed script and the catalogue: derive
// canonical snapshots from fixtures/recorded/ + fixtures/manifest.json
// through the same ingest normalization the watcher uses, so offline seed
// and catalog output can never drift from live behavior.

// Scenarios with no witness in the committed recordings. They are reported,
// never invented: seed and catalog print them as not present, and no
// synthetic snapshot is ever written to fixtures/scenarios/.
export const MISSING_SCENARIO_NAMES = [
  "clean-chain",
  "zero-history",
  "truncated-trail",
] as const;

export function missingScenariosLine(): string {
  return `coverage: not present in the recordings: ${MISSING_SCENARIO_NAMES.join(", ")}`;
}

export interface EvaluatedSnapshot {
  listing: ResolvedListing;
  snapshot: Snapshot;
  outcomes: RuleOutcome[];
  verdict: Verdict;
}

export interface RecordedUniverse {
  evaluated: EvaluatedSnapshot[];
  unresolved: UnresolvedListing[];
  capturedAt: string;
}

export interface LoadRecordedOptions {
  recordedDir: string;
  manifestPath: string;
  config: FootingConfig;
}

interface ManifestEntry {
  recorded_at?: unknown;
  entity_id?: unknown;
  cap_limited?: unknown;
}

type ManifestEntries = Record<string, ManifestEntry>;

// Single hoisted manifest load for loadRecordedSnapshots: one readFileSync +
// JSON.parse per call, then pure in-memory lookups per entity. The transport
// keeps its own separate load under the fixture-transport: error namespace;
// this stays recordings:-namespaced like the checks it replaces.
function readManifestEntries(manifestPath: string): ManifestEntries {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf-8")) as unknown;
  } catch {
    throw new Error(
      `recordings: manifest at "${manifestPath}" is missing or invalid`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`recordings: manifest at "${manifestPath}" must be an object`);
  }
  const entries = parsed as ManifestEntries;
  if (Object.keys(entries).length === 0) {
    throw new Error(`recordings: manifest at "${manifestPath}" has no entries`);
  }
  return entries;
}

function capturedAtFromEntries(
  entries: ManifestEntries,
  manifestPath: string,
): string {
  const stamp = entries["companies-solana"]?.recorded_at;
  if (typeof stamp !== "string" || Number.isNaN(Date.parse(stamp))) {
    throw new Error(
      `recordings: manifest at "${manifestPath}" has no companies-solana recorded_at`,
    );
  }
  return stamp;
}

function isCapLimited(entries: ManifestEntries, entityId: string): boolean {
  try {
    return Object.values(entries).some(
      (entry) => entry.entity_id === entityId && entry.cap_limited === true,
    );
  } catch {
    return false;
  }
}

// Load the committed recordings, rebuild one canonical snapshot per
// resolved entity with a fixed recording-date clock, and evaluate it. The
// fixed captured_at keeps seed and catalog output deterministic: reruns
// over the same recordings produce identical snapshots and hashes.
export async function loadRecordedSnapshots(
  options: LoadRecordedOptions,
): Promise<RecordedUniverse> {
  const transport = createFixtureTransport({
    recordedDir: options.recordedDir,
    manifestPath: options.manifestPath,
  });
  const enumeration = await enumerateListings(transport);
  if (
    enumeration.resolved.length === 0 &&
    enumeration.unresolved.length === 0
  ) {
    throw new Error(
      `recordings: no listings found under "${options.recordedDir}"`,
    );
  }
  const manifestEntries = readManifestEntries(options.manifestPath);
  const capturedAt = capturedAtFromEntries(manifestEntries, options.manifestPath);
  // Resolve cap-limited flags once, in memory: the per-entity buildSnapshot
  // loop below must not touch the filesystem again.
  const capLimitedByEntity = new Set(
    enumeration.resolved
      .map((listing) => listing.entityId)
      .filter((entityId) => isCapLimited(manifestEntries, entityId)),
  );
  const clock = fixedClock(capturedAt);
  // Offline price cache without a database handle: the snapshot prices map
  // is what gets stored and replayed, so catalog and seed snapshots carry
  // the same prices the watcher would store for the same recordings.
  const priceCache = createPriceCache(null, transport, {
    maxLookups: options.config.ingest.max_price_lookups_per_run,
  });
  const evaluated: EvaluatedSnapshot[] = [];
  for (const listing of enumeration.resolved) {
    const { bodies, errors } = await collectHistoryPages(
      transport,
      listing.entityId,
      options.config.ingest.per_page,
      options.config.ingest.max_pages,
      options.config.coin,
    );
    const snapshot = await buildSnapshot({
      listing,
      coinId: options.config.coin,
      historyBodies: bodies,
      capLimited: capLimitedByEntity.has(listing.entityId),
      perPage: options.config.ingest.per_page,
      maxPages: options.config.ingest.max_pages,
      prices: priceCache,
      clock,
      config: options.config,
      fetchErrors: errors,
    });
    const outcomes = evaluateAllRules(snapshot);
    evaluated.push({
      listing,
      snapshot,
      outcomes,
      verdict: classify(snapshot, outcomes),
    });
  }
  evaluated.sort((a, b) =>
    a.listing.entityId < b.listing.entityId
      ? -1
      : a.listing.entityId > b.listing.entityId
        ? 1
        : 0,
  );
  return {
    evaluated,
    unresolved: enumeration.unresolved,
    capturedAt,
  };
}
