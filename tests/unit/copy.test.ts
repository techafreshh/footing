import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DISCLAIMER,
  REASON_SENTENCES,
  VERDICT_SENTENCES,
  sentenceFor,
} from "../../src/domain/copy.js";

const ALL_REASONS = [
  "fewer_than_two_transactions",
  "balance_chain_break",
  "balance_input_missing",
  "no_transactions",
  "no_nonzero_net_changes",
  "price_band_exceeded",
  "price_or_value_missing",
  "unknown_opening_balance",
  "no_claimed_average_entry",
  "sell_exceeds_units",
  "cost_basis_mismatch",
  "cost_input_missing",
  "history_fetch_failed",
  "no_transaction_history",
  "no_published_address",
  "chain_read_failed",
  "no_disclosed_holding",
  "no_disclosure_before_capture",
  "holding_balance_missing",
  "chain_disagreement",
] as const;

const FORBIDDEN =
  /fraud|lied|lie|scam|stole|fake|manipulated|wrongdoing|embezzled|forged|guilty|crime|criminal|cover-up|cooked/i;

describe("forbidden language", () => {
  it("copy.ts contains zero forbidden matches", () => {
    const text = readFileSync("src/domain/copy.ts", "utf-8");
    expect(text).not.toMatch(FORBIDDEN);
  });

  it("sentences themselves contain zero forbidden matches", () => {
    for (const s of Object.values(REASON_SENTENCES)) {
      expect(s).not.toMatch(FORBIDDEN);
    }
    for (const s of Object.values(VERDICT_SENTENCES)) {
      expect(s).not.toMatch(FORBIDDEN);
    }
    expect(DISCLAIMER).not.toMatch(FORBIDDEN);
  });
});

describe("copy coverage", () => {
  it("has a sentence for every reason code", () => {
    for (const r of ALL_REASONS) {
      expect(REASON_SENTENCES[r]).toBeDefined();
      expect(typeof REASON_SENTENCES[r]).toBe("string");
      expect((REASON_SENTENCES[r] as string).length).toBeGreaterThan(10);
    }
  });

  it("has a sentence for every verdict", () => {
    for (const v of ["reconciled", "anomalous", "unverifiable", "stale"] as const) {
      expect(VERDICT_SENTENCES[v]).toBeDefined();
      expect((VERDICT_SENTENCES[v] as string).length).toBeGreaterThan(5);
    }
  });

  it("sentenceFor resolves reasons and verdicts", () => {
    expect(sentenceFor("balance_chain_break")).toBe(
      REASON_SENTENCES["balance_chain_break"],
    );
    expect(sentenceFor("reconciled")).toBe(VERDICT_SENTENCES["reconciled"]);
  });
});
