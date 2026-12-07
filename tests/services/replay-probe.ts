// Helper for tests/services/replay.test.ts: recomputes a stored verdict in a
// brand-new OS process and prints the SHA-256 of the canonical bytes.
import { DatabaseSync } from "node:sqlite";
import { sha256Hex } from "../../src/domain/canonical.js";
import { replayVerdict } from "../../src/services/verdict-service.js";

const args = process.argv.slice(2);
const dbPath = args[0];
const hash = args[1];
if (dbPath === undefined || hash === undefined) {
  console.error("usage: replay-probe.ts <db-path> <hash>");
  process.exit(2);
}
const db = new DatabaseSync(dbPath);
try {
  process.stdout.write(sha256Hex(replayVerdict(db, hash)));
} finally {
  db.close();
}
