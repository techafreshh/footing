import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateAllRules } from "../../src/rules/index.js";
import { classify, assembleVerdict } from "../../src/domain/verdict.js";
import { collectEvidence } from "../../src/domain/evidence.js";
import type { Snapshot } from "../../src/domain/types.js";

function ruleConfig(): Snapshot["rule_config"] {
  return {
    r1_balance_tolerance: 0.5,
    r2_price_band: 0.25,
    r3_cost_basis_tolerance: 0.01,
    r3_cost_basis_floor_usd: 0.01,
    r5_chain_tolerance_sol: 1.0,
    freshness_days: 120,
  };
}

function tx(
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

function cleanSnapshot(): Snapshot {
  const d1 = 1700000000;
  const d2 = d1 + 86400;
  const day1 = new Date(d1 * 1000).toISOString().slice(0, 10);
  const day2 = new Date(d2 * 1000).toISOString().slice(0, 10);
  return {
    entity: { id: "e1", name: "E1", coin: "solana", type: "company" },
    captured_at: new Date((d2 + 86400) * 1000).toISOString().replace(/\.\d+Z$/, "Z"),
    truncated: false,
    transactions: [
      tx(1, d1, 10, 10, 1000, 100),
      tx(2, d2, 10, 20, 1000, 100),
    ],
    prices: { [day1]: 100, [day2]: 100 },
    chain: { status: "no_address", address: null, total_lamports: null, slot: null },
    holdings: 20,
    rule_config: ruleConfig(),
    fetch: { errors: [] },
    schema_version: "1",
    engine_version: "1.0.0",
  };
}

describe("precedence: truncated beats fire", () => {
  it("truncated true plus empty trail is unverifiable", () => {
    const snap = cleanSnapshot();
    snap.truncated = true;
    snap.transactions = [];
    const rules = evaluateAllRules(snap);
    expect(classify(snap, rules)).toBe("unverifiable");
  });

  it("fire plus truncated true is still unverifiable with fired rule retained", () => {
    const snap = cleanSnapshot();
    snap.truncated = true;
    // break the chain: row2 balance wrong
    snap.transactions[1] = tx(2, 1700000000 + 86400, 10, 9999, 1000, 100);
    const rules = evaluateAllRules(snap);
    expect(rules.some((r) => r.result === "fire")).toBe(true);
    expect(classify(snap, rules)).toBe("unverifiable");
    const fired = rules.filter((r) => r.result === "fire");
    expect(fired.length).toBeGreaterThan(0);
  });
});

describe("precedence: R1 not_applicable", () => {
  it("single row degrades to unverifiable", () => {
    const d1 = 1700000000;
    const snap = cleanSnapshot();
    snap.transactions = [tx(1, d1, 10, 10, 1000, 100)];
    const rules = evaluateAllRules(snap);
    const r1 = rules.find((r) => r.id === "R1");
    expect(r1?.result).toBe("not_applicable");
    expect(classify(snap, rules)).toBe("unverifiable");
  });
});

describe("precedence: fire beats stale, stale, reconciled", () => {
  it("fire beats stale", () => {
    const snap = cleanSnapshot();
    // make disclosure old: captured far after last tx
    snap.captured_at = "2025-06-01T00:00:00Z";
    // break chain to fire
    snap.transactions[1] = tx(
      2,
      1700000000 + 86400,
      10,
      9999,
      1000,
      100,
    );
    const rules = evaluateAllRules(snap);
    expect(rules.some((r) => r.result === "fire")).toBe(true);
    expect(classify(snap, rules)).toBe("anomalous");
  });

  it("old disclosure with no fire is stale", () => {
    const snap = cleanSnapshot();
    snap.captured_at = "2025-06-01T00:00:00Z";
    const rules = evaluateAllRules(snap);
    expect(rules.some((r) => r.result === "fire")).toBe(false);
    expect(classify(snap, rules)).toBe("stale");
  });

  it("fresh clean trail is reconciled", () => {
    const snap = cleanSnapshot();
    const rules = evaluateAllRules(snap);
    expect(rules.map((r) => r.id)).toEqual(["R1", "R2", "R3", "R4", "R5"]);
    expect(classify(snap, rules)).toBe("reconciled");
  });

  it("R5 no_published_address does not degrade", () => {
    const snap = cleanSnapshot();
    const rules = evaluateAllRules(snap);
    const r5 = rules.find((r) => r.id === "R5");
    expect(r5?.result).toBe("unavailable");
    expect(r5?.reason).toBe("no_published_address");
    expect(classify(snap, rules)).toBe("reconciled");
  });

  it("assembleVerdict keeps hash and counts", () => {
    const snap = cleanSnapshot();
    const rules = evaluateAllRules(snap);
    const v = assembleVerdict(snap, rules);
    expect(v.verdict).toBe("reconciled");
    expect(v.counts.transactions).toBe(2);
    expect(v.snapshot.captured_at).toBe(snap.captured_at);
    expect(v.snapshot.hash.startsWith("sha256:")).toBe(true);
  });
});

describe("evidence assembly", () => {
  it("collects break rows deduped sorted with source_url", () => {
    const snap = cleanSnapshot();
    snap.transactions[1] = tx(2, 1700000000 + 86400, 10, 9999, 1000, 100);
    const rules = evaluateAllRules(snap);
    const ev = collectEvidence(snap, rules);
    expect(ev.length).toBeGreaterThan(0);
    for (const row of ev) {
      expect(typeof row.row).toBe("number");
      expect(typeof row.date_unix).toBe("number");
      expect(row.source_url).toContain("https://example.com/");
    }
    const sorted = [...ev].sort((a, b) =>
      a.date_unix !== b.date_unix ? a.date_unix - b.date_unix : a.row - b.row,
    );
    expect(ev).toEqual(sorted);
    const rows = ev.map((r) => r.row);
    expect(new Set(rows).size).toBe(rows.length);
  });
});

describe("static scan: no clock or network in rule path", () => {
  it("has no Date.now/fetch/Math.random in rules and verdict", () => {
    const ruleFiles = readdirSync("src/rules").filter((f) => f.endsWith(".ts"));
    const targets = [
      ...ruleFiles.map((f) => join("src/rules", f)),
      "src/domain/verdict.ts",
      "src/domain/evidence.ts",
      "src/domain/canonical.ts",
      "src/domain/copy.ts",
    ];
    for (const file of targets) {
      const text = readFileSync(file, "utf-8");
      expect(text).not.toMatch(/Date\.now/);
      expect(text).not.toMatch(/Math\.random/);
      expect(text).not.toMatch(/fetch\s*\(/);
    }
    const domainFiles = readdirSync("src/domain").filter((f) => f.endsWith(".ts"));
    for (const f of domainFiles) {
      const text = readFileSync(join("src/domain", f), "utf-8");
      expect(text).not.toContain("src/clock");
      expect(text).not.toContain("from \"../clock");
      expect(text).not.toContain("from './clock");
    }
  });
});
