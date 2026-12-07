import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const DEFAULT_DB_PATH = "./data/footing.sqlite";

export function resolveDbPath(): string {
  const value = process.env.FOOTING_DB_PATH;
  return value !== undefined && value !== "" ? value : DEFAULT_DB_PATH;
}

function resolveSchemaPath(): string {
  const candidates: string[] = [];
  try {
    candidates.push(join(dirname(fileURLToPath(import.meta.url)), "schema.sql"));
  } catch {
    // import.meta.url unavailable: fall through to cwd candidates below.
    // (empty block would trip lint; this comment keeps intent explicit)
    candidates.push("");
  }
  candidates.push(resolve(process.cwd(), "src/db/schema.sql"));
  candidates.push(resolve(process.cwd(), "dist/db/schema.sql"));
  for (const candidate of candidates) {
    if (candidate === "") {
      continue;
    }
    try {
      readFileSync(candidate, "utf-8");
      return candidate;
    } catch {
      // Not here: try the next candidate.
    }
  }
  throw new Error(`database: schema.sql not found (tried ${candidates.join(", ")})`);
}

export function openDatabase(path: string = resolveDbPath()): DatabaseSync {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec(readFileSync(resolveSchemaPath(), "utf-8"));
  return db;
}

export function closeDatabase(db: DatabaseSync): void {
  db.close();
}
