export type RuleId = "R1" | "R2" | "R3" | "R4" | "R5";

export type RuleResult = "pass" | "fire" | "not_applicable" | "unavailable";

export type Verdict = "reconciled" | "anomalous" | "unverifiable" | "stale";

export type ReasonCode =
  | "fewer_than_two_transactions"
  | "balance_chain_break"
  | "balance_input_missing"
  | "no_transactions"
  | "no_nonzero_net_changes"
  | "price_band_exceeded"
  | "price_or_value_missing"
  | "unknown_opening_balance"
  | "no_claimed_average_entry"
  | "sell_exceeds_units"
  | "cost_basis_mismatch"
  | "cost_input_missing"
  | "history_fetch_failed"
  | "no_transaction_history"
  | "no_published_address"
  | "chain_read_failed"
  | "no_disclosed_holding"
  | "no_disclosure_before_capture"
  | "holding_balance_missing"
  | "chain_disagreement";

export interface RuleOutcome {
  id: RuleId;
  result: RuleResult;
  reason?: ReasonCode;
  detail?: Record<string, unknown>;
}

export interface RuleConfig {
  r1_balance_tolerance: number;
  r2_price_band: number;
  r3_cost_basis_tolerance: number;
  r3_cost_basis_floor_usd: number;
  r5_chain_tolerance_sol: number;
  freshness_days: number;
}

export interface SnapshotTransaction {
  seq: number;
  coin_id: string;
  date_unix: number;
  signed_delta: number | null;
  holding_balance: number | null;
  transaction_value_usd: number | null;
  average_entry_value_usd: number | null;
  source_url: string | null;
  type: string | null;
}

export interface SnapshotChain {
  status: "ok" | "no_address" | "error";
  address: string | null;
  total_lamports: string | null;
  slot: number | null;
}

export interface SnapshotFetchError {
  scope: string;
  message?: string;
}

export interface SnapshotEntity {
  id: string;
  name: string;
  coin: string;
  type: string;
}

export interface Snapshot {
  entity: SnapshotEntity;
  captured_at: string;
  truncated: boolean;
  transactions: SnapshotTransaction[];
  prices: Record<string, number>;
  chain: SnapshotChain;
  holdings: number | null;
  rule_config: RuleConfig;
  fetch: {
    errors: SnapshotFetchError[];
  };
  schema_version: string;
  engine_version: string;
}

export interface EvidenceRow {
  row: number;
  date_unix: number;
  source_url: string | null;
  type: string | null;
  signed_delta: number | null;
  holding_balance: number | null;
  transaction_value_usd: number | null;
}
