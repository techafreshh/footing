import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAllowlist } from "../../src/allowlist.js";
import {
  ChainReadError,
  STAKE_PROGRAM_ID,
  createSolanaChainReader,
  decodeBase5832,
  encodeBase58,
  parseStakeWithdrawAuthority,
  resolveSolanaRpcUrl,
} from "../../src/clients/solana.js";

const VECTORS = JSON.parse(
  readFileSync(
    join(process.cwd(), "tests/fixtures/stake-account.json"),
    "utf-8",
  ),
) as Record<string, any>;

const SYSTEM_ADDRESS = "11111111111111111111111111111111";
const SECOND_ADDRESS = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const STAKE_ADDRESS = "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";

function balanceResponse(value: number, slot: unknown) {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      result: { context: { slot }, value },
      id: 1,
    }),
    { status: 200 },
  );
}

function stakeResponse(opts: {
  lamports: number;
  owner: string;
  dataBase64: string;
  slot: unknown;
}) {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      result: {
        context: { slot: opts.slot },
        value: {
          lamports: opts.lamports,
          owner: opts.owner,
          data: [opts.dataBase64, "base64"],
          executable: false,
          rentEpoch: 0,
        },
      },
      id: 1,
    }),
    { status: 200 },
  );
}

describe("stake parser vectors", () => {
  it("parses the valid 200-byte account to the zero withdrawer", () => {
    expect(VECTORS["valid"]["data_base64"]).toBeTruthy();
    const out = parseStakeWithdrawAuthority(
      VECTORS["valid"]["data_base64"],
      VECTORS["valid"]["owner"],
      VECTORS["valid"]["expected_withdrawer"],
    );
    expect(out).toBe("11111111111111111111111111111111");
  });

  it("throws on wrong owner", () => {
    expect(() =>
      parseStakeWithdrawAuthority(
        VECTORS["wrong_owner"]["data_base64"],
        VECTORS["wrong_owner"]["owner"],
        VECTORS["wrong_owner"]["expected_withdrawer"],
      ),
    ).toThrow(ChainReadError);
  });

  it("throws on truncated data", () => {
    expect(() =>
      parseStakeWithdrawAuthority(
        VECTORS["truncated"]["data_base64"],
        VECTORS["truncated"]["owner"],
        VECTORS["truncated"]["expected_withdrawer"],
      ),
    ).toThrow(ChainReadError);
  });

  it("throws on withdrawer mismatch", () => {
    expect(() =>
      parseStakeWithdrawAuthority(
        VECTORS["withdrawer_mismatch"]["data_base64"],
        VECTORS["withdrawer_mismatch"]["owner"],
        VECTORS["withdrawer_mismatch"]["expected_withdrawer"],
      ),
    ).toThrow(ChainReadError);
  });

  it("round-trips 32 zero bytes through the base58 codec", () => {
    const bytes = decodeBase5832(SYSTEM_ADDRESS);
    expect(bytes.length).toBe(32);
    expect(encodeBase58(bytes)).toBe(SYSTEM_ADDRESS);
  });

  it("rejects non-base58 and non-32-byte addresses", () => {
    expect(() => decodeBase5832("not!!base58")).toThrow(ChainReadError);
    expect(() => decodeBase5832("111")).toThrow(ChainReadError);
  });
});

describe("chain reader with mocked transport", () => {
  it("sums native plus stake lamports beyond MAX_SAFE_INTEGER with slot", async () => {
    const native = 8000000000000000;
    const staked = 2000000000000000;
    const fetchImpl = (async (url: unknown, init?: any) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        method?: string;
      };
      if (body.method === "getBalance") {
        return balanceResponse(native, 287388888);
      }
      return stakeResponse({
        lamports: staked,
        owner: STAKE_PROGRAM_ID,
        dataBase64: VECTORS["valid"]["data_base64"],
        slot: 287388889,
      });
    }) as typeof fetch;
    const reader = createSolanaChainReader({
      endpoint: "http://mock/rpc",
      fetchImpl,
      timeoutMs: 1000,
    });
    const out = await reader.readEntity(SYSTEM_ADDRESS, [STAKE_ADDRESS]);
    expect(out.totalLamports).toBe(
      (BigInt(native) + BigInt(staked)).toString(),
    );
    expect(BigInt(out.totalLamports) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(
      true,
    );
    expect(out.slot).toBe(287388888);
  });

  it("degrades an unparseable slot to null without failing the read", async () => {
    const fetchImpl = (async (url: unknown, init?: any) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        method?: string;
      };
      if (body.method === "getBalance") {
        return balanceResponse(42, "not-a-slot");
      }
      return stakeResponse({
        lamports: 1,
        owner: STAKE_PROGRAM_ID,
        dataBase64: VECTORS["valid"]["data_base64"],
        slot: "also-bad",
      });
    }) as typeof fetch;
    const reader = createSolanaChainReader({
      endpoint: "http://mock/rpc",
      fetchImpl,
      timeoutMs: 1000,
    });
    const out = await reader.readEntity(SYSTEM_ADDRESS, [STAKE_ADDRESS]);
    expect(out.totalLamports).toBe("43");
    expect(out.slot).toBeNull();
  });

  it("throws on JSON-RPC error payload", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32005, message: "Node is behind" },
          id: 1,
        }),
        { status: 200 },
      )) as typeof fetch;
    const reader = createSolanaChainReader({
      endpoint: "http://mock/rpc",
      fetchImpl,
      timeoutMs: 1000,
    });
    await expect(reader.readEntity(SYSTEM_ADDRESS, [])).rejects.toThrow(
      ChainReadError,
    );
  });

  it("throws on HTTP error and malformed shape", async () => {
    const httpDown = (async () =>
      new Response("boom", { status: 500 })) as typeof fetch;
    await expect(
      createSolanaChainReader({
        endpoint: "http://mock/rpc",
        fetchImpl: httpDown,
        timeoutMs: 1000,
      }).readEntity(SYSTEM_ADDRESS, []),
    ).rejects.toThrow(ChainReadError);

    const malformed = (async () =>
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          result: { context: {}, value: "bad" },
          id: 1,
        }),
        { status: 200 },
      )) as typeof fetch;
    await expect(
      createSolanaChainReader({
        endpoint: "http://mock/rpc",
        fetchImpl: malformed,
        timeoutMs: 1000,
      }).readEntity(SYSTEM_ADDRESS, []),
    ).rejects.toThrow(ChainReadError);
  });

  it("throws when the stake account is missing or owner-mismatched", async () => {
    const missing = (async (url: unknown, init?: any) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        method?: string;
      };
      if (body.method === "getBalance") {
        return balanceResponse(10, 1);
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          result: { context: { slot: 1 }, value: null },
          id: 1,
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    await expect(
      createSolanaChainReader({
        endpoint: "http://mock/rpc",
        fetchImpl: missing,
        timeoutMs: 1000,
      }).readEntity(SYSTEM_ADDRESS, [STAKE_ADDRESS]),
    ).rejects.toThrow(ChainReadError);

    const badOwner = (async (url: unknown, init?: any) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        method?: string;
      };
      if (body.method === "getBalance") {
        return balanceResponse(10, 1);
      }
      return stakeResponse({
        lamports: 5,
        owner: SYSTEM_ADDRESS,
        dataBase64: VECTORS["valid"]["data_base64"],
        slot: 1,
      });
    }) as typeof fetch;
    await expect(
      createSolanaChainReader({
        endpoint: "http://mock/rpc",
        fetchImpl: badOwner,
        timeoutMs: 1000,
      }).readEntity(SYSTEM_ADDRESS, [STAKE_ADDRESS]),
    ).rejects.toThrow(ChainReadError);
  });

  it("resolves the RPC url from the environment, empty means unset", () => {
    expect(
      resolveSolanaRpcUrl({ SOLANA_RPC_URL: "http://x:8899/" } as any),
    ).toBe("http://x:8899/");
    expect(resolveSolanaRpcUrl({ SOLANA_RPC_URL: "" } as any)).toBeUndefined();
    expect(resolveSolanaRpcUrl({} as any)).toBeUndefined();
  });
});

describe("allowlist validation", () => {
  function writeAllowlist(entries: unknown): string {
    const dir = mkdtempSync(join(tmpdir(), "footing-allowlist-"));
    const path = join(dir, "treasury-addresses.json");
    writeFileSync(path, JSON.stringify(entries), "utf-8");
    return path;
  }

  it("loads an empty list and a well-formed entry", () => {
    expect(loadAllowlist(writeAllowlist([]))).toEqual([]);
    const path = writeAllowlist([
      {
        entity: "exodus-movement",
        address: SYSTEM_ADDRESS,
        source_url: "https://example.com/filing",
        stake_accounts: [STAKE_ADDRESS],
      },
    ]);
    const list = loadAllowlist(path);
    expect(list).toHaveLength(1);
    expect(list[0]?.stake_accounts).toEqual([STAKE_ADDRESS]);
  });

  it("rejects invalid base58 addresses", () => {
    const path = writeAllowlist([
      {
        entity: "e1",
        address: "not-an-address!!",
        source_url: "https://example.com/filing",
      },
    ]);
    expect(() => loadAllowlist(path)).toThrow(/allowlist/);
  });

  it("rejects empty source_url", () => {
    const path = writeAllowlist([
      { entity: "e1", address: SYSTEM_ADDRESS, source_url: "  " },
    ]);
    expect(() => loadAllowlist(path)).toThrow(/allowlist/);
  });

  it("rejects duplicate entities, treasury addresses, and stake entries", () => {
    const dupEntity = writeAllowlist([
      { entity: "e1", address: SYSTEM_ADDRESS, source_url: "https://a.example" },
      {
        entity: "e1",
        address: SECOND_ADDRESS,
        source_url: "https://b.example",
      },
    ]);
    expect(() => loadAllowlist(dupEntity)).toThrow(/allowlist/);

    const dupAddress = writeAllowlist([
      { entity: "e1", address: SYSTEM_ADDRESS, source_url: "https://a.example" },
      { entity: "e2", address: SYSTEM_ADDRESS, source_url: "https://b.example" },
    ]);
    expect(() => loadAllowlist(dupAddress)).toThrow(/allowlist/);

    const dupStake = writeAllowlist([
      {
        entity: "e1",
        address: SYSTEM_ADDRESS,
        source_url: "https://a.example",
        stake_accounts: [STAKE_ADDRESS, STAKE_ADDRESS],
      },
    ]);
    expect(() => loadAllowlist(dupStake)).toThrow(/allowlist/);
  });

  it("rejects a missing file", () => {
    expect(() =>
      loadAllowlist(join(tmpdir(), "footing-no-such-allowlist-12345.json")),
    ).toThrow(/allowlist/);
  });
});
