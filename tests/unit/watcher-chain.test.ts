import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Allowlist } from "../../src/allowlist.js";
import type { SolanaChainReader } from "../../src/clients/solana.js";
import type { Transport } from "../../src/clients/transport.js";
import { fixedClock } from "../../src/clock.js";
import { loadConfig } from "../../src/config.js";
import { closeDatabase, openDatabase } from "../../src/db/database.js";
import { evaluateAllRules } from "../../src/rules/index.js";
import type { Snapshot } from "../../src/domain/types.js";
import { watchOnce } from "../../src/watcher.js";

const SYSTEM_ADDRESS = "11111111111111111111111111111111";

function stubTransport(): Transport {
  const rows = [
    {
      date: 1700000000000,
      holding_net_change: 10,
      holding_balance: 10,
      transaction_value_usd: 0,
      average_entry_value_usd: 0,
      source_url: "https://example.com/1.pdf",
      type: "buy",
    },
    {
      date: 1700086400000,
      holding_net_change: 10,
      holding_balance: 20,
      transaction_value_usd: 0,
      average_entry_value_usd: 0,
      source_url: "https://example.com/2.pdf",
      type: "buy",
    },
  ];
  return {
    listCompanies: async () => [
      { id: "e1", name: "E1", total_holdings: 20 },
    ],
    listGovernments: async () => [],
    listEntities: async () => [{ id: "e1", name: "E1" }],
    historyPage: async () => ({ transactions: rows }),
    coinHistory: async () => ({}),
  };
}

const openDbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    try {
      closeDatabase(db);
    } catch {
      // Best effort cleanup between cases.
    }
  }
});

function freshDb(): DatabaseSync {
  const path = join(
    mkdtempSync(join(tmpdir(), "footing-watcher-chain-")),
    "test.sqlite",
  );
  const db = openDatabase(path);
  openDbs.push(db);
  return db;
}

function storedChain(db: DatabaseSync): {
  chain: Snapshot["chain"];
  errors: Array<{ scope: string }>;
} {
  const row = db
    .prepare("SELECT inputs_json AS json FROM snapshots ORDER BY entity_id LIMIT 1")
    .get() as { json: string };
  const snapshot = JSON.parse(row.json) as Snapshot;
  return {
    chain: snapshot.chain,
    errors: snapshot.fetch.errors,
  };
}

const CLOCK = fixedClock("2024-01-20T00:00:00Z");

describe("watchOnce chain wiring", () => {
  it("keeps no_address for entities absent from the allowlist", async () => {
    const db = freshDb();
    const result = await watchOnce({
      transport: stubTransport(),
      clock: CLOCK,
      store: db,
      config: loadConfig(),
      chain: { allowlist: [] },
    });
    expect(result.verdicts).toBe(1);
    const { chain, errors } = storedChain(db);
    expect(chain.status).toBe("no_address");
    expect(chain.slot).toBeNull();
    expect(errors.some((e) => e.scope === "chain")).toBe(false);
  });

  it("resolves allowlisted entities to ok via the reader", async () => {
    const db = freshDb();
    const reader: SolanaChainReader = {
      readEntity: async () => ({ totalLamports: "20000000000", slot: 99 }),
    };
    const allowlist: Allowlist = [
      {
        entity: "e1",
        address: SYSTEM_ADDRESS,
        source_url: "https://example.com/filing",
        stake_accounts: [],
      },
    ];
    await watchOnce({
      transport: stubTransport(),
      clock: CLOCK,
      store: db,
      config: loadConfig(),
      chain: { allowlist, reader },
    });
    const { chain } = storedChain(db);
    expect(chain.status).toBe("ok");
    expect(chain.address).toBe(SYSTEM_ADDRESS);
    expect(chain.total_lamports).toBe("20000000000");
    expect(chain.slot).toBe(99);
    const row = db
      .prepare("SELECT inputs_json AS json FROM snapshots LIMIT 1")
      .get() as { json: string };
    const snapshot = JSON.parse(row.json) as Snapshot;
    const r5 = evaluateAllRules(snapshot).find((o) => o.id === "R5");
    expect(r5?.result).toBe("pass");
  });

  it("maps a throwing reader to error with a chain-scoped fetch error", async () => {
    const db = freshDb();
    const reader: SolanaChainReader = {
      readEntity: async () => {
        throw new Error("boom");
      },
    };
    const allowlist: Allowlist = [
      {
        entity: "e1",
        address: SYSTEM_ADDRESS,
        source_url: "https://example.com/filing",
        stake_accounts: [],
      },
    ];
    await watchOnce({
      transport: stubTransport(),
      clock: CLOCK,
      store: db,
      config: loadConfig(),
      chain: { allowlist, reader },
    });
    const { chain, errors } = storedChain(db);
    expect(chain.status).toBe("error");
    expect(chain.address).toBe(SYSTEM_ADDRESS);
    expect(chain.total_lamports).toBeNull();
    expect(errors.some((e) => e.scope === "chain")).toBe(true);
    const row = db
      .prepare("SELECT inputs_json AS json FROM snapshots LIMIT 1")
      .get() as { json: string };
    const snapshot = JSON.parse(row.json) as Snapshot;
    const r5 = evaluateAllRules(snapshot).find((o) => o.id === "R5");
    expect(r5?.result).toBe("unavailable");
    expect(r5?.reason).toBe("chain_read_failed");
  });

  it("resolves allowlisted entities to error when no reader is configured", async () => {
    const db = freshDb();
    const allowlist: Allowlist = [
      {
        entity: "e1",
        address: SYSTEM_ADDRESS,
        source_url: "https://example.com/filing",
        stake_accounts: [],
      },
    ];
    await watchOnce({
      transport: stubTransport(),
      clock: CLOCK,
      store: db,
      config: loadConfig(),
      chain: { allowlist },
    });
    const { chain, errors } = storedChain(db);
    expect(chain.status).toBe("error");
    expect(errors.some((e) => e.scope === "chain")).toBe(true);
  });
});
