import { describe, expect, it } from "vitest";
import { utcDay } from "../../src/rules/r2-price-plausibility.js";
import { evaluateR2 } from "../../src/rules/r2-price-plausibility.js";
import type { Snapshot } from "../../src/domain/types.js";

function baseSnapshot(
  txs: Snapshot["transactions"],
  prices: Record<string, number>,
): Snapshot {
  return {
    entity: { id: "e1", name: "E1", coin: "solana", type: "company" },
    captured_at: "2024-01-15T00:00:00Z",
    truncated: false,
    transactions: txs,
    prices,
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
  dateUnix: number,
  delta: number | null,
  value: number | null,
  coin_id = "solana",
): Snapshot["transactions"][number] {
  return {
    seq,
    coin_id,
    date_unix: dateUnix,
    signed_delta: delta,
    holding_balance: 1000 + seq,
    transaction_value_usd: value,
    average_entry_value_usd: null,
    source_url: `https://example.com/${seq}.pdf`,
    type: "buy",
  };
}

describe("R2 price plausibility", () => {
  it("passes when implied is within band", () => {
    const d = 1700000000;
    const day = utcDay(d);
    const snap = baseSnapshot([row(1, d, 10, 1000)], { [day]: 100 });
    // implied 100, market 100 -> deviation 0
    const out = evaluateR2(snap);
    expect(out.result).toBe("pass");
    expect(out.detail?.["rows_evaluated"]).toBe(1);
  });

  it("fires when deviation exceeds band", () => {
    const d = 1700000000;
    const day = utcDay(d);
    const snap = baseSnapshot([row(1, d, 10, 1000)], { [day]: 200 });
    // implied 100, market 200 -> deviation 0.5 > 0.25
    const out = evaluateR2(snap);
    expect(out.result).toBe("fire");
    expect(out.reason).toBe("price_band_exceeded");
  });

  it("band boundary: exactly band passes, band+eps fires", () => {
    const d = 1700000000;
    const day = utcDay(d);
    // implied 125, market 100 -> deviation exactly 0.25
    const passSnap = baseSnapshot([row(1, d, 10, 1250)], { [day]: 100 });
    expect(evaluateR2(passSnap).result).toBe("pass");

    // implied 125.01*? use value 1250.1 -> implied 125.01 deviation 0.2501
    const fireSnap = baseSnapshot([row(1, d, 10, 1250.1)], { [day]: 100 });
    const out = evaluateR2(fireSnap);
    expect(out.result).toBe("fire");
  });

  it("returns not_applicable when all deltas are zero", () => {
    const d = 1700000000;
    const snap = baseSnapshot(
      [
        row(1, d, 0, 100),
        row(2, d + 86400, 0, 200),
      ],
      {},
    );
    const out = evaluateR2(snap);
    expect(out.result).toBe("not_applicable");
    expect(out.reason).toBe("no_nonzero_net_changes");
  });

  it("returns not_applicable on empty trail", () => {
    const snap = baseSnapshot([], {});
    const out = evaluateR2(snap);
    expect(out.result).toBe("not_applicable");
    expect(out.reason).toBe("no_transactions");
  });

  it("returns unavailable when price is missing", () => {
    const d = 1700000000;
    const snap = baseSnapshot([row(1, d, 10, 1000)], {});
    const out = evaluateR2(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("price_or_value_missing");
  });

  it("returns unavailable when value is null", () => {
    const d = 1700000000;
    const day = utcDay(d);
    const snap = baseSnapshot([row(1, d, 10, null)], { [day]: 100 });
    const out = evaluateR2(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("price_or_value_missing");
  });

  it("counts a cross-coin row unevaluable instead of pricing it against SOL", () => {
    const d = 1700000000;
    const day = utcDay(d);
    // One bitcoin for $60,000 against a $100 SOL day price would breach by
    // a factor of 600 if priced; the coin guard must skip it instead.
    const snap = baseSnapshot([row(1, d, 1, 60000, "bitcoin")], {
      [day]: 100,
    });
    const out = evaluateR2(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("price_or_value_missing");
    expect(out.detail?.["rows_unevaluable"]).toBe(1);
    expect(out.detail?.["rows_evaluated"]).toBe(0);
  });

  it("never breaches on the cross-coin row when the SOL row is sane", () => {
    const d = 1700000000;
    const day = utcDay(d);
    const snap = baseSnapshot(
      [row(1, d, 10, 1000, "solana"), row(2, d, 1, 60000, "bitcoin")],
      { [day]: 100 },
    );
    const out = evaluateR2(snap);
    // The bitcoin row is unevaluable, so the rule degrades instead of
    // passing — but it must never record a breach for it.
    expect(out.result).toBe("unavailable");
    expect(out.detail?.["rows_evaluated"]).toBe(1);
    expect(out.detail?.["rows_unevaluable"]).toBe(1);
    expect(out.detail?.["breaches"]).toBeUndefined();
    expect(out.detail?.["breaches_count"]).toBeUndefined();
  });
});
