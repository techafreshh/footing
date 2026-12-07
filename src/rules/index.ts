import type { RuleOutcome, Snapshot } from "../domain/types.js";
import { evaluateR1 } from "./r1-balance-chain.js";
import { evaluateR2 } from "./r2-price-plausibility.js";
import { evaluateR3 } from "./r3-cost-basis.js";
import { evaluateR4 } from "./r4-coverage.js";
import { evaluateR5 } from "./r5-chain-agreement.js";

export function evaluateAllRules(snapshot: Snapshot): RuleOutcome[] {
  return [
    evaluateR1(snapshot),
    evaluateR2(snapshot),
    evaluateR3(snapshot),
    evaluateR4(snapshot),
    evaluateR5(snapshot),
  ];
}
