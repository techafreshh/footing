import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { fetchWithRetry } from "../../src/clients/coingecko.js";

describe("fetchWithRetry hardening", () => {
  it("retries a 429 with Retry-After then succeeds", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("limited", {
          status: 429,
          headers: { "retry-after": "0" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
    const response = await fetchWithRetry("http://mock/x", {
      fetchImpl,
      minIntervalMs: 1,
      maxAttempts: 3,
    });
    expect(response.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("retries 5xx then succeeds and gives up after max attempts", async () => {
    let calls = 0;
    const flaky = (async () => {
      calls += 1;
      if (calls < 3) {
        return new Response("boom", { status: 503 });
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const ok = await fetchWithRetry("http://mock/y", {
      fetchImpl: flaky,
      minIntervalMs: 1,
      maxAttempts: 5,
    });
    expect(ok.status).toBe(200);
    expect(calls).toBe(3);

    let down = 0;
    const alwaysDown = (async () => {
      down += 1;
      return new Response("boom", { status: 500 });
    }) as typeof fetch;
    const last = await fetchWithRetry("http://mock/z", {
      fetchImpl: alwaysDown,
      minIntervalMs: 1,
      maxAttempts: 3,
    });
    expect(last.status).toBe(500);
    expect(down).toBe(3);
  });

  it("returns non-retryable statuses immediately", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("denied", { status: 401 });
    }) as typeof fetch;
    const response = await fetchWithRetry("http://mock/auth", {
      fetchImpl,
      minIntervalMs: 1,
      maxAttempts: 4,
    });
    expect(response.status).toBe(401);
    expect(calls).toBe(1);
  });

  it("aborts a hanging server via the per-attempt timeout", async () => {
    const server = createServer((_req, res) => {
      // Never respond: the per-attempt timeout must fire instead.
      res.writeHead(200, { "content-type": "application/json" });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    try {
      await expect(
        fetchWithRetry(`http://127.0.0.1:${port}/hang`, {
          apiKey: "SENTINEL",
          timeoutMs: 50,
          minIntervalMs: 1,
          maxAttempts: 2,
        }),
      ).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });

  it("sends the api key only as the header, never in the URL", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, unknown> = {};
    const fetchImpl = (async (url: string, init?: { headers?: unknown }) => {
      seenUrl = String(url);
      seenHeaders = (init?.headers ?? {}) as Record<string, unknown>;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await fetchWithRetry("http://mock/list?coin_ids=solana", {
      fetchImpl,
      apiKey: "SENTINEL",
      minIntervalMs: 1,
      maxAttempts: 1,
    });
    expect(seenUrl).not.toContain("SENTINEL");
    expect(seenHeaders).toEqual({ "x-cg-pro-api-key": "SENTINEL" });
  });

  it("waits at least the minimum interval between attempts", async () => {
    const attempts: number[] = [];
    const started = Date.now();
    const fetchImpl = (async () => {
      attempts.push(Date.now() - started);
      if (attempts.length === 1) {
        return new Response("limited", {
          status: 429,
          headers: { "retry-after": "0" },
        });
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const response = await fetchWithRetry("http://mock/r", {
      fetchImpl,
      minIntervalMs: 30,
      maxAttempts: 2,
    });
    expect(response.status).toBe(200);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toBeGreaterThanOrEqual(25);
  });
});
