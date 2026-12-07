import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { closeDatabase, openDatabase } from "../../src/db/database.js";
import {
  getSnapshotInputs,
  getVerdictJson,
  insertSnapshot,
  insertVerdict,
  upsertEntity,
} from "../../src/db/repository.js";
import { canonicalHash } from "../../src/domain/canonical.js";
import { fixtureSnapshotClean } from "../fixtures.js";

const FIVE_TABLES = ["entities", "snapshots", "verdicts", "runs", "prices"];

function freshDb(): { db: DatabaseSync; path: string } {
  const path = join(mkdtempSync(join(tmpdir(), "footing-repo-")), "test.sqlite");
  return { db: openDatabase(path), path };
}

function tableNames(db: DatabaseSync): string[] {
  const rows = db
    .prepare("SELECT name AS name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  return rows.map((r) => r.name);
}

function journalMode(db: DatabaseSync): string {
  const row = db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
  return row.journal_mode;
}

describe("schema and journal mode", () => {
  it("creates the five ledger tables and stays in WAL across two startups", () => {
    const { db, path } = freshDb();
    try {
      for (const table of FIVE_TABLES) {
        expect(tableNames(db)).toContain(table);
      }
      expect(journalMode(db)).toBe("wal");
    } finally {
      closeDatabase(db);
    }
    const reopened = openDatabase(path);
    try {
      for (const table of FIVE_TABLES) {
        expect(tableNames(reopened)).toContain(table);
      }
      expect(journalMode(reopened)).toBe("wal");
    } finally {
      closeDatabase(reopened);
    }
  });

  it("schema.sql declares all five tables", () => {
    const schema = readFileSync("src/db/schema.sql", "utf-8");
    for (const table of FIVE_TABLES) {
      expect(schema).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
  });
});

describe("double insert is a no-op", () => {
  it("inserting the same snapshot hash twice leaves exactly one row", () => {
    const { db } = freshDb();
    try {
      const snapshot = fixtureSnapshotClean();
      const hash = canonicalHash(snapshot);
      for (let i = 0; i < 2; i++) {
        upsertEntity(db, snapshot.entity);
        insertSnapshot(db, snapshot, hash);
        insertVerdict(db, hash, snapshot.entity.id, "reconciled", '{"v":1}');
      }
      const count = (
        db.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE hash = ?").get(hash) as {
          n: number;
        }
      ).n;
      expect(count).toBe(1);
      const verdictCount = (
        db.prepare("SELECT COUNT(*) AS n FROM verdicts WHERE hash = ?").get(hash) as {
          n: number;
        }
      ).n;
      expect(verdictCount).toBe(1);
      expect(getSnapshotInputs(db, hash)).not.toBeNull();
      expect(getVerdictJson(db, hash)).toBe('{"v":1}');
    } finally {
      closeDatabase(db);
    }
  });
});

describe("rule_config_json equality", () => {
  it("embedded rule_config deep-equals the rule_config_json column", () => {
    const { db } = freshDb();
    try {
      const snapshot = fixtureSnapshotClean();
      const hash = canonicalHash(snapshot);
      upsertEntity(db, snapshot.entity);
      insertSnapshot(db, snapshot, hash);
      const row = db.prepare("SELECT inputs_json AS inputsJson, rule_config_json AS ruleConfigJson FROM snapshots WHERE hash = ?").get(hash) as {
        inputsJson: string;
        ruleConfigJson: string;
      };
      expect(JSON.parse(row.inputsJson).rule_config).toEqual(JSON.parse(row.ruleConfigJson));
      expect(JSON.parse(row.ruleConfigJson)).toEqual(snapshot.rule_config);
    } finally {
      closeDatabase(db);
    }
  });
});

describe("insert-only repository", () => {
  it("contains no row-rewriting statements", () => {
    const source = readFileSync("src/db/repository.ts", "utf-8");
    expect(source).not.toMatch(/\bUPDATE\b/);
    expect(source).not.toMatch(/\bDELETE\b/);
  });
});
