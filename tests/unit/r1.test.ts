import { describe, expect, it } from "vitest";
import type { Snapshot } from "../../src/domain/types.js";
import { evaluateR1 } from "../../src/rules/r1-balance-chain.js";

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

function tx(
  seq: number,
  holding_balance: number | null,
  signed_delta: number | null,
  coin_id = "solana",
): Snapshot["transactions"][number] {
  return {
    seq,
    coin_id,
    date_unix: 1700000000 + seq * 86400,
    signed_delta,
    holding_balance,
    transaction_value_usd: 100,
    average_entry_value_usd: null,
    source_url: `https://example.com/${seq}.pdf`,
    type: "buy",
  };
}

describe("R1 balance chain", () => {
  it("passes 3 chained rows with rows_checked 2", () => {
    const snap = baseSnapshot([
      tx(1, 1000, 1000),
      tx(2, 1500, 500),
      tx(3, 2000, 500),
    ]);
    const out = evaluateR1(snap);
    expect(out.id).toBe("R1");
    expect(out.result).toBe("pass");
    expect(out.detail?.["rows_checked"]).toBe(2);
  });

  it("fires on break diff 535 with breaks_count 1", () => {
    const snap = baseSnapshot([
      tx(1, 1000, 1000),
      tx(2, 1500, 500),
      tx(3, 2535, 500),
    ]);
    const out = evaluateR1(snap);
    expect(out.result).toBe("fire");
    expect(out.reason).toBe("balance_chain_break");
    expect(out.detail?.["breaks_count"]).toBe(1);
  });

  it("exact tolerance passes and tolerance+0.01 fires", () => {
    const passSnap = baseSnapshot([tx(1, 1000, 1000), tx(2, 1500.5, 500)]);
    // prev 1000 + 500 = 1500, actual 1500.5 diff 0.5 == tolerance -> pass
    expect(evaluateR1(passSnap).result).toBe("pass");

    const fireSnap = baseSnapshot([tx(1, 1000, 1000), tx(2, 1500.51, 500)]);
    // diff 0.51 > 0.5 -> fire
    const out = evaluateR1(fireSnap);
    expect(out.result).toBe("fire");
    expect(out.reason).toBe("balance_chain_break");
  });

  it("returns unavailable on null-balance pair", () => {
    const snap = baseSnapshot([
      tx(1, 1000, 1000),
      tx(2, null, 500),
      tx(3, 2000, 500),
    ]);
    const out = evaluateR1(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("balance_input_missing");
  });

  it("returns not_applicable with fewer than two transactions", () => {
    const snap = baseSnapshot([tx(1, 1000, 1000)]);
    const out = evaluateR1(snap);
    expect(out.result).toBe("not_applicable");
    expect(out.reason).toBe("fewer_than_two_transactions");
  });

  it("ignores cross-coin boundaries: intact multi-coin trail passes", () => {
    const snap = baseSnapshot([
      tx(1, 1000, 1000, "solana"),
      tx(2, 5, 5, "bitcoin"),
      tx(3, 1500, 500, "solana"),
      tx(4, 10, 5, "bitcoin"),
    ]);
    // solana 1000 + 500 = 1500 chains; bitcoin 5 + 5 = 10 chains.
    // The solana->bitcoin and bitcoin->solana steps check nothing.
    const out = evaluateR1(snap);
    expect(out.result).toBe("pass");
    expect(out.detail?.["rows_checked"]).toBe(2);
  });

  it("fires once on the broken coin only in a mixed-coin trail", () => {
    const snap = baseSnapshot([
      tx(1, 1000, 1000, "solana"),
      tx(2, 5, 5, "bitcoin"),
      tx(3, 1500, 500, "solana"),
      tx(4, 100, 5, "bitcoin"),
    ]);
    // solana chains; bitcoin 5 + 5 = 10 but reports 100 -> one break.
    const out = evaluateR1(snap);
    expect(out.result).toBe("fire");
    expect(out.reason).toBe("balance_chain_break");
    expect(out.detail?.["breaks_count"]).toBe(1);
    const breaks = out.detail?.["breaks"] as Array<Record<string, unknown>>;
    expect(breaks).toHaveLength(1);
    expect(breaks[0]?.["row"]).toBe(4);
  });
});
