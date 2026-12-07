import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";
import { closeDatabase, openDatabase } from "../../src/db/database.js";
import { createApp } from "../../src/http/app.js";
import { storeSnapshotAndVerdict } from "../../src/services/verdict-service.js";
import { fixtureSnapshotClean } from "../fixtures.js";
import type { Snapshot } from "../../src/domain/types.js";

const execFileAsync = promisify(execFile);
const TSX_CLI = join(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const CLI = "src/cli.ts";

function cleanEnv(extra: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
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

function freshDbPath(): { path: string } {
  const dir = mkdtempSync(join(tmpdir(), "footing-cli-"));
  return { path: join(dir, "t.sqlite") };
}

function seedDb(path: string): { hash: string; entityId: string } {
  const db = openDatabase(path);
  try {
    const base = fixtureSnapshotClean();
    const snapshot: Snapshot = {
      ...base,
      entity: {
        id: "defi-development-corp",
        name: "DeFi Development Corp",
        coin: "solana",
        type: "company",
      },
    };
    const { hash } = storeSnapshotAndVerdict(db, snapshot);
    const second: Snapshot = {
      ...base,
      entity: { id: "alpha-corp", name: "Alpha Corp", coin: "solana", type: "company" },
    };
    storeSnapshotAndVerdict(db, second);
    return { hash, entityId: "defi-development-corp" };
  } finally {
    closeDatabase(db);
  }
}

async function runFooting(
  args: string[],
  dbPath: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [TSX_CLI, CLI, ...args, "--db", dbPath],
      { env: cleanEnv({}), timeout: 60000 },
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

describe("analyst CLI offline", () => {
  it("verdict and replay exit 0 with stdout equal to HTTP replay bytes", async () => {
    const { path } = freshDbPath();
    const { hash, entityId } = seedDb(path);
    const db = openDatabase(path);
    let httpBytes: string;
    try {
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request(`/verdict/${hash}`);
      expect(res.status).toBe(200);
      httpBytes = await res.text();
    } finally {
      closeDatabase(db);
    }

    const verdict = await runFooting(["verdict", entityId], path);
    expect(verdict.code).toBe(0);
    expect(verdict.stderr).toBe("");
    expect(verdict.stdout.trim()).toBe(httpBytes);

    const replay = await runFooting(["replay", hash], path);
    expect(replay.code).toBe(0);
    expect(replay.stderr).toBe("");
    expect(replay.stdout.trim()).toBe(httpBytes);
  });

  it("verdict for an unknown entity exits 3", async () => {
    const { path } = freshDbPath();
    seedDb(path);
    const result = await runFooting(["verdict", "no-such-entity-xyz"], path);
    expect(result.code).toBe(3);
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  it("replay of tampered bytes exits 4", async () => {
    const { path } = freshDbPath();
    const { hash } = seedDb(path);
    const db = openDatabase(path);
    try {
      db.exec(`UPDATE verdicts SET verdict_json = '{"tampered":true}' WHERE hash = '${hash}'`);
    } finally {
      closeDatabase(db);
    }
    const result = await runFooting(["replay", hash], path);
    expect(result.code).toBe(4);
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  it("entities and health work offline", async () => {
    const { path } = freshDbPath();
    seedDb(path);
    const entities = await runFooting(["entities", "--json"], path);
    expect(entities.code).toBe(0);
    const parsed = JSON.parse(entities.stdout) as {
      denominators: { tracked: number };
      entities: Array<{ id: string }>;
    };
    expect(parsed.denominators.tracked).toBe(2);
    expect(parsed.entities.map((e) => e.id).sort()).toEqual([
      "alpha-corp",
      "defi-development-corp",
    ]);
    const health = await runFooting(["health"], path);
    expect(health.code).toBe(0);
    const healthBody = JSON.parse(health.stdout) as { denominators: { tracked: number } };
    expect(healthBody.denominators.tracked).toBe(2);
    const report = await runFooting(["report"], path);
    expect(report.code).toBe(0);
    expect(report.stdout.length).toBeGreaterThan(0);
  });

  it("malformed inputs exit 2", async () => {
    const { path } = freshDbPath();
    seedDb(path);
    const badEntity = await runFooting(["verdict", "BAD_ID!!"], path);
    expect(badEntity.code).toBe(2);
    const badHash = await runFooting(["replay", "sha256:zzzz"], path);
    expect(badHash.code).toBe(2);
  });
});
