import { canonicalHash } from "./canonical.js";
import { collectEvidence } from "./evidence.js";
import type {
  RuleOutcome,
  Snapshot,
  Verdict,
} from "./types.js";

function byId(rules: RuleOutcome[], id: string): RuleOutcome | undefined {
  return rules.find((r) => r.id === id);
}

export function classify(snapshot: Snapshot, rules: RuleOutcome[]): Verdict {
  if (snapshot.truncated === true || snapshot.transactions.length === 0) {
    return "unverifiable";
  }
  if (rules.some((r) => r.result === "fire")) {
    return "anomalous";
  }
  const r1 = byId(rules, "R1");
  if (r1 && r1.result === "not_applicable") {
    return "unverifiable";
  }
  const degrading = ["R1", "R2", "R3", "R4"].some((id) => {
    const r = byId(rules, id);
    return r !== undefined && r.result === "unavailable";
  });
  if (degrading) {
    return "unverifiable";
  }
  const r5 = byId(rules, "R5");
  if (
    r5 &&
    r5.result === "unavailable" &&
    r5.reason !== "no_published_address"
  ) {
    return "unverifiable";
  }
  const freshnessDays = snapshot.rule_config.freshness_days;
  let maxDate = -Infinity;
  for (const t of snapshot.transactions) {
    if (typeof t.date_unix === "number" && Number.isFinite(t.date_unix)) {
      if (t.date_unix > maxDate) {
        maxDate = t.date_unix;
      }
    }
  }
  if (Number.isFinite(maxDate)) {
    const capturedSec = Date.parse(snapshot.captured_at) / 1000;
    if (Number.isFinite(capturedSec)) {
      const ageDays = (capturedSec - maxDate) / 86400;
      if (ageDays > freshnessDays) {
        return "stale";
      }
    }
  }
  return "reconciled";
}

export interface AssembledVerdict {
  entity: Snapshot["entity"];
  verdict: Verdict;
  rules: RuleOutcome[];
  evidence: ReturnType<typeof collectEvidence>;
  counts: {
    transactions: number;
    coins: number;
    truncated: boolean;
  };
  snapshot: {
    hash: string;
    captured_at: string;
  };
}

export function assembleVerdict(
  snapshot: Snapshot,
  inputRules?: RuleOutcome[],
): AssembledVerdict {
  const rules = inputRules ?? [];
  const verdict = classify(snapshot, rules);
  const evidence = collectEvidence(snapshot, rules);
  const hash = canonicalHash(snapshot);
  return {
    entity: snapshot.entity,
    verdict,
    rules,
    evidence,
    counts: {
      transactions: snapshot.transactions.length,
      coins: 1,
      truncated: snapshot.truncated,
    },
    snapshot: {
      hash,
      captured_at: snapshot.captured_at,
    },
  };
}
