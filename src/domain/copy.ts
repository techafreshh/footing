import type { ReasonCode, Verdict } from "./types.js";

export const REASON_SENTENCES: Record<ReasonCode, string> = {
  fewer_than_two_transactions:
    "Fewer than two transactions were disclosed, so the balance chain cannot be tested.",
  balance_chain_break:
    "Balances do not chain across the cited rows beyond the configured tolerance.",
  balance_input_missing:
    "A row needed for the balance chain has a missing amount, so the chain cannot be confirmed.",
  no_transactions: "No transactions were disclosed for the period.",
  no_nonzero_net_changes:
    "No row shows a nonzero net change, so price comparison has no input.",
  price_band_exceeded:
    "A row value sits outside the configured band around the market price.",
  price_or_value_missing:
    "A row lacks a usable price or value, so price comparison is incomplete.",
  unknown_opening_balance:
    "The trail does not open at a known zero balance, so cost basis has no start point.",
  no_claimed_average_entry:
    "No row states a claimed average entry value, so cost basis has nothing to test.",
  sell_exceeds_units:
    "A sale removes more units than the recomputed holding contains, so cost basis cannot proceed.",
  cost_basis_mismatch:
    "The claimed average entry does not recompute from buys and sales beyond tolerance.",
  cost_input_missing:
    "A buy needed for cost basis has a missing value, so the average cannot be confirmed.",
  history_fetch_failed:
    "The history fetch recorded an error, so coverage cannot be confirmed.",
  no_transaction_history:
    "No disclosure trail was found, so there is nothing to reconcile.",
  no_published_address:
    "No published treasury address was on record, so the chain check was skipped.",
  chain_read_failed:
    "The chain read returned an error, so onchain comparison is incomplete.",
  no_disclosed_holding: "No disclosed holding was on record at capture time.",
  no_disclosure_before_capture:
    "No disclosure row was dated at or before capture time.",
  holding_balance_missing:
    "The disclosure row nearest capture has a missing balance.",
  chain_disagreement:
    "The disclosed holding differs from the onchain total beyond tolerance.",
};

export const VERDICT_SENTENCES: Record<Verdict, string> = {
  reconciled: "All evaluated checks are within tolerance.",
  anomalous: "One or more checks found values outside tolerance; see cited rows.",
  unverifiable: "The trail is unverifiable, not clean: input is missing or partial.",
  stale: "The most recent disclosure is older than the freshness window.",
};

export const DISCLAIMER =
  "This output reports arithmetic only and makes no statement about intent.";

export function sentenceFor(
  input: ReasonCode | Verdict,
): string {
  const fromReason = (REASON_SENTENCES as Record<string, string>)[input];
  if (fromReason !== undefined) {
    return fromReason;
  }
  const fromVerdict = (VERDICT_SENTENCES as Record<string, string>)[input];
  if (fromVerdict !== undefined) {
    return fromVerdict;
  }
  return DISCLAIMER;
}
