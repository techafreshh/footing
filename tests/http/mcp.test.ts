import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";
import { closeDatabase, openDatabase } from "../../src/db/database.js";
import { createApp } from "../../src/http/app.js";
import { storeSnapshotAndVerdict } from "../../src/services/verdict-service.js";
import { fixtureSnapshotClean } from "../fixtures.js";
import type { Snapshot } from "../../src/domain/types.js";

function freshDb(): { db: DatabaseSync; path: string } {
  const path = join(mkdtempSync(join(tmpdir(), "footing-mcp-")), "test.sqlite");
  return { db: openDatabase(path), path };
}

function cleanSnapshotFor(entityId: string, name: string): Snapshot {
  const base = fixtureSnapshotClean();
  return {
    ...base,
    entity: { id: entityId, name, coin: "solana", type: "company" },
  };
}

function seedTwo(db: DatabaseSync): void {
  storeSnapshotAndVerdict(db, cleanSnapshotFor("defi-development-corp", "DeFi Development Corp"));
  storeSnapshotAndVerdict(db, cleanSnapshotFor("alpha-corp", "Alpha Corp"));
}

async function postRpc(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
  return app.request("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /mcp initialize", () => {
  it("returns 200 with protocolVersion, capabilities, and serverInfo", async () => {
    const { db } = freshDb();
    try {
      seedTwo(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await postRpc(app, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        jsonrpc: string;
        id: number;
        result: {
          protocolVersion: string;
          capabilities: { tools: unknown };
          serverInfo: { name: string; version: string };
        };
      };
      expect(body.jsonrpc).toBe("2.0");
      expect(body.result.protocolVersion).toBe("2025-03-26");
      expect(body.result.capabilities.tools).toBeDefined();
      expect(body.result.serverInfo.name).toBe("footing");
      expect(typeof body.result.serverInfo.version).toBe("string");
    } finally {
      closeDatabase(db);
    }
  });
});

describe("POST /mcp tools/list", () => {
  it("returns 200 listing check_treasury", async () => {
    const { db } = freshDb();
    try {
      seedTwo(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await postRpc(app, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("check_treasury");
      const body = JSON.parse(text) as {
        result: { tools: Array<{ name: string; inputSchema: unknown }> };
      };
      expect(body.result.tools).toHaveLength(1);
      expect(body.result.tools[0]?.name).toBe("check_treasury");
      expect(body.result.tools[0]?.inputSchema).toBeDefined();
    } finally {
      closeDatabase(db);
    }
  });
});

describe("POST /mcp tools/call", () => {
  it("returns the reconciled verdict with structuredContent byte-identical to GET /verdict", async () => {
    const { db } = freshDb();
    try {
      seedTwo(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const httpRes = await app.request("/verdict/defi-development-corp");
      expect(httpRes.status).toBe(200);
      const httpBytes = await httpRes.text();
      const res = await postRpc(app, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "check_treasury", arguments: { entity: "defi-development-corp" } },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent: { verdict: string };
          isError: boolean;
        };
      };
      expect(body.result.isError).toBe(false);
      expect(body.result.structuredContent.verdict).toBe("reconciled");
      expect(body.result.content[0]?.type).toBe("text");
      expect(body.result.content[0]?.text).toBe(httpBytes);
      expect(JSON.parse(body.result.content[0]?.text ?? "{}").verdict).toBe("reconciled");
    } finally {
      closeDatabase(db);
    }
  });

  it("returns isError true with HTTP 200 for an unknown entity", async () => {
    const { db } = freshDb();
    try {
      seedTwo(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await postRpc(app, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "check_treasury", arguments: { entity: "no-such-entity-xyz" } },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { isError: boolean } };
      expect(body.result.isError).toBe(true);
    } finally {
      closeDatabase(db);
    }
  });

  it("returns isError true with HTTP 200 for a malformed entity id", async () => {
    const { db } = freshDb();
    try {
      seedTwo(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await postRpc(app, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "check_treasury", arguments: { entity: "BAD_ID!!" } },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { isError: boolean } };
      expect(body.result.isError).toBe(true);
    } finally {
      closeDatabase(db);
    }
  });

  it("returns isError true with HTTP 200 for an unknown tool name", async () => {
    const { db } = freshDb();
    try {
      seedTwo(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await postRpc(app, {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "no_such_tool", arguments: {} },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { isError: boolean } };
      expect(body.result.isError).toBe(true);
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 400 for unparsable JSON", async () => {
    const { db } = freshDb();
    try {
      seedTwo(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await postRpc(app, "{not json");
      expect(res.status).toBe(400);
    } finally {
      closeDatabase(db);
    }
  });
});

describe("GET /mcp and notifications", () => {
  it("returns 405 with method_not_allowed for GET", async () => {
    const { db } = freshDb();
    try {
      seedTwo(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/mcp", { method: "GET" });
      expect(res.status).toBe(405);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("method_not_allowed");
    } finally {
      closeDatabase(db);
    }
  });

  it("answers a notification without id using 202", async () => {
    const { db } = freshDb();
    try {
      seedTwo(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await postRpc(app, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
        params: {},
      });
      expect(res.status).toBe(202);
    } finally {
      closeDatabase(db);
    }
  });

  it("answers an unknown method with -32601 over HTTP 200", async () => {
    const { db } = freshDb();
    try {
      seedTwo(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await postRpc(app, {
        jsonrpc: "2.0",
        id: 7,
        method: "resources/list",
        params: {},
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { error: { code: number } };
      expect(body.error.code).toBe(-32601);
    } finally {
      closeDatabase(db);
    }
  });
});
