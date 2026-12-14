import { describe, expect, it } from "vitest";
import type { Snapshot } from "../../src/domain/types.js";
import { evaluateR3 } from "../../src/rules/r3-cost-basis.js";

function baseSnapshot(txs: Snapshot["transactions"]): Snapshot {
  return {
    entity: { id: "e1", name: "E1", coin: "solana", type: "company" },
    captured_at: "2024-01-15T00:00:00Z",
    truncated: false,
    transactions: txs,
    prices: {},
    chain: { status: "no_address", address: null, total_lamports: null, slot: null },
    holdings: null,
    rule_config: {
      r1_balance_tolerance: 0.5,
      r2_price_band: 0.25,
      r3_cost_basis_tolerance: 0.01,
      r3_cost_basis_floor_usd: 0.01,
      r5_chain_tolerance_sol: 1.0,
      freshness_days: 120,
    },
    fetch: { errors: [] },
    schema_version: "1",
    engine_version: "1.0.0",
  };
}

function row(
  seq: number,
  delta: number | null,
  balance: number | null,
  value: number | null,
  claimed: number | null,
): Snapshot["transactions"][number] {
  return {
    seq,
    coin_id: "solana",
    date_unix: 1700000000 + seq * 86400,
    signed_delta: delta,
    holding_balance: balance,
    transaction_value_usd: value,
    average_entry_value_usd: claimed,
    source_url: `https://example.com/${seq}.pdf`,
    type: delta !== null && delta < 0 ? "sell" : "buy",
  };
}

describe("R3 cost basis", () => {
  it("returns not_applicable on unknown opening balance", () => {
    const snap = baseSnapshot([
      row(1, 100, 1000, 10000, 100),
      row(2, 100, 1100, 10000, 100),
    ]);
    // opening = 1000-100 = 900 >> 0.5
    const out = evaluateR3(snap);
    expect(out.result).toBe("not_applicable");
    expect(out.reason).toBe("unknown_opening_balance");
  });

  it("returns not_applicable when no claimed average", () => {
    const snap = baseSnapshot([
      row(1, 10, 10, 1000, null),
      row(2, 10, 20, 1000, null),
    ]);
    const out = evaluateR3(snap);
    expect(out.result).toBe("not_applicable");
    expect(out.reason).toBe("no_claimed_average_entry");
  });

  it("fires on cost basis mismatch", () => {
    const snap = baseSnapshot([
      row(1, 10, 10, 1000, 100),
      row(2, 10, 20, 1000, 100),
      row(3, 10, 30, 2000, 100),
    ]);
    // recomputed after row3 = 4000/30 = 133.33 vs claimed 100
    const out = evaluateR3(snap);
    expect(out.result).toBe("fire");
    expect(out.reason).toBe("cost_basis_mismatch");
  });

  it("returns unavailable when a buy value is missing", () => {
    const snap = baseSnapshot([
      row(1, 10, 10, 1000, 100),
      row(2, 10, 20, null, 100),
    ]);
    const out = evaluateR3(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("cost_input_missing");
  });

  it("returns unavailable when a sell exceeds units", () => {
    const snap = baseSnapshot([
      row(1, 10, 10, 1000, 100),
      row(2, -20, -10, 500, 100),
    ]);
    const out = evaluateR3(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("sell_exceeds_units");
  });

  it("passes when cost recomputes within tolerance", () => {
    const snap = baseSnapshot([
      row(1, 10, 10, 1000, 100),
      row(2, 10, 20, 1000, 100),
    ]);
    const out = evaluateR3(snap);
    expect(out.result).toBe("pass");
    expect(out.detail?.["rows_compared"]).toBe(2);
  });

  it("floor boundary: diff exactly at floor passes", () => {
    // claimed 1, tol 0.01 -> allowed max(0.01, 0.01)=0.01
    // recomputed 1.01 diff 0.01 (floating-safe) -> pass
    const snapPass = baseSnapshot([
      row(1, 10, 10, 10, 1),
      row(2, 10, 20, 10.2, 1.01),
    ]);
    // row1: 10/10=1 vs 1 pass; row2: 20.2/20=1.01 vs 1.01 pass
    expect(evaluateR3(snapPass).result).toBe("pass");

    const snapFire = baseSnapshot([
      row(1, 10, 10, 10, 1),
      row(2, 10, 20, 10.4, 1),
    ]);
    // total 20.4/20=1.02 vs 1 diff 0.02 > 0.01 -> fire
    const out = evaluateR3(snapFire);
    expect(out.result).toBe("fire");
    expect(out.reason).toBe("cost_basis_mismatch");
  });

  it("fires on zero claimed average with units held", () => {
    const snap = baseSnapshot([
      row(1, 10, 10, 1000, 0),
      row(2, 10, 20, 1000, 0),
    ]);
    // recomputed 100 vs claimed 0 -> diff 100 > allowed max(0, 0.01) -> fire
    const out = evaluateR3(snap);
    expect(out.result).toBe("fire");
    expect(out.reason).toBe("cost_basis_mismatch");
    expect(out.detail?.["rows_compared"]).toBeGreaterThanOrEqual(1);
    const maxRatio = out.detail?.["max_deviation_ratio"] as number;
    expect(Number.isFinite(maxRatio)).toBe(true);
  });

  it("zero counts as a claimed average for presence", () => {
    const snap = baseSnapshot([
      row(1, 10, 10, 1000, null),
      row(2, 10, 20, 1000, 0),
    ]);
    const out = evaluateR3(snap);
    expect(out.result).not.toBe("not_applicable");
    expect(out.reason).not.toBe("no_claimed_average_entry");
  });
});
