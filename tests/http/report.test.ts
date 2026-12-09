import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";
import { closeDatabase, openDatabase } from "../../src/db/database.js";
import { finishRun, insertRun } from "../../src/db/repository.js";
import { createApp } from "../../src/http/app.js";
import { REPORT_DISCLAIMER } from "../../src/http/report.js";
import { storeSnapshotAndVerdict } from "../../src/services/verdict-service.js";
import { fixtureSnapshotBrokenChain, fixtureSnapshotClean } from "../fixtures.js";
import type { Snapshot } from "../../src/domain/types.js";

const FORBIDDEN =
  /fraud|lied|lie|scam|stole|fake|manipulated|wrongdoing|embezzled|forged|guilty|crime|criminal|cover-up|cooked/i;

const THRESHOLD_KEYS = [
  "r1_balance_tolerance",
  "r2_price_band",
  "r3_cost_basis_tolerance",
  "r3_cost_basis_floor_usd",
  "r5_chain_tolerance_sol",
  "freshness_days",
];

function freshDb(): { db: DatabaseSync; path: string } {
  const path = join(mkdtempSync(join(tmpdir(), "footing-report-")), "test.sqlite");
  return { db: openDatabase(path), path };
}

function withEntity(base: Snapshot, id: string, name: string): Snapshot {
  return {
    ...base,
    entity: { id, name, coin: "solana", type: "company" },
  };
}

function seedEleven(db: DatabaseSync): void {
  const clean = fixtureSnapshotClean();
  const broken = fixtureSnapshotBrokenChain();
  const emptyTrail: Snapshot = { ...clean, transactions: [], prices: {} };
  const truncated: Snapshot = { ...clean, truncated: true };
  const chainError: Snapshot = {
    ...clean,
    chain: {
      status: "error",
      address: "11111111111111111111111111111111",
      total_lamports: null,
      slot: null,
    },
  };
  const rows: Array<[Snapshot, string, string]> = [
    [clean, "alpha-corp", "Alpha Corp"],
    [clean, "beta-corp", "Beta Corp"],
    [clean, "gamma-corp", "Gamma Corp"],
    [clean, "delta-corp", "Delta Corp"],
    [clean, "script-entity", "<script>alert('x')</script>"],
    [broken, "epsilon-corp", "Epsilon Corp"],
    [broken, "zeta-corp", "Zeta Corp"],
    [broken, "eta-corp", "Eta Corp"],
    [emptyTrail, "theta-corp", "Theta Corp"],
    [truncated, "iota-corp", "Iota Corp"],
    [chainError, "kappa-corp", "Kappa Corp"],
  ];
  for (const [snapshot, id, name] of rows) {
    storeSnapshotAndVerdict(db, withEntity(snapshot, id, name));
  }
  const started = "2026-12-07T19:02:21.000Z";
  const id = insertRun(db, started);
  finishRun(
    db,
    id,
    started,
    "2026-12-07T19:05:11.000Z",
    "ok",
    JSON.stringify({
      resolved: 11,
      unresolved: 3,
      verdicts: 11,
      snapshots: 11,
      fetchErrors: 0,
      enumeration_complete: true,
    }),
  );
}

describe("GET /report seeded 14 listed / 11 tracked / 3 unverifiable", () => {
  it("returns 200 text/html with both denominators, disclaimer, and escaped entity name", async () => {
    const { db } = freshDb();
    try {
      seedEleven(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/report");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const body = await res.text();
      expect(body).toContain("3 of 11");
      expect(body).toContain("11 of 14");
      expect(body).toContain("3 of 14 listed entities");
      expect(body).toContain("0 of 11 tracked entities publish");
      expect(body).not.toContain("lower bound");
      expect(body).toContain("FOOTING compares arithmetic");
      expect(body).toContain("not affiliated with Coingecko");
      expect(body).toContain("&lt;script&gt;");
      expect(body).not.toContain("<script>alert");
      expect(body).not.toContain("<script>");
    } finally {
      closeDatabase(db);
    }
  });

  it("sets CSP default-src none and no-store cache", async () => {
    const { db } = freshDb();
    try {
      seedEleven(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/report");
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(res.headers.get("cache-control")).toContain("no-store");
    } finally {
      closeDatabase(db);
    }
  });

  it("shows every threshold key, verdict counts, why-unverifiable, and filing links", async () => {
    const { db } = freshDb();
    try {
      seedEleven(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const body = await (await app.request("/report")).text();
      for (const key of THRESHOLD_KEYS) {
        expect(body).toContain(key);
      }
      for (const label of ["reconciled", "anomalous", "stale", "unverifiable", "not yet checked"]) {
        expect(body).toContain(label);
      }
      for (const label of [
        "no disclosure trail",
        "partial fetch",
        "cannot chain",
        "missing price/value",
        "chain read failed",
      ]) {
        expect(body).toContain(label);
      }
      expect(body).toContain('<a href="https://');
    } finally {
      closeDatabase(db);
    }
  });

  it("renders numbers computed from the database", async () => {
    const { db } = freshDb();
    try {
      seedEleven(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const body = await (await app.request("/report")).text();
      expect(body).toContain("Epsilon Corp");
      expect(body).toContain("Theta Corp");
      expect(body).toContain("anomalous");
      expect(body).toContain("unverifiable");
      expect(body).toContain(REPORT_DISCLAIMER.replaceAll("'", "&#39;"));
    } finally {
      closeDatabase(db);
    }
  });
});

describe("report and MCP copy lint", () => {
  it("contains zero forbidden matches outside the required disclaimer", () => {
    for (const file of ["src/mcp/server.ts", "src/http/report.ts"]) {
      const text = readFileSync(file, "utf-8");
      const stripped = text.split(REPORT_DISCLAIMER).join("");
      expect(stripped).not.toMatch(FORBIDDEN);
    }
  });
});
