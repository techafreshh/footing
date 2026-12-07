import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";
import { closeDatabase, openDatabase } from "../../src/db/database.js";
import { upsertEntity } from "../../src/db/repository.js";
import { createApp } from "../../src/http/app.js";
import { sha256Hex } from "../../src/domain/canonical.js";
import { storeSnapshotAndVerdict } from "../../src/services/verdict-service.js";
import { fixtureSnapshotClean } from "../fixtures.js";
import type { Snapshot } from "../../src/domain/types.js";

function freshDb(): { db: DatabaseSync; path: string } {
  const path = join(mkdtempSync(join(tmpdir(), "footing-entities-")), "test.sqlite");
  return { db: openDatabase(path), path };
}

function cleanSnapshotFor(entityId: string, name: string): Snapshot {
  const base = fixtureSnapshotClean();
  return {
    ...base,
    entity: { id: entityId, name, coin: "solana", type: "company" },
  };
}

function seedThree(db: DatabaseSync): { hashes: Map<string, string> } {
  const hashes = new Map<string, string>();
  const rows: Array<[string, string]> = [
    ["zulu-corp", "Zulu Corp"],
    ["alpha-corp", "Alpha Corp"],
    ["defi-development-corp", "DeFi Development Corp"],
  ];
  for (const [id, name] of rows) {
    const { hash } = storeSnapshotAndVerdict(db, cleanSnapshotFor(id, name));
    hashes.set(id, hash);
  }
  return { hashes };
}

describe("GET /entities", () => {
  it("returns 200 with sorted names, tracked denominators, and no-store", async () => {
    const { db } = freshDb();
    try {
      seedThree(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/entities");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("cache-control")).toContain("no-store");
      const body = (await res.json()) as {
        coin: string;
        denominators: {
          tracked: number;
          listed: number;
          with_treasury_address: number;
          enumeration_complete: boolean;
        };
        entities: Array<{
          id: string;
          name: string;
          type: string;
          latest_verdict: string | null;
          snapshot: { hash: string; captured_at: string } | null;
        }>;
      };
      expect(body.coin).toBe("solana");
      expect(body.denominators.tracked).toBe(3);
      expect(body.entities).toHaveLength(3);
      const names = body.entities.map((e) => e.name);
      expect(names).toEqual(["Alpha Corp", "DeFi Development Corp", "Zulu Corp"]);
      for (const e of body.entities) {
        expect(typeof e.id).toBe("string");
        expect(typeof e.name).toBe("string");
        expect(typeof e.type).toBe("string");
        expect(e.latest_verdict).toBe("reconciled");
        expect(e.snapshot).not.toBeNull();
      }
    } finally {
      closeDatabase(db);
    }
  });
});

describe("GET /verdict/{entity}", () => {
  it("returns reconciled for the clean entity with https evidence and no-store", async () => {
    const { db } = freshDb();
    try {
      seedThree(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/verdict/defi-development-corp");
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("no-store");
      const body = (await res.json()) as {
        verdict: string;
        evidence: Array<{ source_url: string }>;
        snapshot: { hash: string };
      };
      expect(body.verdict).toBe("reconciled");
      expect(Array.isArray(body.evidence)).toBe(true);
      for (const row of body.evidence) {
        expect(typeof row.source_url).toBe("string");
        expect(row.source_url.length).toBeGreaterThan(0);
        expect(row.source_url.startsWith("https://")).toBe(true);
      }
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 404 unknown_entity for a valid but unknown id", async () => {
    const { db } = freshDb();
    try {
      seedThree(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/verdict/no-such-entity-xyz");
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("unknown_entity");
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 404 no_verdict for a tracked entity without a verdict", async () => {
    const { db } = freshDb();
    try {
      seedThree(db);
      upsertEntity(db, {
        id: "lonely-entity",
        name: "Lonely Entity",
        coin: "solana",
        type: "company",
      });
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/verdict/lonely-entity");
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("no_verdict");
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 400 invalid_entity_id for a malformed id", async () => {
    const { db } = freshDb();
    try {
      seedThree(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/verdict/BAD_ID!!");
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("invalid_entity_id");
    } finally {
      closeDatabase(db);
    }
  });
});

describe("GET /verdict/{hash}", () => {
  it("replays byte-identically with immutable cache and matching snapshot.hash", async () => {
    const { db } = freshDb();
    try {
      const { hashes } = seedThree(db);
      const hash = hashes.get("defi-development-corp") as string;
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const first = await app.request(`/verdict/${hash}`);
      expect(first.status).toBe(200);
      expect(first.headers.get("cache-control")).toContain("immutable");
      const firstBody = await first.text();
      const secondBody = await (await app.request(`/verdict/${hash}`)).text();
      expect(secondBody).toBe(firstBody);
      expect(sha256Hex(firstBody)).toBe(sha256Hex(secondBody));
      const parsed = JSON.parse(firstBody) as { snapshot: { hash: string } };
      expect(parsed.snapshot.hash).toBe(hash);
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 404 unknown_hash for a well-formed unknown hash", async () => {
    const { db } = freshDb();
    try {
      seedThree(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request(`/verdict/sha256:${"1".repeat(64)}`);
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("unknown_hash");
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 400 invalid_hash for a sha256: prefixed malformed hash", async () => {
    const { db } = freshDb();
    try {
      seedThree(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/verdict/sha256:zzzz");
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("invalid_hash");
    } finally {
      closeDatabase(db);
    }
  });
});

describe("GET /health", () => {
  it("returns denominators, last_run, and no-store", async () => {
    const { db } = freshDb();
    try {
      seedThree(db);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/health");
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("no-store");
      const body = (await res.json()) as {
        status: string;
        engine_version: string;
        thresholds: Record<string, unknown>;
        warnings: string[];
        counts: Record<string, number>;
        denominators: { tracked: number };
        last_run: unknown;
      };
      expect(typeof body.status).toBe("string");
      expect(typeof body.engine_version).toBe("string");
      expect(body.thresholds).toBeDefined();
      expect(Array.isArray(body.warnings)).toBe(true);
      expect(body.counts).toBeDefined();
      expect(body.denominators.tracked).toBe(3);
      expect("last_run" in body).toBe(true);
    } finally {
      closeDatabase(db);
    }
  });
});
