import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";
import { closeDatabase, openDatabase } from "../../src/db/database.js";
import { sha256Hex } from "../../src/domain/canonical.js";
import { createApp } from "../../src/http/app.js";
import {
  ReplayMismatchError,
  replayVerdict,
  storeSnapshotAndVerdict,
} from "../../src/services/verdict-service.js";
import { fixtureSnapshotClean } from "../fixtures.js";

function freshDb(): { db: DatabaseSync; path: string } {
  const path = join(mkdtempSync(join(tmpdir(), "footing-replay-")), "test.sqlite");
  return { db: openDatabase(path), path };
}

function tamperVerdict(db: DatabaseSync, hash: string): string {
  const tampered = '{"tampered":true}';
  db.exec(`UPDATE verdicts SET verdict_json = '${tampered}' WHERE hash = '${hash}'`);
  return tampered;
}

function probeSha256(dbPath: string, hash: string): string {
  return execFileSync(
    process.execPath,
    [join(process.cwd(), "node_modules/tsx/dist/cli.mjs"), "tests/services/replay-probe.ts", dbPath, hash],
    { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

describe("replay service", () => {
  it("replays deterministically in-process", () => {
    const { db } = freshDb();
    try {
      const { hash, verdictJson } = storeSnapshotAndVerdict(db, fixtureSnapshotClean());
      expect(replayVerdict(db, hash)).toBe(verdictJson);
      expect(replayVerdict(db, hash)).toBe(replayVerdict(db, hash));
      expect(sha256Hex(replayVerdict(db, hash))).toBe(sha256Hex(verdictJson));
    } finally {
      closeDatabase(db);
    }
  });

  it("throws replay_mismatch on tampered verdict bytes without returning them", () => {
    const { db } = freshDb();
    try {
      const { hash } = storeSnapshotAndVerdict(db, fixtureSnapshotClean());
      const tampered = tamperVerdict(db, hash);
      let thrown: unknown;
      try {
        replayVerdict(db, hash);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(ReplayMismatchError);
      expect((thrown as ReplayMismatchError).code).toBe("replay_mismatch");
      expect((thrown as Error).message).not.toContain(tampered);
    } finally {
      closeDatabase(db);
    }
  });

  it("computes identical SHA-256 in two separate processes", () => {
    const { db, path } = freshDb();
    let hash: string;
    let expected: string;
    try {
      ({ hash } = storeSnapshotAndVerdict(db, fixtureSnapshotClean()));
      expected = sha256Hex(replayVerdict(db, hash));
    } finally {
      closeDatabase(db);
    }
    expect(probeSha256(path, hash)).toBe(expected);
    expect(probeSha256(path, hash)).toBe(expected);
  });
});

describe("GET /verdict/:hash", () => {
  it("returns byte-identical bodies on repeat reads", async () => {
    const { db } = freshDb();
    try {
      const { hash, verdictJson } = storeSnapshotAndVerdict(db, fixtureSnapshotClean());
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const first = await app.request(`/verdict/${hash}`);
      expect(first.status).toBe(200);
      expect(first.headers.get("content-type")).toContain("application/json");
      const firstBody = await first.text();
      const secondBody = await (await app.request(`/verdict/${hash}`)).text();
      expect(firstBody).toBe(secondBody);
      expect(firstBody).toBe(verdictJson);
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 500 replay_mismatch on tamper without the tampered bytes", async () => {
    const { db } = freshDb();
    try {
      const { hash } = storeSnapshotAndVerdict(db, fixtureSnapshotClean());
      const tampered = tamperVerdict(db, hash);
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request(`/verdict/${hash}`);
      expect(res.status).toBe(500);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("replay_mismatch");
      const reread = await app.request(`/verdict/${hash}`);
      expect(await reread.text()).not.toContain(tampered);
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 404 unknown_hash for unknown hashes", async () => {
    const { db } = freshDb();
    try {
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request(`/verdict/sha256:${"0".repeat(64)}`);
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("unknown_hash");
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 400 invalid_hash for malformed hashes", async () => {
    const { db } = freshDb();
    try {
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/verdict/sha256:zzzz");
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("invalid_hash");
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 400 invalid_entity_id for malformed entity ids", async () => {
    const { db } = freshDb();
    try {
      const app = createApp({ config: loadConfig("config/footing.config.json"), store: db });
      const res = await app.request("/verdict/BAD_ID!!");
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("invalid_entity_id");
    } finally {
      closeDatabase(db);
    }
  });

  it("returns 404 unknown_hash without a store", async () => {
    const app = createApp({ config: loadConfig("config/footing.config.json") });
    const res = await app.request(`/verdict/sha256:${"f".repeat(64)}`);
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("unknown_hash");
  });
});
