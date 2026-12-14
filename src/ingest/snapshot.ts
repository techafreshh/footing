import type { Clock } from "../clock.js";
import type { FootingConfig } from "../config.js";
import type {
  Snapshot,
  SnapshotChain,
  SnapshotFetchError,
} from "../domain/types.js";
import { utcDay } from "../rules/r2-price-plausibility.js";
import { ENGINE_VERSION } from "../version.js";
import type { ResolvedListing } from "./enumerate.js";
import { extractHistoryRows, normalizeTransactions } from "./normalize.js";
import type { RawHistoryRow } from "./normalize.js";
import type { PriceCache } from "./prices.js";

// Canonical snapshot builder shared by the watcher, the seed script, and
// the catalogue adapter. Every caller passes raw history pages through this
// one normalization so ingest can never drift from live behavior.

export interface BuildSnapshotOptions {
  listing: ResolvedListing;
  coinId: string;
  historyBodies: unknown[];
  capLimited: boolean;
  perPage: number;
  maxPages: number;
  prices: PriceCache;
  clock: Clock;
  config: FootingConfig;
  fetchErrors?: SnapshotFetchError[];
  chain?: SnapshotChain;
}

export async function buildSnapshot(
  options: BuildSnapshotOptions,
): Promise<Snapshot> {
  const pageSizes: number[] = [];
  const rawRows: RawHistoryRow[] = [];
  for (const body of options.historyBodies) {
    const rows = extractHistoryRows(body);
    pageSizes.push(rows.length);
    rawRows.push(...rows);
  }
  const transactions = normalizeTransactions(rawRows, options.coinId);

  const seenDays = new Set<string>();
  const prices: Record<string, number> = {};
  for (const tx of transactions) {
    if (!Number.isFinite(tx.date_unix)) {
      continue;
    }
    const day = utcDay(tx.date_unix);
    if (seenDays.has(day)) {
      continue;
    }
    seenDays.add(day);
    const price = await options.prices.getPrice(options.coinId, tx.date_unix);
    if (price !== null) {
      prices[day] = price;
    }
  }

  const lastSize = pageSizes.length > 0 ? pageSizes[pageSizes.length - 1] : 0;
  const pagedOut =
    options.historyBodies.length >= options.maxPages &&
    (lastSize as number) >= options.perPage;
  const truncated = options.capLimited || pagedOut;

  return {
    entity: {
      id: options.listing.entityId,
      name: options.listing.name,
      coin: options.coinId,
      type: options.listing.kind,
    },
    captured_at: options.clock.now().toISOString(),
    truncated,
    transactions,
    prices,
    chain: options.chain ?? {
      status: "no_address",
      address: null,
      total_lamports: null,
      slot: null,
    },
    holdings: options.listing.holdings,
    rule_config: {
      r1_balance_tolerance: options.config.rules.r1_balance_tolerance,
      r2_price_band: options.config.rules.r2_price_band,
      r3_cost_basis_tolerance: options.config.rules.r3_cost_basis_tolerance,
      r3_cost_basis_floor_usd: options.config.rules.r3_cost_basis_floor_usd,
      r5_chain_tolerance_sol: options.config.rules.r5_chain_tolerance_sol,
      freshness_days: options.config.rules.freshness_days,
    },
    fetch: { errors: options.fetchErrors ?? [] },
    schema_version: "1",
    engine_version: ENGINE_VERSION,
  };
}
