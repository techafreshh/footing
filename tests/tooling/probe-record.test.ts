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

const D1_SEC = 1700000000;
const D1_MS = 1700000000000;
const D2_SEC = 1700086400;

function historyFor(entity: string, page: number, perPage: number): unknown[] | null {
  const safePerPage =
    Number.isFinite(perPage) && perPage > 0 && perPage <= 1000 ? perPage : 2;
  if (entity === "acme") {
    if (page === 1) {
      const items: unknown[] = [];
      for (let i = 0; i < safePerPage; i += 1) {
        if (i === 0) {
          items.push({
            transaction_date: D1_SEC,
            holding_net_change: 10,
            holding_balance: 10,
          });
        } else if (i === 1) {
          items.push({
            transaction_date: D1_MS,
            holding_net_change: -5,
            holding_balance: 5,
          });
        } else {
          items.push({
            transaction_date: D1_SEC,
            holding_net_change: 1,
            holding_balance: 1,
          });
        }
      }
      return items;
    }
    if (page === 2) {
      return [
        {
          transaction_date: D2_SEC,
          holding_net_change: 3,
          holding_balance: 8,
        },
      ];
    }
    return [];
  }
  if (entity === "fallback-corp") {
    if (page === 1) {
      return [
        {
          transaction_date: D2_SEC,
          holding_net_change: 7,
          holding_balance: 7,
        },
      ];
    }
    return [];
  }
  return null;
}

async function startMock(opts?: {
  prefix?: string;
  companiesStatus?: number;
}): Promise<MockState> {
  const prefix = opts?.prefix ?? "";
  const companiesStatus = opts?.companiesStatus ?? 200;
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://mock");
    const path =
      prefix !== "" && url.pathname.startsWith(prefix)
        ? url.pathname.slice(prefix.length)
        : url.pathname;
    requests.push(`${req.method} ${url.pathname}${url.search}`);
    if (req.headers["x-cg-pro-api-key"] !== SENTINEL_KEY) {
      jsonBody(res, 401, { error: "unauthorized" });
      return;
    }
    res.setHeader("x-ratelimit-limit", "500");
    res.setHeader("x-ratelimit-remaining", "499");
    if (path === "/entities/list") {
      jsonBody(res, 200, [
        { id: "acme", name: "Acme" },
        { id: "fallback-corp", name: "fallback corp" },
      ]);
      return;
    }
    if (path === "/companies/public_treasury/solana") {
      jsonBody(
        res,
        companiesStatus,
        companiesStatus === 200
          ? [
              { id: "acme", name: "Acme" },
              { name: "Fallback Corp" },
            ]
          : { error: "not found" },
      );
      return;
    }
    if (path === "/governments/public_treasury/solana") {
      jsonBody(res, 200, [{ name: "Ghost Gov" }]);
      return;
    }
    const history = path.match(
      /^\/public_treasury\/([^/]+)\/transaction_history$/,
    );
    if (history !== null) {
      const entity = decodeURIComponent(history[1] ?? "");
      if (entity === "__footing_probe_missing__") {
        jsonBody(res, 404, { error: "not found" });
        return;
      }
      const page = Number(url.searchParams.get("page") ?? "1");
      const perPage = Number(url.searchParams.get("per_page") ?? "2");
      const body = historyFor(
        entity,
        Number.isFinite(page) ? page : 1,
        Number.isFinite(perPage) ? perPage : 2,
      );
      if (body === null) {
        jsonBody(res, 404, { error: "unknown entity" });
        return;
      }
      jsonBody(res, 200, body);
      return;
    }
    if (path === "/coins/solana/history") {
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

async function startProbeMock(opts: {
  companies: unknown;
  entities: unknown;
  governments: unknown;
}): Promise<MockState> {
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
      jsonBody(res, 200, opts.entities);
      return;
    }
    if (url.pathname === "/companies/public_treasury/solana") {
      jsonBody(res, 200, opts.companies);
      return;
    }
    if (url.pathname === "/governments/public_treasury/solana") {
      jsonBody(res, 200, opts.governments);
      return;
    }
    const history = url.pathname.match(
      /^\/public_treasury\/([^/]+)\/transaction_history$/,
    );
    if (history !== null) {
      const entity = decodeURIComponent(history[1] ?? "");
      if (entity === "__footing_probe_missing__") {
        jsonBody(res, 404, { error: "not found" });
        return;
      }
      const rows = Array.isArray(opts.entities)
        ? (opts.entities as Array<Record<string, unknown>>)
        : [];
      const known = rows.some((row) => row["id"] === entity);
      if (!known) {
        jsonBody(res, 404, { error: "unknown entity" });
        return;
      }
      const page = Number(url.searchParams.get("page") ?? "1");
      if (page === 2) {
        jsonBody(res, 200, [
          { transaction_date: D2_SEC, holding_net_change: 3 },
        ]);
        return;
      }
      jsonBody(res, 200, [
        { transaction_date: D1_SEC, holding_net_change: 10 },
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

function writeTempPlan(
  dir: string,
  overrides?: { per_page?: number; max_pages?: number; price_dates?: string[] },
): string {
  const plan = {
    coin: "solana",
    per_page: overrides?.per_page ?? 2,
    max_pages: overrides?.max_pages ?? 5,
    ...(overrides?.price_dates !== undefined
      ? { price_dates: overrides.price_dates }
      : {}),
    requests: [
      { id: "entities-list", method: "GET", path: "/entities/list?coin_ids=solana" },
      {
        id: "companies-solana",
        method: "GET",
        path: "/companies/public_treasury/solana",
      },
      {
        id: "governments-solana",
        method: "GET",
        path: "/governments/public_treasury/solana",
      },
      {
        id: "history-companies",
        method: "GET",
        path: "/public_treasury/{entity_id}/transaction_history",
        entity_ref: { from: "companies-solana", strategy: "all" },
        paginate: true,
      },
      {
        id: "history-governments",
        method: "GET",
        path: "/public_treasury/{entity_id}/transaction_history",
        entity_ref: { from: "governments-solana", strategy: "all" },
        paginate: true,
      },
    ],
  };
  const file = join(dir, "plan.json");
  writeFileSync(file, `${JSON.stringify(plan, null, 2)}\n`, "utf-8");
  return file;
}

const REQUIRED_ENTRY_KEYS = [
  "body_sha256",
  "content_type",
  "file",
  "recorded_at",
  "status",
  "tool_version",
  "url",
];

function assertEntryShape(
  entries: Record<string, Record<string, unknown>>,
  id: string,
): void {
  const entry = entries[id] as Record<string, unknown>;
  expect(entry, `manifest entry ${id}`).toBeDefined();
  for (const key of REQUIRED_ENTRY_KEYS) {
    expect(entry[key], `${id}.${key}`).toBeDefined();
  }
  const allowed = new Set([
    ...REQUIRED_ENTRY_KEYS,
    "entity_id",
    "page",
    "cap_limited",
    "unresolved",
  ]);
  for (const key of Object.keys(entry)) {
    expect(allowed.has(key), `${id} unexpected key ${key}`).toBe(true);
  }
  expect(entry["status"]).toBe(200);
  expect(typeof entry["url"]).toBe("string");
  expect(typeof entry["content_type"]).toBe("string");
  expect(typeof entry["body_sha256"]).toBe("string");
  expect(typeof entry["recorded_at"]).toBe("string");
  expect(typeof entry["tool_version"]).toBe("string");
  expect(typeof entry["file"]).toBe("string");
  const bodyText = readFileSync(entry["file"] as string, "utf-8");
  expect(sha256Hex(bodyText)).toBe(entry["body_sha256"]);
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

  it("falls back to entities/list name match for history pages 1 and 2", async () => {
    const fallback = await startProbeMock({
      companies: [
        {
          name: "Fallback Corp",
          symbol: "FBC",
          country: "US",
          total_holdings: 5,
          total_entry_value_usd: 50,
          total_current_value_usd: 60,
          percentage_of_total_supply: 0.01,
        },
      ],
      entities: [
        { id: "fallback-corp", symbol: "FBC", name: "fallback corp", country: "US", figi: "BBG000" },
      ],
      governments: [{ name: "Ghost Gov" }],
    });
    const dir = tmpRoot("footing-probe-fallback-");
    try {
      const out = join(dir, "api-probe.md");
      const result = await runCli(
        "scripts/probe-api.ts",
        ["--out", out, "--base-url", fallback.baseUrl],
        cleanEnv({ COINGECKO_API_KEY: SENTINEL_KEY }),
      );
      expect(result.code).toBe(0);
      const historyHits = fallback.requests.filter((r) =>
        r.includes("/public_treasury/fallback-corp/transaction_history"),
      );
      expect(historyHits.some((r) => r.includes("page=1"))).toBe(true);
      expect(historyHits.some((r) => r.includes("page=2"))).toBe(true);
      const doc = readFileSync(out, "utf-8");
      expect(doc.split("\n").some((line) => line.trim() === "probe_gate: passed")).toBe(true);
      for (const marker of ["Top-level keys:", "First-row keys:", "Row count:"]) {
        expect(doc).toContain(marker);
      }
      expect(doc).toContain("live companies listing currently has no entity IDs");
      expect(doc).toContain("exact name matching is the only resolution path");
      expect(doc).not.toContain(SENTINEL_KEY);
      expect(doc).not.toContain("TOOLING-TEST-SENTINEL");
    } finally {
      await fallback.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still writes the document with FAILED when no entity resolves", async () => {
    const stuck = await startProbeMock({
      companies: [
        {
          name: "Nope Corp",
          symbol: "NOPE",
          country: "US",
          total_holdings: 1,
          total_entry_value_usd: 10,
          total_current_value_usd: 11,
          percentage_of_total_supply: 0.001,
        },
      ],
      entities: [{ id: "other", symbol: "OTH", name: "Other", country: "US", figi: "BBG999" }],
      governments: [{ name: "Ghost Gov" }],
    });
    const dir = tmpRoot("footing-probe-unresolved-");
    try {
      const out = join(dir, "api-probe.md");
      const result = await runCli(
        "scripts/probe-api.ts",
        ["--out", out, "--base-url", stuck.baseUrl],
        cleanEnv({ COINGECKO_API_KEY: SENTINEL_KEY }),
      );
      expect(result.code).not.toBe(0);
      expect(existsSync(out)).toBe(true);
      const doc = readFileSync(out, "utf-8");
      expect(doc.split("\n").some((line) => line.trim() === "probe_gate: passed")).toBe(false);
      expect(doc).toContain("probe_gate: FAILED");
      for (const marker of ["Top-level keys:", "First-row keys:", "Row count:"]) {
        expect(doc).toContain(marker);
      }
      expect(doc).not.toContain(SENTINEL_KEY);
      const recordOut = join(dir, "recorded");
      const recordManifest = join(dir, "manifest.json");
      const refused = await runCli(
        "scripts/record-fixtures.ts",
        [
          "--plan",
          PLAN_PATH,
          "--out",
          recordOut,
          "--manifest",
          recordManifest,
          "--probe-file",
          out,
          "--base-url",
          stuck.baseUrl,
        ],
        cleanEnv({ COINGECKO_API_KEY: SENTINEL_KEY }),
      );
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain("probe_gate: passed");
    } finally {
      await stuck.close();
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

  it("expands all entities with one entry per page and one price per date", async () => {
    const dir = tmpRoot("footing-record-expand-");
    try {
      const out = join(dir, "recorded");
      const manifest = join(dir, "manifest.json");
      const gate = join(dir, "gate.md");
      writeFileSync(gate, "notes\nprobe_gate: passed\n", "utf-8");
      const planFile = writeTempPlan(dir, { per_page: 2, max_pages: 5 });
      const args = [
        "--plan",
        planFile,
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
      expect(mock.requests.length).toBeGreaterThan(0);

      const entries = JSON.parse(
        readFileSync(manifest, "utf-8"),
      ) as Record<string, Record<string, unknown>>;
      const ids = Object.keys(entries);
      for (const expected of [
        "entities-list",
        "companies-solana",
        "governments-solana",
        "history-companies-acme-p1",
        "history-companies-acme-p2",
        "history-companies-fallback-corp-p1",
        "price-14-11-2023",
        "price-15-11-2023",
      ]) {
        expect(ids, `manifest contains ${expected}`).toContain(expected);
      }
      expect(ids).toContain("history-governments--unresolved--0");
      expect(ids.filter((id) => id.startsWith("price-")).sort()).toEqual(
        ["price-14-11-2023", "price-15-11-2023"],
      );
      for (const id of ids) {
        assertEntryShape(entries, id);
      }
      const historyIds = ids.filter((id) => id.startsWith("history-companies-"));
      expect(historyIds.sort()).toEqual(
        [
          "history-companies-acme-p1",
          "history-companies-acme-p2",
          "history-companies-fallback-corp-p1",
        ].sort(),
      );
      const historyRequests = mock.requests.filter((r) =>
        r.includes("/public_treasury/") && r.includes("transaction_history"),
      );
      expect(historyRequests.length).toBe(3);
      for (const r of historyRequests) {
        expect(r.toLowerCase()).toMatch(/acme|fallback-corp/);
      }
      expect(
        historyRequests.some((r) => r.toLowerCase().includes("ghost")),
      ).toBe(false);

      const leaked: string[] = [];
      const scan = (text: string, where: string): void => {
        if (text.includes(SENTINEL_KEY)) {
          leaked.push(where);
        }
      };
      scan(readFileSync(manifest, "utf-8"), manifest);
      for (const id of ids) {
        const file = entries[id]!["file"] as string;
        scan(readFileSync(file, "utf-8"), file);
      }
      expect(leaked).toEqual([]);
      expect(mock.baseUrl).not.toContain(LIVE_HOST_DOC);

      mock.requests.length = 0;
      const second = await runCli("scripts/record-fixtures.ts", args, env);
      expect(second.code).toBe(0);
      expect(mock.requests.length).toBe(0);
      const rerun = JSON.parse(readFileSync(manifest, "utf-8")) as Record<
        string,
        Record<string, unknown>
      >;
      expect(Object.keys(rerun).sort()).toEqual(ids.sort());
      for (const id of ids) {
        expect(rerun[id]!["recorded_at"]).toBe(entries[id]!["recorded_at"]);
      }

      const forced = await runCli(
        "scripts/record-fixtures.ts",
        [...args, "--force"],
        env,
      );
      expect(forced.code).toBe(0);
      expect(mock.requests.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves a base URL path prefix such as /api/v3", async () => {
    const prefixed = await startMock({ prefix: "/api/v3" });
    const dir = tmpRoot("footing-record-prefix-");
    try {
      const out = join(dir, "recorded");
      const manifest = join(dir, "manifest.json");
      const gate = join(dir, "gate.md");
      writeFileSync(gate, "probe_gate: passed\n", "utf-8");
      const planFile = writeTempPlan(dir, { per_page: 2, max_pages: 5 });
      const result = await runCli(
        "scripts/record-fixtures.ts",
        [
          "--plan",
          planFile,
          "--out",
          out,
          "--manifest",
          manifest,
          "--probe-file",
          gate,
          "--base-url",
          `${prefixed.baseUrl}/api/v3`,
        ],
        cleanEnv({ COINGECKO_API_KEY: SENTINEL_KEY }),
      );
      expect(result.code).toBe(0);
      const entries = JSON.parse(readFileSync(manifest, "utf-8")) as Record<
        string,
        Record<string, unknown>
      >;
      for (const [id, entry] of Object.entries(entries)) {
        expect(
          String(entry["url"]).startsWith(`${prefixed.baseUrl}/api/v3/`),
          `${id} keeps /api/v3`,
        ).toBe(true);
        assertEntryShape(entries, id);
      }
      expect(
        prefixed.requests.some((r) => r.startsWith("GET /api/v3/entities/list")),
      ).toBe(true);
      expect(
        prefixed.requests.some((r) => r.includes("/api/v3/coins/solana/history")),
      ).toBe(true);
      expect(prefixed.requests.every((r) => !r.includes("/api/v3//"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await prefixed.close();
    }
  });

  it("exits nonzero and stops when a required listing is non-2xx", async () => {
    const broken = await startMock({ companiesStatus: 404 });
    const dir = tmpRoot("footing-record-listing404-");
    try {
      const out = join(dir, "recorded");
      const manifest = join(dir, "manifest.json");
      const gate = join(dir, "gate.md");
      writeFileSync(gate, "probe_gate: passed\n", "utf-8");
      const planFile = writeTempPlan(dir, { per_page: 2, max_pages: 5 });
      const result = await runCli(
        "scripts/record-fixtures.ts",
        [
          "--plan",
          planFile,
          "--out",
          out,
          "--manifest",
          manifest,
          "--probe-file",
          gate,
          "--base-url",
          broken.baseUrl,
        ],
        cleanEnv({ COINGECKO_API_KEY: SENTINEL_KEY }),
      );
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("companies-solana");
      expect(result.stderr).toContain("404");
      expect(
        broken.requests.some((r) => r.includes("transaction_history")),
      ).toBe(false);
      expect(
        broken.requests.some((r) => r.includes("/coins/solana/history")),
      ).toBe(false);
      const entries = JSON.parse(readFileSync(manifest, "utf-8")) as Record<
        string,
        Record<string, unknown>
      >;
      expect(entries["companies-solana"]?.["status"]).toBe(404);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await broken.close();
    }
  });

  it("marks unresolvable listings unresolved without history requests", async () => {
    const dir = tmpRoot("footing-record-unresolved-");
    try {
      const out = join(dir, "recorded");
      const manifest = join(dir, "manifest.json");
      const gate = join(dir, "gate.md");
      writeFileSync(gate, "probe_gate: passed\n", "utf-8");
      const planFile = writeTempPlan(dir, { per_page: 2, max_pages: 5 });
      const args = [
        "--plan",
        planFile,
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
      const result = await runCli("scripts/record-fixtures.ts", args, env);
      expect(result.code).toBe(0);
      const entries = JSON.parse(
        readFileSync(manifest, "utf-8"),
      ) as Record<string, Record<string, unknown>>;
      const markers = Object.keys(entries).filter((id) =>
        id.includes("--unresolved--"),
      );
      expect(markers.length).toBeGreaterThan(0);
      for (const marker of markers) {
        expect(entries[marker]!["unresolved"]).toBe(true);
        assertEntryShape(entries, marker);
      }
      const historyHits = mock.requests.filter(
        (r) =>
          r.includes("/public_treasury/") &&
          r.includes("transaction_history"),
      );
      expect(historyHits.length).toBeGreaterThan(0);
      for (const hit of historyHits) {
        expect(hit.toLowerCase()).not.toContain("ghost");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks cap_limited when history exceeds max_pages", async () => {
    const dir = tmpRoot("footing-record-cap-");
    try {
      const out = join(dir, "recorded");
      const manifest = join(dir, "manifest.json");
      const gate = join(dir, "gate.md");
      writeFileSync(gate, "probe_gate: passed\n", "utf-8");
      const planFile = writeTempPlan(dir, { per_page: 2, max_pages: 1 });
      const args = [
        "--plan",
        planFile,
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
      const result = await runCli("scripts/record-fixtures.ts", args, env);
      expect(result.code).toBe(0);
      const entries = JSON.parse(
        readFileSync(manifest, "utf-8"),
      ) as Record<string, Record<string, unknown>>;
      const capped = Object.entries(entries).filter(
        ([, entry]) => entry["cap_limited"] === true,
      );
      expect(capped.length).toBeGreaterThan(0);
      for (const [id] of capped) {
        expect(id).toMatch(/^history-.*-p1$/);
        assertEntryShape(entries, id);
        expect(existsSync(entries[id]!["file"] as string)).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records the committed plan with derived prices and no fixed dates", async () => {
    const plan = JSON.parse(readFileSync(PLAN_PATH, "utf-8")) as {
      price_dates?: string[];
      requests: Array<{
        id: string;
        entity_ref?: { strategy?: string };
        paginate?: boolean;
      }>;
    };
    const byId = new Map(plan.requests.map((r) => [r.id, r]));
    expect(byId.get("history-companies")?.entity_ref?.strategy).toBe("all");
    expect(byId.get("history-governments")?.entity_ref?.strategy).toBe("all");
    expect(byId.get("history-companies")?.paginate).toBe(true);
    expect(byId.get("history-governments")?.paginate).toBe(true);
    expect(plan.price_dates ?? []).toEqual([]);

    const dir = tmpRoot("footing-record-committed-");
    try {
      const out = join(dir, "recorded");
      const manifest = join(dir, "manifest.json");
      const gate = join(dir, "gate.md");
      writeFileSync(gate, "probe_gate: passed\n", "utf-8");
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
      const result = await runCli("scripts/record-fixtures.ts", args, env);
      expect(result.code).toBe(0);
      const entries = JSON.parse(
        readFileSync(manifest, "utf-8"),
      ) as Record<string, Record<string, unknown>>;
      const ids = Object.keys(entries);
      expect(ids).toContain("history-companies-acme-p1");
      expect(ids).toContain("history-companies-acme-p2");
      expect(ids.filter((id) => id.startsWith("price-")).sort()).toEqual(
        ["price-14-11-2023", "price-15-11-2023"],
      );
      for (const id of ids) {
        assertEntryShape(entries, id);
      }
      const leaked: string[] = [];
      if (readFileSync(manifest, "utf-8").includes(SENTINEL_KEY)) {
        leaked.push(manifest);
      }
      for (const id of ids) {
        const file = entries[id]!["file"] as string;
        if (readFileSync(file, "utf-8").includes(SENTINEL_KEY)) {
          leaked.push(file);
        }
      }
      expect(leaked).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
