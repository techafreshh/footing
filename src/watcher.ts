import type { DatabaseSync } from "node:sqlite";
import type { Allowlist } from "./allowlist.js";
import { lookupAllowlist } from "./allowlist.js";
import type { SolanaChainReader } from "./clients/solana.js";
import type { Transport } from "./clients/transport.js";
import type { Clock } from "./clock.js";
import type { FootingConfig } from "./config.js";
import { finishRun, insertRun } from "./db/repository.js";
import { enumerateListings } from "./ingest/enumerate.js";
import { collectHistoryPages } from "./ingest/history.js";
import { createPriceCache } from "./ingest/prices.js";
import { buildSnapshot } from "./ingest/snapshot.js";
import { storeSnapshotAndVerdict } from "./services/verdict-service.js";

// Single enumeration pass: enumerate listings, resolve entity ids, page
// each resolved history, fill the price cache, build canonical snapshots,
// and store snapshot+verdict pairs. Unresolved listings are counted and
// never receive a snapshot or verdict. The run row is opened before
// enumeration and finalized with status ok (no page errors), partial (some
// page errors but at least one verdict), or failed (enumeration failed, or
// zero verdicts alongside page errors).

export type WatchStatus = "ok" | "partial" | "failed";

export interface WatchStats {
  resolved: number;
  unresolved: number;
  verdicts: number;
  snapshots: number;
  fetchErrors: number;
  enumeration_complete: boolean;
}

export interface WatchChainOptions {
  allowlist: Allowlist;
  reader?: SolanaChainReader;
}

export interface WatchOnceOptions {
  transport: Transport;
  clock: Clock;
  store: DatabaseSync;
  config: FootingConfig;
  coinId?: string;
  chain?: WatchChainOptions;
}

export interface WatchOnceResult extends WatchStats {
  runId: number;
  status: WatchStatus;
}

export async function watchOnce(
  options: WatchOnceOptions,
): Promise<WatchOnceResult> {
  const { transport, clock, store, config } = options;
  const coinId = options.coinId ?? config.coin;
  const startedAt = clock.now().toISOString();
  const runId = insertRun(store, startedAt);

  const finalize = (status: WatchStatus, stats: WatchStats): WatchOnceResult => {
    finishRun(
      store,
      runId,
      startedAt,
      clock.now().toISOString(),
      status,
      JSON.stringify(stats),
    );
    return { runId, status, ...stats };
  };

  let enumeration;
  try {
    enumeration = await enumerateListings(transport);
  } catch {
    return finalize("failed", {
      resolved: 0,
      unresolved: 0,
      verdicts: 0,
      snapshots: 0,
      fetchErrors: 1,
      enumeration_complete: false,
    });
  }

  const priceCache = createPriceCache(store, transport, {
    maxLookups: config.ingest.max_price_lookups_per_run,
  });

  let verdicts = 0;
  let snapshots = 0;
  let fetchErrors = 0;

  for (const listing of enumeration.resolved) {
    const { bodies: pages, errors } = await collectHistoryPages(
      transport,
      listing.entityId,
      config.ingest.per_page,
      config.ingest.max_pages,
      coinId,
    );
    const chainEntry =
      options.chain === undefined
        ? undefined
        : lookupAllowlist(options.chain.allowlist, listing.entityId);
    if (chainEntry !== undefined && options.chain?.reader === undefined) {
      errors.push({
        scope: "chain",
        message: "chain reader unavailable for allowlisted entity",
      });
    }
    let chainOverride = undefined;
    if (chainEntry !== undefined && options.chain?.reader === undefined) {
      chainOverride = {
        status: "error" as const,
        address: chainEntry.address,
        total_lamports: null,
        slot: null,
      };
    }
    if (chainEntry !== undefined && options.chain?.reader !== undefined) {
      try {
        const observed = await options.chain.reader.readEntity(
          chainEntry.address,
          chainEntry.stake_accounts,
        );
        chainOverride = {
          status: "ok" as const,
          address: chainEntry.address,
          total_lamports: observed.totalLamports,
          slot: observed.slot,
        };
      } catch (err) {
        errors.push({
          scope: "chain",
          message: (err as Error).message,
        });
        chainOverride = {
          status: "error" as const,
          address: chainEntry.address,
          total_lamports: null,
          slot: null,
        };
      }
    }
    fetchErrors += errors.length;
    if (pages.length === 0 && errors.length > 0) {
      continue;
    }
    try {
      const snapshot = await buildSnapshot({
        listing,
        coinId,
        historyBodies: pages,
        capLimited: false,
        perPage: config.ingest.per_page,
        maxPages: config.ingest.max_pages,
        prices: priceCache,
        clock,
        config,
        fetchErrors: errors,
        ...(chainOverride !== undefined ? { chain: chainOverride } : {}),
      });
      storeSnapshotAndVerdict(store, snapshot);
      verdicts += 1;
      snapshots += 1;
    } catch (err) {
      fetchErrors += 1;
      errors.push({
        scope: "snapshot",
        message: (err as Error).message,
      });
    }
  }

  const stats: WatchStats = {
    resolved: enumeration.resolved.length,
    unresolved: enumeration.unresolved.length,
    verdicts,
    snapshots,
    fetchErrors,
    enumeration_complete: true,
  };
  if (verdicts === 0 && fetchErrors > 0) {
    return finalize("failed", stats);
  }
  if (fetchErrors > 0) {
    return finalize("partial", stats);
  }
  return finalize("ok", stats);
}
