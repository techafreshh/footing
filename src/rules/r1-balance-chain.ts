import { roundSol } from "../domain/canonical.js";
import type { RuleOutcome, Snapshot } from "../domain/types.js";

const MAX_LIST = 20;

function isUsable(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

export function evaluateR1(snapshot: Snapshot): RuleOutcome {
  const txs = snapshot.transactions;
  if (txs.length < 2) {
    return {
      id: "R1",
      result: "not_applicable",
      reason: "fewer_than_two_transactions",
      detail: { rows_checked: 0, transactions: txs.length },
    };
  }
  const tolerance = snapshot.rule_config.r1_balance_tolerance;
  const breaks: Array<Record<string, unknown>> = [];
  let breaksCount = 0;
  let rowsUnevaluable = 0;
  let rowsChecked = 0;
  for (let i = 1; i < txs.length; i++) {
    const prev = txs[i - 1];
    const cur = txs[i];
    if (!prev || !cur) {
      rowsUnevaluable += 1;
      continue;
    }
    const prevBal = prev.holding_balance;
    const curBal = cur.holding_balance;
    const delta = cur.signed_delta;
    if (!isUsable(prevBal) || !isUsable(curBal) || !isUsable(delta)) {
      rowsUnevaluable += 1;
      continue;
    }
    rowsChecked += 1;
    const expected = prevBal + delta;
    const diff = curBal - expected;
    if (Math.abs(diff) > tolerance) {
      breaksCount += 1;
      if (breaks.length < MAX_LIST) {
        breaks.push({
          row: cur.seq,
          date_unix: cur.date_unix,
          expected_sol: roundSol(expected),
          actual_sol: roundSol(curBal),
          diff_sol: roundSol(diff),
        });
      }
    }
  }
  if (breaksCount > 0) {
    return {
      id: "R1",
      result: "fire",
      reason: "balance_chain_break",
      detail: {
        breaks,
        breaks_count: breaksCount,
        breaks_truncated: breaksCount > breaks.length,
        rows_checked: rowsChecked,
        rows_unevaluable: rowsUnevaluable,
      },
    };
  }
  if (rowsUnevaluable > 0) {
    return {
      id: "R1",
      result: "unavailable",
      reason: "balance_input_missing",
      detail: {
        rows_checked: rowsChecked,
        rows_unevaluable: rowsUnevaluable,
      },
    };
  }
  return {
    id: "R1",
    result: "pass",
    detail: { rows_checked: txs.length - 1 },
  };
}
