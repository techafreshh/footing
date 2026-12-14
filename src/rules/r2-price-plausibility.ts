import { roundRatio, roundUsd } from "../domain/canonical.js";
import type { RuleOutcome, Snapshot } from "../domain/types.js";

const MAX_LIST = 20;

function isUsable(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

export function utcDay(dateUnix: number): string {
  return new Date(dateUnix * 1000).toISOString().slice(0, 10);
}

export function evaluateR2(snapshot: Snapshot): RuleOutcome {
  const txs = snapshot.transactions;
  if (txs.length === 0) {
    return {
      id: "R2",
      result: "not_applicable",
      reason: "no_transactions",
      detail: { rows_evaluated: 0, rows_unevaluable: 0 },
    };
  }
  const nonzero = txs.filter(
    (t) => isUsable(t.signed_delta) && (t.signed_delta as number) !== 0,
  );
  if (nonzero.length === 0) {
    return {
      id: "R2",
      result: "not_applicable",
      reason: "no_nonzero_net_changes",
      detail: { rows_evaluated: 0, rows_unevaluable: 0 },
    };
  }
  const band = snapshot.rule_config.r2_price_band;
  const snapshotCoin = snapshot.entity.coin;
  const breaches: Array<Record<string, unknown>> = [];
  let breachesCount = 0;
  let rowsEvaluated = 0;
  let rowsUnevaluable = 0;
  for (const row of nonzero) {
    const delta = row.signed_delta as number;
    // The price map is keyed by day for the snapshot's own coin. A row for
    // another coin must never be priced against it: count it unevaluable.
    if ((row.coin_id || snapshotCoin) !== snapshotCoin) {
      rowsUnevaluable += 1;
      continue;
    }
    const value = row.transaction_value_usd;
    if (!isUsable(value) || (value as number) <= 0) {
      rowsUnevaluable += 1;
      continue;
    }
    if (!isUsable(row.date_unix)) {
      rowsUnevaluable += 1;
      continue;
    }
    const day = utcDay(row.date_unix);
    const price = snapshot.prices[day];
    if (!isUsable(price) || (price as number) <= 0) {
      rowsUnevaluable += 1;
      continue;
    }
    const v = value as number;
    const p = price as number;
    const implied = v / Math.abs(delta);
    const deviation = Math.abs(implied - p) / p;
    rowsEvaluated += 1;
    if (deviation > band) {
      breachesCount += 1;
      if (breaches.length < MAX_LIST) {
        breaches.push({
          row: row.seq,
          date_unix: row.date_unix,
          day,
          implied_usd: roundUsd(implied),
          market_usd: roundUsd(p),
          deviation_ratio: roundRatio(deviation),
        });
      }
    }
  }
  if (breachesCount > 0) {
    return {
      id: "R2",
      result: "fire",
      reason: "price_band_exceeded",
      detail: {
        breaches,
        breaches_count: breachesCount,
        breaches_truncated: breachesCount > breaches.length,
        rows_evaluated: rowsEvaluated,
        rows_unevaluable: rowsUnevaluable,
      },
    };
  }
  if (rowsUnevaluable > 0) {
    return {
      id: "R2",
      result: "unavailable",
      reason: "price_or_value_missing",
      detail: {
        rows_evaluated: rowsEvaluated,
        rows_unevaluable: rowsUnevaluable,
      },
    };
  }
  return {
    id: "R2",
    result: "pass",
    detail: { rows_evaluated: rowsEvaluated },
  };
}
