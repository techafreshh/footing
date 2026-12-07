import { describe, expect, it } from "vitest";
import { classify } from "../../src/domain/verdict.js";
import type { Snapshot } from "../../src/domain/types.js";
import { evaluateAllRules } from "../../src/rules/index.js";
import { fixtureSnapshotBrokenChain } from "../fixtures.js";

// Truncated precedence over clearly labeled SYNTHETIC snapshots. These
// fixtures carry synthetic: true so they can never be mistaken for live
// recordings, and they are never written to fixtures/scenarios/.
function syntheticSnapshot(extra: Partial<Snapshot>): Snapshot & {
  synthetic: true;
} {
  return {
    ...fixtureSnapshotBrokenChain(),
    ...extra,
    synthetic: true,
  } as Snapshot & { synthetic: true };
}

describe("truncated precedence (synthetic)", () => {
  it("marks the snapshot synthetic and keeps the label out of the rules", () => {
    const snap = syntheticSnapshot({ truncated: true });
    expect(snap.synthetic).toBe(true);
    const outcomes = evaluateAllRules(snap);
    expect(outcomes.find((o) => o.id === "R1")?.result).toBe("fire");
    expect(classify(snap, outcomes)).toBe("unverifiable");
  });

  it("truncated plus empty trail is unverifiable", () => {
    const snap = syntheticSnapshot({ truncated: true, transactions: [] });
    expect(snap.synthetic).toBe(true);
    expect(classify(snap, evaluateAllRules(snap))).toBe("unverifiable");
  });

  it("a clean synthetic chain reconciles, proving truncation decides", () => {
    const clean = syntheticSnapshot({ truncated: false });
    const second = clean.transactions[1];
    if (second === undefined) {
      throw new Error("test setup: expected two transactions");
    }
    const repaired: Snapshot & { synthetic: true } = {
      ...clean,
      captured_at: "2023-11-16T22:13:20Z",
      transactions: [
        clean.transactions[0] as Snapshot["transactions"][number],
        { ...second, holding_balance: 20 },
      ],
      synthetic: true,
    };
    expect(classify(repaired, evaluateAllRules(repaired))).toBe("reconciled");
    const truncated: Snapshot & { synthetic: true } = {
      ...repaired,
      truncated: true,
    };
    expect(classify(truncated, evaluateAllRules(truncated))).toBe(
      "unverifiable",
    );
  });
});
