import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFixtureTransport } from "../../src/clients/fixture-transport.js";
import { enumerateListings } from "../../src/ingest/enumerate.js";
import {
  extractHistoryRows,
  normalizeTransactions,
} from "../../src/ingest/normalize.js";
import type { RawHistoryRow } from "../../src/ingest/normalize.js";

const RECORDED = join(process.cwd(), "fixtures/recorded");
const MANIFEST = join(process.cwd(), "fixtures/manifest.json");

const EXPECTED_RESOLVED = [
  "bitgo-holdings",
  "defi-dev",
  "defi-technologies",
  "devvstream",
  "digitalx",
  "exodus-movement",
  "forward-industries",
  "galaxy-digital-holdings-ltd",
];

describe("normalizeTransactions", () => {
  it("nulls 0 usd sentinels while keeping signed deltas", () => {
    const txs = normalizeTransactions([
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
        holding_net_change: -4,
        holding_balance: 6,
        transaction_value_usd: 400,
        average_entry_value_usd: 100,
        source_url: "https://example.com/2.pdf",
        type: "sell",
      },
      {
        date: 1700086400000,
        holding_net_change: -0.0,
        holding_balance: 6,
        transaction_value_usd: -0.0,
        average_entry_value_usd: -0.0,
        source_url: null,
        type: null,
      },
    ]);
    expect(txs).toHaveLength(3);
    expect(txs[0]?.transaction_value_usd).toBeNull();
    expect(txs[0]?.average_entry_value_usd).toBeNull();
    expect(txs[0]?.signed_delta).toBe(10);
    expect(txs[1]?.signed_delta).toBe(-4);
    expect(txs[1]?.transaction_value_usd).toBe(400);
    // -0 is the same missing sentinel as 0.
    expect(txs[2]?.signed_delta).toBe(-0);
    expect(txs[2]?.transaction_value_usd).toBeNull();
    expect(txs[2]?.average_entry_value_usd).toBeNull();
  });

  it("converts milliseconds to unix seconds and sorts stably by date", () => {
    const txs = normalizeTransactions([
      {
        date: 1700086400000,
        holding_net_change: 2,
        holding_balance: 12,
        transaction_value_usd: 200,
        average_entry_value_usd: 100,
        source_url: "u2",
        type: "buy",
      },
      {
        date: 1700000000000,
        holding_net_change: 10,
        holding_balance: 10,
        transaction_value_usd: 1000,
        average_entry_value_usd: 100,
        source_url: "u1",
        type: "buy",
      },
      {
        date: 1700000000000,
        holding_net_change: 5,
        holding_balance: 15,
        transaction_value_usd: 500,
        average_entry_value_usd: 100,
        source_url: "u1b",
        type: "buy",
      },
    ]);
    // Parallel filings on the same date keep API order; seq is 1..N.
    expect(txs.map((t) => t.source_url)).toEqual(["u1", "u1b", "u2"]);
    expect(txs.map((t) => t.seq)).toEqual([1, 2, 3]);
    expect(txs.map((t) => t.date_unix)).toEqual([
      1700000000, 1700000000, 1700086400,
    ]);
  });
});

describe("normalizeTransactions coin handling", () => {
  function raw(date: number, coin?: unknown): RawHistoryRow {
    return {
      date,
      holding_net_change: 10,
      holding_balance: 10,
      transaction_value_usd: 100,
      average_entry_value_usd: 10,
      source_url: "https://example.com/1.pdf",
      type: "buy",
      ...(coin === undefined ? {} : { coin_id: coin }),
    };
  }

  it("preserves coin_id on every transaction", () => {
    const txs = normalizeTransactions([
      raw(1700000000000, "solana"),
      raw(1700086400000, "bitcoin"),
    ]);
    expect(txs).toHaveLength(2);
    expect(txs.map((t) => t.coin_id).sort()).toEqual([
      "bitcoin",
      "solana",
    ]);
  });

  it("filters defensively to the allowed coin", () => {
    const txs = normalizeTransactions(
      [
        raw(1700000000000, "solana"),
        raw(1700086400000, "bitcoin"),
        raw(1700172800000, "ethereum"),
      ],
      "solana",
    );
    expect(txs).toHaveLength(1);
    expect(txs[0]?.coin_id).toBe("solana");
    expect(txs[0]?.seq).toBe(1);
  });

  it("falls back to the allowed coin when coin_id is missing", () => {
    const txs = normalizeTransactions(
      [raw(1700000000000), raw(1700086400000, "")],
      "solana",
    );
    // Legacy coin-less rows are kept, never silently dropped.
    expect(txs).toHaveLength(2);
    expect(txs.map((t) => t.coin_id)).toEqual(["solana", "solana"]);
  });
});

describe("enumerateListings over the committed recordings", () => {
  it("resolves exactly the 8 known entities and leaves 16 unresolved", async () => {
    const transport = createFixtureTransport({
      recordedDir: RECORDED,
      manifestPath: MANIFEST,
    });
    const { resolved, unresolved } = await enumerateListings(transport);
    expect(resolved.map((r) => r.entityId).sort()).toEqual(EXPECTED_RESOLVED);
    expect(unresolved).toHaveLength(16);
    for (const item of unresolved) {
      expect(typeof item.name).toBe("string");
      expect(item.name.length).toBeGreaterThan(0);
    }
    // The governments listing is empty: nothing resolves from it.
    expect(
      resolved.filter((r) => r.kind === "government"),
    ).toHaveLength(0);
  });

  it("never resolves by symbol and never invents ids", async () => {
    const raw = JSON.parse(
      readFileSync(join(RECORDED, "2026-12-07/companies-solana.json"), "utf-8"),
    ) as { companies: Array<Record<string, unknown>> };
    const symbols = new Set(
      raw.companies.map((c) => String(c["symbol"] ?? "")),
    );
    const transport = createFixtureTransport({
      recordedDir: RECORDED,
      manifestPath: MANIFEST,
    });
    const { resolved } = await enumerateListings(transport);
    for (const r of resolved) {
      expect(symbols.has(r.entityId)).toBe(false);
      expect(EXPECTED_RESOLVED).toContain(r.entityId);
      expect(typeof r.holdings === "number" || r.holdings === null).toBe(true);
    }
  });
});

describe("enumerateListings across a two-page entity authority", () => {
  it("resolves a name that appears only on page 2 and reasons the rest", async () => {
    // Page 1 ends at Galaxy (the old pagination cutoff); the wanted
    // holding only exists on page 2 of the merged authority.
    const page1 = [
      { id: "galaxy-digital-holdings-ltd", name: "Galaxy Digital Holdings Ltd" },
    ];
    const page2 = [
      { id: "upexi-inc", name: "Upexi" },
      { id: "sol-strategies", name: "SOL Strategies" },
    ];
    const transport = {
      listCompanies: () =>
        Promise.resolve({
          companies: [
            { name: "Upexi", total_holdings: 100 },
            { name: "No Such Company" },
          ],
        }),
      listGovernments: () => Promise.resolve({ governments: [] }),
      listEntities: () => Promise.resolve([...page1, ...page2]),
      historyPage: () => Promise.resolve({ transactions: [] }),
      coinHistory: () => Promise.resolve({}),
    };
    const { resolved, unresolved } = await enumerateListings(transport);
    expect(resolved.map((r) => r.entityId)).toEqual(["upexi-inc"]);
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0]?.name).toBe("No Such Company");
    expect(typeof unresolved[0]?.reason).toBe("string");
    expect((unresolved[0]?.reason ?? "").length).toBeGreaterThan(0);
    expect(unresolved[0]?.reason).toContain("3 entities");
  });
});

describe("forward-industries recording shape", () => {
  it("normalizes to 10 ascending txs with nulls where raw was 0", () => {
    const body = JSON.parse(
      readFileSync(
        join(RECORDED, "2026-12-07/history-companies-forward-industries-p1.json"),
        "utf-8",
      ),
    ) as unknown;
    const rows = extractHistoryRows(body);
    expect(rows).toHaveLength(10);
    const txs = normalizeTransactions(rows);
    expect(txs).toHaveLength(10);
    expect(txs.map((t) => t.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (let i = 1; i < txs.length; i += 1) {
      expect(txs[i]?.date_unix).toBeGreaterThanOrEqual(
        txs[i - 1]?.date_unix ?? 0,
      );
    }
    const rawZeros = rows.filter((r) => r.transaction_value_usd === 0).length;
    expect(rawZeros).toBeGreaterThan(0);
    expect(txs.filter((t) => t.transaction_value_usd === 0)).toHaveLength(0);
    expect(
      txs.filter((t) => t.transaction_value_usd === null),
    ).toHaveLength(rawZeros);
  });
});
