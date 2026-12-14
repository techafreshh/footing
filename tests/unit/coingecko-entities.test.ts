import { describe, expect, it } from "vitest";
import { createLiveTransport } from "../../src/clients/coingecko.js";

function entityRow(id: string, name: string): Record<string, unknown> {
  return { id, symbol: "TST", name, country: "US", figi: "BBG000" };
}

describe("createLiveTransport.listEntities pagination", () => {
  it("pages with per_page=250 until a short page, merges, and sends no coin_ids", async () => {
    const seenUrls: string[] = [];
    const seenHeaders: Array<Record<string, unknown>> = [];
    const page1 = Array.from({ length: 250 }, (_, i) =>
      entityRow(`entity-${i}`, `Entity ${i}`),
    );
    const page2 = [
      entityRow("upexi-inc", "Upexi"),
      entityRow("sol-strategies", "SOL Strategies"),
      entityRow("galaxy-digital-holdings-ltd", "Galaxy Digital Holdings Ltd"),
    ];
    const fetchImpl = (async (url: string, init?: { headers?: unknown }) => {
      seenUrls.push(String(url));
      seenHeaders.push((init?.headers ?? {}) as Record<string, unknown>);
      if (String(url).includes("page=1")) {
        return new Response(JSON.stringify(page1), { status: 200 });
      }
      if (String(url).includes("page=2")) {
        return new Response(JSON.stringify(page2), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as unknown as typeof fetch;

    const transport = createLiveTransport({
      baseUrl: "http://mock",
      apiKey: "SENTINEL",
    });
    // Bypass history timing: inject the stub via fetchWithRetry defaults is
    // not possible, so call through the live transport with a base URL the
    // stub cannot see — instead drive listEntities with the stubbed fetch by
    // temporarily replacing global fetch.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl;
    try {
      const body = (await transport.listEntities()) as Array<
        Record<string, unknown>
      >;
      expect(body).toHaveLength(253);
      expect(body.slice(0, 250)).toEqual(page1);
      expect(body.slice(250)).toEqual(page2);
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(seenUrls).toHaveLength(2);
    expect(seenUrls[0]).toContain("per_page=250");
    expect(seenUrls[0]).toContain("page=1");
    expect(seenUrls[1]).toContain("per_page=250");
    expect(seenUrls[1]).toContain("page=2");
    for (const url of seenUrls) {
      expect(url).not.toContain("coin_ids");
      expect(url).not.toContain("SENTINEL");
    }
    for (const headers of seenHeaders) {
      expect(headers).toEqual({ "x-cg-pro-api-key": "SENTINEL" });
    }
  });

  it("stops at the first short page when the authority fits in one page", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(
        JSON.stringify([entityRow("acme", "Acme")]),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const transport = createLiveTransport({
      baseUrl: "http://mock",
      apiKey: "SENTINEL",
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl;
    try {
      const body = (await transport.listEntities()) as unknown[];
      expect(body).toHaveLength(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(calls).toBe(1);
  });
});
