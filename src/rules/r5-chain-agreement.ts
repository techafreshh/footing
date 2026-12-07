import { roundSol } from "../domain/canonical.js";
import type { RuleOutcome, Snapshot } from "../domain/types.js";

function isUsable(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

export function evaluateR5(snapshot: Snapshot): RuleOutcome {
  const chain = snapshot.chain;
  if (chain.status === "no_address") {
    return {
      id: "R5",
      result: "unavailable",
      reason: "no_published_address",
      detail: {},
    };
  }
  if (chain.status === "error") {
    return {
      id: "R5",
      result: "unavailable",
      reason: "chain_read_failed",
      detail: {},
    };
  }
  if (snapshot.holdings === null || snapshot.holdings === undefined) {
    return {
      id: "R5",
      result: "unavailable",
      reason: "no_disclosed_holding",
      detail: {},
    };
  }
  if (!isUsable(snapshot.holdings)) {
    return {
      id: "R5",
      result: "unavailable",
      reason: "no_disclosed_holding",
      detail: {},
    };
  }
  const capturedSec = Date.parse(snapshot.captured_at) / 1000;
  if (!Number.isFinite(capturedSec)) {
    return {
      id: "R5",
      result: "unavailable",
      reason: "chain_read_failed",
      detail: {},
    };
  }
  let latest: (typeof snapshot.transactions)[number] | undefined;
  for (const t of snapshot.transactions) {
    if (!isUsable(t.date_unix)) {
      continue;
    }
    if ((t.date_unix as number) <= capturedSec) {
      if (!latest || (t.date_unix as number) >= (latest.date_unix as number)) {
        if (!latest || (t.date_unix as number) > (latest.date_unix as number)) {
          latest = t;
        } else if (
          (t.date_unix as number) === (latest.date_unix as number) &&
          t.seq > latest.seq
        ) {
          latest = t;
        }
      }
    }
  }
  if (!latest) {
    return {
      id: "R5",
      result: "not_applicable",
      reason: "no_disclosure_before_capture",
      detail: {},
    };
  }
  if (latest.holding_balance === null || latest.holding_balance === undefined) {
    return {
      id: "R5",
      result: "unavailable",
      reason: "holding_balance_missing",
      detail: { disclosure_row: latest.seq },
    };
  }
  if (!isUsable(latest.holding_balance)) {
    return {
      id: "R5",
      result: "unavailable",
      reason: "holding_balance_missing",
      detail: { disclosure_row: latest.seq },
    };
  }
  const disclosed = latest.holding_balance as number;
  const toleranceSol = snapshot.rule_config.r5_chain_tolerance_sol;
  let onchainLamports: bigint;
  try {
    if (chain.total_lamports === null || chain.total_lamports === undefined) {
      throw new Error("missing lamports");
    }
    const raw = String(chain.total_lamports).trim();
    if (!/^-?\d+$/.test(raw)) {
      throw new Error("bad lamports");
    }
    onchainLamports = BigInt(raw);
  } catch {
    return {
      id: "R5",
      result: "unavailable",
      reason: "chain_read_failed",
      detail: { disclosure_row: latest.seq },
    };
  }
  const disclosedLamports = BigInt(Math.round(disclosed * 1e9));
  const toleranceLamports = BigInt(Math.round(toleranceSol * 1e9));
  const diffLamports =
    disclosedLamports >= onchainLamports
      ? disclosedLamports - onchainLamports
      : onchainLamports - disclosedLamports;
  const onchainSol = Number(onchainLamports) / 1e9;
  const differenceSol = Number(diffLamports) / 1e9;
  const address = chain.address ?? null;
  if (diffLamports > toleranceLamports) {
    return {
      id: "R5",
      result: "fire",
      reason: "chain_disagreement",
      detail: {
        address,
        disclosure_row: latest.seq,
        disclosed_sol: roundSol(disclosed),
        onchain_sol: roundSol(onchainSol),
        difference_sol: roundSol(differenceSol),
        tolerance_sol: roundSol(toleranceSol),
      },
    };
  }
  return {
    id: "R5",
    result: "pass",
    detail: {
      address,
      disclosure_row: latest.seq,
      disclosed_sol: roundSol(disclosed),
      onchain_sol: roundSol(onchainSol),
      difference_sol: roundSol(differenceSol),
      tolerance_sol: roundSol(toleranceSol),
    },
  };
}
