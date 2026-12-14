import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const TSX_CLI = join(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const SENTINEL_KEY = "TOOLING-TEST-SENTINEL-7f3a";
const MISSING = ["clean-chain", "zero-history", "truncated-trail"];

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function cleanEnv(extra: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.COINGECKO_API_KEY;
  delete env.COINGECKO_BASE_URL;
  env.FOOTING_SKIP_DOTENV = "1";
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

async function runCli(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [TSX_CLI, script, ...args],
      { env, timeout: 120000 },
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

function tmpDb(): { path: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "footing-seed-offline-"));
  return { path: join(dir, "t.sqlite"), dir };
}

describe("seed:fixtures offline", () => {
  it("seeds the witnessed scenarios with expect.verdict and a coverage line", async () => {
    const { path, dir } = tmpDb();
    try {
      const result = await runCli(
        "scripts/seed-fixture-db.ts",
        [],
        cleanEnv({ FOOTING_DB_PATH: path, COINGECKO_API_KEY: SENTINEL_KEY }),
      );
      expect(result.code).toBe(0);
      const db = new DatabaseSync(path);
      try {
        const snapshots = (
          db.prepare("SELECT COUNT(*) AS n FROM snapshots").get() as {
            n: number;
          }
        ).n;
        expect(snapshots).toBeGreaterThanOrEqual(4);
        const verdicts = (
          db.prepare("SELECT verdict, COUNT(*) AS n FROM verdicts GROUP BY verdict").all() as Array<{
            verdict: string;
            n: number;
          }>
        );
        const byVerdict = new Map(verdicts.map((v) => [v.verdict, v.n]));
        expect(byVerdict.get("anomalous")).toBe(4);
        expect(byVerdict.get("unverifiable")).toBe(5);
        expect(snapshots).toBe(9);
      } finally {
        db.close();
      }
      for (const name of ["broken-chain", "price-band", "cost-basis"]) {
        const text = readFileSync(
          join(process.cwd(), "fixtures/scenarios", `${name}.json`),
          "utf-8",
        );
        const parsed = JSON.parse(text) as {
          expect?: { verdict?: unknown };
        };
        expect(parsed.expect?.verdict).toBe("anomalous");
        expect(text).not.toContain(SENTINEL_KEY);
      }
      {
        const text = readFileSync(
          join(process.cwd(), "fixtures/scenarios", "chain-unavailable.json"),
          "utf-8",
        );
        const parsed = JSON.parse(text) as {
          expect?: { verdict?: unknown; fired?: unknown };
          chain?: { status?: unknown };
          fetch?: { errors?: Array<{ scope?: unknown }> };
        };
        expect(parsed.expect?.verdict).toBe("unverifiable");
        expect(parsed.chain?.status).toBe("error");
        expect(
          (parsed.fetch?.errors ?? []).some((e) => e.scope === "chain"),
        ).toBe(true);
        expect(text).not.toContain(SENTINEL_KEY);
      }
      for (const name of MISSING) {
        expect(result.stdout).toContain(name);
      }
      expect(result.stdout).toContain("not present in the recordings");
      expect(`${result.stdout}${result.stderr}`).not.toContain(SENTINEL_KEY);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is idempotent: a second run stores no new snapshots", async () => {
    const { path, dir } = tmpDb();
    try {
      const env = cleanEnv({ FOOTING_DB_PATH: path });
      const first = await runCli("scripts/seed-fixture-db.ts", [], env);
      expect(first.code).toBe(0);
      const count = (dbPath: string): number => {
        const db = new DatabaseSync(dbPath);
        try {
          return (
            db.prepare("SELECT COUNT(*) AS n FROM snapshots").get() as {
              n: number;
            }
          ).n;
        } finally {
          db.close();
        }
      };
      const before = count(path);
      const second = await runCli("scripts/seed-fixture-db.ts", [], env);
      expect(second.code).toBe(0);
      expect(count(path)).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("fixtures:catalog offline", () => {
  it("reads the recordings and prints the entity x R1-R5 matrix", async () => {
    const result = await runCli(
      "scripts/catalog-fixtures.ts",
      [],
      cleanEnv({ COINGECKO_API_KEY: SENTINEL_KEY }),
    );
    expect(result.code).toBe(0);
    const lines = result.stdout.split("\n").filter((l) => l.trim().length > 0);
    expect(lines[0]).toBe("entity\tverdict\tR1\tR2\tR3\tR4\tR5");
    const rows = lines.slice(1).filter((l) => !l.startsWith("unresolved:"));
    const dataRows = rows.filter((l) => !l.startsWith("coverage:"));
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
      expect(entity).toBeTruthy();
      const want = expected[entity as string];
      expect(want, `unexpected entity ${entity}`).toBeDefined();
      expect(verdict).toBe(want?.[0]);
      expect(r1).toBe(want?.[1]);
    }
    expect(result.stdout).toContain("unresolved: 16 (never guessed)");
    for (const name of MISSING) {
      expect(result.stdout).toContain(name);
    }
    expect(result.stdout).not.toContain(SENTINEL_KEY);
    expect(result.stderr).not.toContain(SENTINEL_KEY);
  });
});

describe("watch --once offline", () => {
  it("records two runs with a stable snapshot count under a frozen clock", async () => {
    const { path, dir } = tmpDb();
    const clock = "2026-12-07T19:02:21.000Z";
    try {
      const base = [
        "src/cli.ts",
        "watch",
        "--once",
        "--fixture-dir",
        "fixtures/recorded",
        "--clock",
        clock,
      ];
      const env = cleanEnv({
        FOOTING_DB_PATH: path,
        COINGECKO_API_KEY: SENTINEL_KEY,
      });
      const first = await runCli(base[0] as string, base.slice(1), env);
      expect(first.code).toBe(0);
      const second = await runCli(base[0] as string, base.slice(1), env);
      expect(second.code).toBe(0);
      const db = new DatabaseSync(path);
      try {
        const runs = (
          db.prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number }
        ).n;
        const snapshots = (
          db.prepare("SELECT COUNT(*) AS n FROM snapshots").get() as {
            n: number;
          }
        ).n;
        expect(runs).toBe(2);
        expect(snapshots).toBe(8);
      } finally {
        db.close();
      }
      expect(`${first.stdout}${first.stderr}`).not.toContain(SENTINEL_KEY);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires --once and refuses live runs without a key", async () => {
    const noFlag = await runCli("src/cli.ts", ["watch"], cleanEnv({}));
    expect(noFlag.code).not.toBe(0);
    const noKey = await runCli(
      "src/cli.ts",
      ["watch", "--once"],
      cleanEnv({}),
    );
    expect(noKey.code).not.toBe(0);
    expect(noKey.stderr).toContain("COINGECKO_API_KEY");
  });
});

describe("scenario files on disk", () => {
  it("every committed scenario carries expect.verdict and no synthetic marker", () => {
    const dir = join(process.cwd(), "fixtures/scenarios");
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const file of files) {
      const parsed = JSON.parse(
        readFileSync(join(dir, file), "utf-8"),
      ) as Record<string, unknown>;
      const expectBlock = parsed["expect"] as
        | Record<string, unknown>
        | undefined;
      expect(typeof expectBlock?.["verdict"]).toBe("string");
      expect(parsed["synthetic"]).toBeUndefined();
    }
  });
});
