import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// entities/list pages unfiltered (per_page=250 until a short page); coin_ids
// is only ever a query on transaction_history or prose stating it is never
// sent. The stale filtered form must not come back via docs.
const BRIEF = readFileSync("footing-brief.md", "utf-8");
const PRD = readFileSync(".agents/PRDs/PRD.md", "utf-8");
const PROBE_RECORD_HELPER = readFileSync(
  "tests/tooling/probe-record.test.ts",
  "utf-8",
);

describe("docs never send coin_ids on entities/list", () => {
  it("has no stale filtered entities/list reference in the brief, PRD, or helper plan", () => {
    const stale = `entities/list?${"coin_ids"}`;
    for (const [name, text] of [
      ["footing-brief.md", BRIEF],
      [".agents/PRDs/PRD.md", PRD],
      ["tests/tooling/probe-record.test.ts", PROBE_RECORD_HELPER],
    ] as const) {
      expect(text, name).not.toContain(stale);
    }
  });

  it("documents the paged unfiltered entities/list fetch", () => {
    for (const [name, text] of [
      ["footing-brief.md", BRIEF],
      [".agents/PRDs/PRD.md", PRD],
    ] as const) {
      expect(text, `${name} mentions per_page=250`).toContain("per_page=250");
    }
    expect(BRIEF, "brief states coin_ids is client-side only").toMatch(
      /coin_ids.*(never sent|client-side only)/,
    );
    expect(PRD, "PRD states coin_ids is never sent").toMatch(
      /coin_ids.*(never sent|client-side only)/,
    );
  });
});
