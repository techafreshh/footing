import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const TSX_CLI = join(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const PLAN_PATH = join(process.cwd(), "fixtures/record-plan.json");

async function runCatalog(
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [TSX_CLI, "scripts/catalog-fixtures.ts", ...args],
      { timeout: 60000 },
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === "number" ? e.code : 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

function listFilesRecursive(dir: string, found: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      listFilesRecursive(full, found);
    } else if (entry.endsWith(".ts")) {
      found.push(full);
    }
  }
}

describe("fixtures:catalog", () => {
  it("prints an entity x rule matrix derived from the committed recordings", async () => {
    const result = await runCatalog([]);
    expect(result.code).toBe(0);
    const lines = result.stdout.split("\n").filter((l) => l.trim().length > 0);
    expect(lines[0]).toBe("entity\tverdict\tR1\tR2\tR3\tR4\tR5");
    const dataRows = lines
      .slice(1)
      .filter((l) => !l.startsWith("unresolved:") && !l.startsWith("coverage:"));
    expect(dataRows).toHaveLength(8);
    // Post coin-filter finding: 4 anomalous, 4 unverifiable; R1 fires only
    // where the SOL chain itself breaks (defi-dev, forward-industries).
    const expected: Record<string, [string, string]> = {
      "bitgo-holdings": ["anomalous", "not_applicable"],
      "defi-dev": ["anomalous", "fire"],
      "defi-technologies": ["unverifiable", "pass"],
      devvstream: ["unverifiable", "not_applicable"],
      digitalx: ["unverifiable", "pass"],
      "exodus-movement": ["unverifiable", "pass"],
      "forward-industries": ["anomalous", "fire"],
      "galaxy-digital-holdings-ltd": ["anomalous", "pass"],
    };
    for (const row of dataRows) {
      const [entity, verdict, r1] = row.split("\t");
      const want = expected[entity as string];
      expect(want, `unexpected entity ${entity}`).toBeDefined();
      expect(verdict).toBe(want?.[0]);
      expect(r1).toBe(want?.[1]);
    }
    expect(result.stdout).toContain("unresolved: 16 (never guessed)");
    for (const name of ["clean-chain", "zero-history", "truncated-trail"]) {
      expect(result.stdout).toContain(name);
    }
  });

  it("fails with a no recordings message on an empty directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "footing-catalog-empty-"));
    try {
      const result = await runCatalog(["--dir", dir]);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("no recordings");
      expect(result.stderr).not.toMatch(/at .*\(.*:\d+:\d+\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("fixtures/record-plan.json", () => {
  it("targets the solana coin and both treasury listings", () => {
    const plan = JSON.parse(readFileSync(PLAN_PATH, "utf-8")) as unknown as {
      coin: string;
      requests: Array<{ path?: string }>;
    };
    expect(plan.coin).toBe("solana");
    const text = JSON.stringify(plan);
    expect(text).toContain("companies/public_treasury/solana");
    expect(text).toContain("governments/public_treasury/solana");
  });
});

describe("no live CoinGecko calls in tests", () => {
  it("mentions the live host only in the declared mock-host constant", () => {
    const needle = ["pro-api", "coingecko.com"].join(".");
    const files: string[] = [];
    listFilesRecursive(join(process.cwd(), "tests"), files);
    const offenders: string[] = [];
    for (const file of files) {
      const lines = readFileSync(file, "utf-8").split("\n");
      lines.forEach((line, index) => {
        if (line.includes(needle) && !line.includes("LIVE_HOST_DOC")) {
          offenders.push(`${file}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
