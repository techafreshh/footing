import type { RuleOutcome, Snapshot } from "../domain/types.js";

export function evaluateR4(snapshot: Snapshot): RuleOutcome {
  const historyFailed = snapshot.fetch.errors.some((e) => e.scope === "history");
  if (historyFailed) {
    return {
      id: "R4",
      result: "unavailable",
      reason: "history_fetch_failed",
      detail: { transactions: snapshot.transactions.length },
    };
  }
  if (snapshot.transactions.length === 0) {
    return {
      id: "R4",
      result: "fire",
      reason: "no_transaction_history",
      detail: { transactions: 0 },
    };
  }
  return {
    id: "R4",
    result: "pass",
    detail: { transactions: snapshot.transactions.length },
  };
}
