import { describe, expect, it } from "vitest";
import type { Snapshot } from "../../src/domain/types.js";
import { evaluateR4 } from "../../src/rules/r4-coverage.js";
import { evaluateR5 } from "../../src/rules/r5-chain-agreement.js";

function baseSnapshot(
  txs: Snapshot["transactions"],
  opts?: Partial<Snapshot>,
): Snapshot {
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
    ...opts,
  };
}

function row(seq: number, dateUnix: number, balance: number | null): Snapshot["transactions"][number] {
  return {
    seq,
    coin_id: "solana",
    date_unix: dateUnix,
    signed_delta: 10,
    holding_balance: balance,
    transaction_value_usd: 1000,
    average_entry_value_usd: 100,
    source_url: `https://example.com/${seq}.pdf`,
    type: "buy",
  };
}

describe("R4 coverage", () => {
  it("fires with no_transaction_history on empty trail", () => {
    const snap = baseSnapshot([]);
    const out = evaluateR4(snap);
    expect(out.result).toBe("fire");
    expect(out.reason).toBe("no_transaction_history");
  });

  it("returns unavailable on history_fetch_failed", () => {
    const snap = baseSnapshot([], {
      fetch: { errors: [{ scope: "history", message: "429" }] },
    });
    const out = evaluateR4(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("history_fetch_failed");
  });

  it("passes when transactions exist and no history error", () => {
    const snap = baseSnapshot([row(1, 1700000000, 10)]);
    const out = evaluateR4(snap);
    expect(out.result).toBe("pass");
    expect(out.detail?.["transactions"]).toBe(1);
  });
});

describe("R5 chain agreement", () => {
  const captured = "2024-01-15T00:00:00Z";
  const capturedSec = Date.parse(captured) / 1000;
  const before = capturedSec - 86400;

  it("returns unavailable no_published_address", () => {
    const snap = baseSnapshot([row(1, before, 100)], {
      captured_at: captured,
      chain: { status: "no_address", address: null, total_lamports: null, slot: null },
      holdings: 100,
    });
    const out = evaluateR5(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("no_published_address");
  });

  it("returns unavailable on chain_read_failed", () => {
    const snap = baseSnapshot([row(1, before, 100)], {
      captured_at: captured,
      chain: { status: "error", address: "A", total_lamports: null, slot: null },
      holdings: 100,
    });
    const out = evaluateR5(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("chain_read_failed");
  });

  it("fails closed on malformed lamports", () => {
    const snap = baseSnapshot([row(1, before, 100)], {
      captured_at: captured,
      chain: { status: "ok", address: "A", total_lamports: "not-a-number", slot: null },
      holdings: 100,
    });
    const out = evaluateR5(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("chain_read_failed");
  });

  it("passes on match within tolerance", () => {
    const snap = baseSnapshot([row(1, before, 100)], {
      captured_at: captured,
      chain: { status: "ok", address: "A", total_lamports: "100000000000", slot: null },
      holdings: 100,
    });
    const out = evaluateR5(snap);
    expect(out.result).toBe("pass");
    expect(out.detail?.["disclosed_sol"]).toBe(100);
    expect(out.detail?.["onchain_sol"]).toBe(100);
  });

  it("fires on chain_disagreement", () => {
    const snap = baseSnapshot([row(1, before, 100)], {
      captured_at: captured,
      chain: { status: "ok", address: "A", total_lamports: "200000000000", slot: null },
      holdings: 100,
    });
    const out = evaluateR5(snap);
    expect(out.result).toBe("fire");
    expect(out.reason).toBe("chain_disagreement");
  });

  it("tolerance boundary +-1 lamport", () => {
    // tolerance 1 SOL = 1_000_000_000 lamports; diff exactly 1 SOL passes
    const exact = baseSnapshot([row(1, before, 100)], {
      captured_at: captured,
      chain: { status: "ok", address: "A", total_lamports: "101000000000", slot: null },
      holdings: 100,
    });
    expect(evaluateR5(exact).result).toBe("pass");

    // diff 1 SOL + 1 lamport fires
    const over = baseSnapshot([row(1, before, 100)], {
      captured_at: captured,
      chain: { status: "ok", address: "A", total_lamports: "101000000001", slot: null },
      holdings: 100,
    });
    const out = evaluateR5(over);
    expect(out.result).toBe("fire");
    expect(out.reason).toBe("chain_disagreement");
  });

  it("returns not_applicable with no disclosure before capture", () => {
    const snap = baseSnapshot([row(1, capturedSec + 86400, 100)], {
      captured_at: captured,
      chain: { status: "ok", address: "A", total_lamports: "100000000000", slot: null },
      holdings: 100,
    });
    const out = evaluateR5(snap);
    expect(out.result).toBe("not_applicable");
    expect(out.reason).toBe("no_disclosure_before_capture");
  });

  it("returns unavailable when holdings is null", () => {
    const snap = baseSnapshot([row(1, before, 100)], {
      captured_at: captured,
      chain: { status: "ok", address: "A", total_lamports: "100000000000", slot: null },
      holdings: null,
    });
    const out = evaluateR5(snap);
    expect(out.result).toBe("unavailable");
    expect(out.reason).toBe("no_disclosed_holding");
  });
});
