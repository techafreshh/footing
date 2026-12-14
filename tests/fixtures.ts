import { ENGINE_VERSION } from "../src/version.js";
import type { Snapshot } from "../src/domain/types.js";

export function fixtureRuleConfig(): Snapshot["rule_config"] {
  return {
    r1_balance_tolerance: 0.5,
    r2_price_band: 0.25,
    r3_cost_basis_tolerance: 0.01,
    r3_cost_basis_floor_usd: 0.01,
    r5_chain_tolerance_sol: 1.0,
    freshness_days: 120,
  };
}

function fixtureTx(
  seq: number,
  dateUnix: number,
  delta: number | null,
  balance: number | null,
  value: number | null,
  claimed: number | null,
): Snapshot["transactions"][number] {
  return {
    seq,
    coin_id: "solana",
    date_unix: dateUnix,
    signed_delta: delta,
    holding_balance: balance,
    transaction_value_usd: value,
    average_entry_value_usd: claimed,
    source_url: `https://example.com/${seq}.pdf`,
    type: "buy",
  };
}

export function fixtureSnapshotClean(): Snapshot {
  const d1 = 1700000000;
  const d2 = d1 + 86400;
  const day1 = new Date(d1 * 1000).toISOString().slice(0, 10);
  const day2 = new Date(d2 * 1000).toISOString().slice(0, 10);
  return {
    entity: { id: "e1", name: "E1", coin: "solana", type: "company" },
    captured_at: new Date((d2 + 86400) * 1000).toISOString().replace(/\.\d+Z$/, "Z"),
    truncated: false,
    transactions: [
      fixtureTx(1, d1, 10, 10, 1000, 100),
      fixtureTx(2, d2, 10, 20, 1000, 100),
    ],
    prices: { [day1]: 100, [day2]: 100 },
    chain: { status: "no_address", address: null, total_lamports: null, slot: null },
    holdings: 20,
    rule_config: fixtureRuleConfig(),
    fetch: { errors: [] },
    schema_version: "1",
    engine_version: ENGINE_VERSION,
  };
}

// Same trail with row 2 holding balance off by 535 (20 -> 555): breaks R1.
export function fixtureSnapshotBrokenChain(): Snapshot {
  const snapshot = fixtureSnapshotClean();
  const second = snapshot.transactions[1];
  if (second === undefined) {
    throw new Error("fixtureSnapshotBrokenChain: clean fixture must have two rows");
  }
  snapshot.transactions[1] = { ...second, holding_balance: 555 };
  return snapshot;
}
