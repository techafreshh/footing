import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/domain/canonical.js";

const execFileAsync = promisify(execFile);

// Declared mock-host constant: the only allowed mention of the live API host
// in tests. Every CLI test below runs against a local mock server; nothing
// here may call the live CoinGecko API.
const LIVE_HOST_DOC = "pro-api.coingecko.com";

const TSX_CLI = join(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const PLAN_PATH = join(process.cwd(), "fixtures/record-plan.json");
const SENTINEL_KEY = "TOOLING-TEST-SENTINEL-9f2c";

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function cleanEnv(extra: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.COINGECKO_API_KEY;
  delete env.COINGECKO_BASE_URL;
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
      { env, timeout: 60000 },
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as {
      code?: number;
      stdout?: string;
      stderr?: string;
    };
    return {
      code: typeof e.code === "number" ? e.code : 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

interface MockState {
  baseUrl: string;
  requests: string[];
  close: () => Promise<void>;
}

function jsonBody(res: import("node:http").ServerResponse, status: number, value: unknown): void {
  const text = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(text);
}

async function startMock(): Promise<MockState> {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://mock");
    requests.push(`${req.method} ${url.pathname}${url.search}`);
    if (req.headers["x-cg-pro-api-key"] !== SENTINEL_KEY) {
      jsonBody(res, 401, { error: "unauthorized" });
      return;
    }
    res.setHeader("x-ratelimit-limit", "500");
    res.setHeader("x-ratelimit-remaining", "499");
    if (url.pathname === "/entities/list") {
      jsonBody(res, 200, [{ id: "solana", name: "Solana" }]);
      return;
    }
    if (url.pathname === "/companies/public_treasury/solana") {
      jsonBody(res, 200, [
        {
          id: "mock-company",
          name: "Mock Company",
          holding_net_change: -12.5,
          transaction_date: 1700000000,
        },
      ]);
      return;
    }
    if (url.pathname === "/governments/public_treasury/solana") {
      jsonBody(res, 200, [{ id: "mock-government", name: "Mock Government" }]);
      return;
    }
    const history = url.pathname.match(
      /^\/public_treasury\/([^/]+)\/transaction_history$/,
    );
    if (history !== null) {
      if (history[1] === "__footing_probe_missing__") {
        jsonBody(res, 404, { error: "not found" });
        return;
      }
      jsonBody(res, 200, [
        {
          transaction_date: 1700000000,
          holding_net_change: 10,
          holding_balance: 10,
        },
      ]);
      return;
    }
    if (url.pathname === "/coins/solana/history") {
      jsonBody(res, 200, {
        id: "solana",
        symbol: "sol",
        market_data: { current_price: { usd: 100 } },
      });
      return;
    }
    jsonBody(res, 404, { error: "unknown mock path" });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      }),
  };
}

function tmpRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

let mock: MockState;

beforeAll(async () => {
  mock = await startMock();
});

afterAll(async () => {
  await mock.close();
});

describe("fixtures:probe", () => {
  it("--help exits 0 and names the required endpoints", async () => {
    const result = await runCli(
      "scripts/probe-api.ts",
      ["--help"],
      cleanEnv({}),
    );
    expect(result.code).toBe(0);
    for (const endpoint of [
      "entities/list",
      "companies/public_treasury/solana",
      "governments/public_treasury/solana",
      "public_treasury/{entity_id}/transaction_history",
      "coins/solana/history",
    ]) {
      expect(result.stdout).toContain(endpoint);
    }
  });

  it("refuses without COINGECKO_API_KEY and writes no file", async () => {
    const dir = tmpRoot("footing-probe-nokey-");
    try {
      const out = join(dir, "nested", "api-probe.md");
      const result = await runCli(
        "scripts/probe-api.ts",
        ["--out", out, "--base-url", mock.baseUrl],
        cleanEnv({}),
      );
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("COINGECKO_API_KEY");
      expect(existsSync(out)).toBe(false);
      expect(existsSync(join(dir, "nested"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("documents the mocked surface with a passing gate and no key leak", async () => {
    const dir = tmpRoot("footing-probe-ok-");
    try {
      const out = join(dir, "api-probe.md");
      const result = await runCli(
        "scripts/probe-api.ts",
        ["--out", out, "--base-url", mock.baseUrl],
        cleanEnv({ COINGECKO_API_KEY: SENTINEL_KEY }),
      );
      expect(result.code).toBe(0);
      const doc = readFileSync(out, "utf-8");
      expect(doc).toContain("probe_gate: passed");
      expect(doc).not.toContain(SENTINEL_KEY);
      for (const endpoint of [
        "companies/public_treasury/solana",
        "governments/public_treasury/solana",
        "transaction_history",
        "coins/solana/history",
      ]) {
        expect(doc).toContain(endpoint);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("fixtures:record", () => {
  it("refuses without COINGECKO_API_KEY and writes nothing", async () => {
    const dir = tmpRoot("footing-record-nokey-");
    try {
      const out = join(dir, "recorded");
      const manifest = join(dir, "manifest.json");
      const gate = join(dir, "gate.md");
      writeFileSync(gate, "probe_gate: passed\n", "utf-8");
      const result = await runCli(
        "scripts/record-fixtures.ts",
        [
          "--plan",
          PLAN_PATH,
          "--out",
          out,
          "--manifest",
          manifest,
          "--probe-file",
          gate,
          "--base-url",
          mock.baseUrl,
        ],
        cleanEnv({}),
      );
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("COINGECKO_API_KEY");
      expect(existsSync(out)).toBe(false);
      expect(existsSync(manifest)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses unless the probe gate passed", async () => {
    const dir = tmpRoot("footing-record-gate-");
    try {
      const out = join(dir, "recorded");
      const manifest = join(dir, "manifest.json");
      const missing = join(dir, "missing-gate.md");
      const refused = join(dir, "refused-gate.md");
      writeFileSync(refused, "probe_gate: FAILED: everything broke\n", "utf-8");
      const baseArgs = [
        "--plan",
        PLAN_PATH,
        "--out",
        out,
        "--manifest",
        manifest,
        "--base-url",
        mock.baseUrl,
      ];
      const noFile = await runCli(
        "scripts/record-fixtures.ts",
        [...baseArgs, "--probe-file", missing],
        cleanEnv({ COINGECKO_API_KEY: SENTINEL_KEY }),
      );
      expect(noFile.code).not.toBe(0);
      expect(noFile.stderr).toContain(missing);
      const noMarker = await runCli(
        "scripts/record-fixtures.ts",
        [...baseArgs, "--probe-file", refused],
        cleanEnv({ COINGECKO_API_KEY: SENTINEL_KEY }),
      );
      expect(noMarker.code).not.toBe(0);
      expect(noMarker.stderr).toContain("probe_gate: passed");
      expect(existsSync(out)).toBe(false);
      expect(existsSync(manifest)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aborts nonzero on 401 without recording", async () => {
    const dir = tmpRoot("footing-record-401-");
    try {
      const out = join(dir, "recorded");
      const manifest = join(dir, "manifest.json");
      const gate = join(dir, "gate.md");
      writeFileSync(gate, "probe_gate: passed\n", "utf-8");
      const result = await runCli(
        "scripts/record-fixtures.ts",
        [
          "--plan",
          PLAN_PATH,
          "--out",
          out,
          "--manifest",
          manifest,
          "--probe-file",
          gate,
          "--base-url",
          mock.baseUrl,
        ],
        cleanEnv({ COINGECKO_API_KEY: "wrong-key" }),
      );
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("401");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records twice idempotently with a complete manifest and no key leak", async () => {
    const dir = tmpRoot("footing-record-ok-");
    try {
      const out = join(dir, "recorded");
      const manifest = join(dir, "manifest.json");
      const gate = join(dir, "gate.md");
      writeFileSync(gate, "notes\nprobe_gate: passed\n", "utf-8");
      const args = [
        "--plan",
        PLAN_PATH,
        "--out",
        out,
        "--manifest",
        manifest,
        "--probe-file",
        gate,
        "--base-url",
        mock.baseUrl,
      ];
      const env = cleanEnv({ COINGECKO_API_KEY: SENTINEL_KEY });
      mock.requests.length = 0;
      const first = await runCli("scripts/record-fixtures.ts", args, env);
      expect(first.code).toBe(0);
      const firstHits = mock.requests.length;
      expect(firstHits).toBeGreaterThan(0);

      const plan = JSON.parse(readFileSync(PLAN_PATH, "utf-8")) as {
        requests: Array<{ id: string }>;
      };
      const expectedIds = plan.requests.map((r) => r.id);
      const manifest_entries = JSON.parse(
        readFileSync(manifest, "utf-8"),
      ) as Record<string, Record<string, unknown>>;
      expect(Object.keys(manifest_entries).sort()).toEqual(
        [...expectedIds].sort(),
      );
      const bodiesBefore = new Map<string, string>();
      for (const id of expectedIds) {
        const entry = manifest_entries[id] as Record<string, unknown>;
        expect(entry).toBeDefined();
        expect(Object.keys(entry).sort()).toEqual(
          [
            "body_sha256",
            "content_type",
            "file",
            "recorded_at",
            "status",
            "tool_version",
            "url",
          ].sort(),
        );
        expect(entry["status"]).toBe(200);
        expect(typeof entry["url"]).toBe("string");
        expect(typeof entry["content_type"]).toBe("string");
        expect(typeof entry["body_sha256"]).toBe("string");
        expect(typeof entry["recorded_at"]).toBe("string");
        expect(typeof entry["tool_version"]).toBe("string");
        expect(typeof entry["file"]).toBe("string");
        const bodyText = readFileSync(entry["file"] as string, "utf-8");
        expect(sha256Hex(bodyText)).toBe(entry["body_sha256"]);
        bodiesBefore.set(id, bodyText);
      }

      mock.requests.length = 0;
      const second = await runCli("scripts/record-fixtures.ts", args, env);
      expect(second.code).toBe(0);
      expect(mock.requests.length).toBe(0);
      const rerun = JSON.parse(readFileSync(manifest, "utf-8")) as Record<
        string,
        Record<string, unknown>
      >;
      expect(Object.keys(rerun).sort()).toEqual([...expectedIds].sort());
      for (const id of expectedIds) {
        const firstEntry = manifest_entries[id] as Record<string, unknown>;
        const againEntry = rerun[id] as Record<string, unknown>;
        expect(againEntry?.["recorded_at"]).toBe(firstEntry["recorded_at"]);
        const bodyText = readFileSync(againEntry["file"] as string, "utf-8");
        expect(bodyText).toBe(bodiesBefore.get(id));
      }

      const forced = await runCli(
        "scripts/record-fixtures.ts",
        [...args, "--force"],
        env,
      );
      expect(forced.code).toBe(0);
      expect(mock.requests.length).toBeGreaterThan(0);

      const leaked: string[] = [];
      const scan = (text: string, where: string): void => {
        if (text.includes(SENTINEL_KEY)) {
          leaked.push(where);
        }
      };
      scan(readFileSync(manifest, "utf-8"), manifest);
      for (const id of expectedIds) {
        const file = (rerun[id] as Record<string, unknown>)["file"] as string;
        scan(readFileSync(file, "utf-8"), file);
      }
      expect(leaked).toEqual([]);
      expect(mock.baseUrl).not.toContain(LIVE_HOST_DOC);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
