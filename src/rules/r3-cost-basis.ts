import { roundRatio, roundUsd } from "../domain/canonical.js";
import type { RuleOutcome, Snapshot } from "../domain/types.js";

const MAX_LIST = 20;

function isUsable(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

export function evaluateR3(snapshot: Snapshot): RuleOutcome {
  const txs = snapshot.transactions;
  if (txs.length === 0) {
    return {
      id: "R3",
      result: "not_applicable",
      reason: "unknown_opening_balance",
      detail: { rows_compared: 0 },
    };
  }
  const tolerance = snapshot.rule_config.r3_cost_basis_tolerance;
  const floor = snapshot.rule_config.r3_cost_basis_floor_usd;
  const first = txs[0];
  if (
    !first ||
    !isUsable(first.holding_balance) ||
    !isUsable(first.signed_delta)
  ) {
    return {
      id: "R3",
      result: "not_applicable",
      reason: "unknown_opening_balance",
      detail: { rows_compared: 0 },
    };
  }
  const opening = (first.holding_balance as number) - (first.signed_delta as number);
  if (Math.abs(opening) > snapshot.rule_config.r1_balance_tolerance) {
    return {
      id: "R3",
      result: "not_applicable",
      reason: "unknown_opening_balance",
      detail: { rows_compared: 0, opening_balance: opening },
    };
  }
  // 0 is a real claim per PRD §8.4 (compared with floor tolerance), not a missing
  // sentinel; if a future probe proves otherwise, normalize at ingest, not here.
  const hasClaimed = txs.some(
    (t) => t.average_entry_value_usd != null && isUsable(t.average_entry_value_usd),
  );
  if (!hasClaimed) {
    return {
      id: "R3",
      result: "not_applicable",
      reason: "no_claimed_average_entry",
      detail: { rows_compared: 0 },
    };
  }

  let units = 0;
  let totalCost = 0;
  let costKnown = true;
  const breaches: Array<Record<string, unknown>> = [];
  let breachesCount = 0;
  let rowsCompared = 0;
  let maxDeviationUsd = 0;
  let maxDeviationRatio = 0;

  for (const row of txs) {
    const delta = row.signed_delta;
    const value = row.transaction_value_usd;
    const claimed = row.average_entry_value_usd;
    if (!isUsable(delta)) {
      costKnown = false;
      continue;
    }
    const d = delta as number;
    if (d === 0) {
      continue;
    }
    if (d > 0) {
      if (!isUsable(value) || (value as number) <= 0) {
        costKnown = false;
        units += d;
        continue;
      }
      totalCost += value as number;
      units += d;
    } else {
      const after = units + d;
      if (after < 0) {
        return {
          id: "R3",
          result: "unavailable",
          reason: "sell_exceeds_units",
          detail: {
            row: row.seq,
            date_unix: row.date_unix,
            rows_compared: rowsCompared,
          },
        };
      }
      if (units > 0) {
        const avg = totalCost / units;
        totalCost = avg * after;
      } else {
        totalCost = 0;
      }
      units = after;
    }
    if (!costKnown) {
      continue;
    }
    if (units <= 0) {
      continue;
    }
    if (claimed == null || !isUsable(claimed)) {
      continue;
    }
    const c = claimed as number;
    const recomputed = totalCost / units;
    const diff = Math.abs(recomputed - c);
    const allowed = Math.max(tolerance * Math.abs(c), floor);
    const ratio = diff / Math.max(Math.abs(c), 0.01);
    rowsCompared += 1;
    if (diff > maxDeviationUsd) {
      maxDeviationUsd = diff;
    }
    if (ratio > maxDeviationRatio) {
      maxDeviationRatio = ratio;
    }
    if (diff > allowed) {
      breachesCount += 1;
      if (breaches.length < MAX_LIST) {
        breaches.push({
          row: row.seq,
          date_unix: row.date_unix,
          recomputed_usd: roundUsd(recomputed),
          claimed_usd: roundUsd(c),
          deviation_usd: roundUsd(diff),
          deviation_ratio: roundRatio(ratio),
        });
      }
    }
  }

  if (breachesCount > 0) {
    return {
      id: "R3",
      result: "fire",
      reason: "cost_basis_mismatch",
      detail: {
        breaches,
        breaches_count: breachesCount,
        breaches_truncated: breachesCount > breaches.length,
        rows_compared: rowsCompared,
        max_deviation_usd: roundUsd(maxDeviationUsd),
        max_deviation_ratio: roundRatio(maxDeviationRatio),
      },
    };
  }
  if (!costKnown) {
    return {
      id: "R3",
      result: "unavailable",
      reason: "cost_input_missing",
      detail: {
        rows_compared: rowsCompared,
        max_deviation_usd: roundUsd(maxDeviationUsd),
        max_deviation_ratio: roundRatio(maxDeviationRatio),
      },
    };
  }
  return {
    id: "R3",
    result: "pass",
    detail: {
      rows_compared: rowsCompared,
      max_deviation_usd: roundUsd(maxDeviationUsd),
      max_deviation_ratio: roundRatio(maxDeviationRatio),
    },
  };
}
