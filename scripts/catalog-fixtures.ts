import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { classify } from "../src/domain/verdict.js";
import type { Snapshot } from "../src/domain/types.js";
import { evaluateAllRules } from "../src/rules/index.js";

const USAGE = `footing fixtures:catalog — print an entity x rule (R1-R5) matrix from recordings.

Usage: npm run fixtures:catalog [-- --dir <path>]

Options:
  --help         Print this usage and exit 0.
  --dir <path>   Recordings root (default: fixtures/recorded). Read recursively.

Input contract: each *.json file must be Snapshot-shaped (an object with a
"transactions" array; extra keys such as "synthetic" or "label" are tolerated).
Files that do not match are skipped silently.
`;

function isHelp(argv: string[]): boolean {
  return argv.includes("--help") || argv.includes("-h");
}

function flagValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`catalog: ${name} requires a value`);
  }
  return value;
}

function collectJsonFiles(dir: string, found: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries.sort()) {
    const full = join(dir, entry);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      collectJsonFiles(full, found);
    } else if (stat.isFile() && entry.endsWith(".json")) {
      found.push(full);
    }
  }
}

export async function runCatalog(
  argv: string[],
  _env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (isHelp(argv)) {
    process.stdout.write(USAGE);
    return 0;
  }
  let dir = "fixtures/recorded";
  try {
    const value = flagValue(argv, "--dir");
    if (value !== undefined) {
      dir = value;
    }
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 1;
  }

  const files: string[] = [];
  if (existsSync(dir)) {
    collectJsonFiles(dir, files);
  }
  const rows: string[] = [];
  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
    } catch {
      continue;
    }
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      !Array.isArray((parsed as Record<string, unknown>).transactions)
    ) {
      continue;
    }
    try {
      const snapshot = parsed as Snapshot;
      const outcomes = evaluateAllRules(snapshot);
      const verdict = classify(snapshot, outcomes);
      const byId = new Map(outcomes.map((o) => [o.id, o.result]));
      const entity =
        snapshot.entity !== null &&
        typeof snapshot.entity === "object" &&
        typeof (snapshot.entity as { id?: unknown }).id === "string" &&
        ((snapshot.entity as { id: string }).id.length > 0)
          ? (snapshot.entity as { id: string }).id
          : basename(file, ".json");
      rows.push(
        [
          entity,
          verdict,
          byId.get("R1") ?? "?",
          byId.get("R2") ?? "?",
          byId.get("R3") ?? "?",
          byId.get("R4") ?? "?",
          byId.get("R5") ?? "?",
        ].join("\t"),
      );
    } catch {
      continue;
    }
  }
  if (rows.length === 0) {
    process.stderr.write(`catalog: no recordings found in ${dir}\n`);
    return 1;
  }
  process.stdout.write("entity\tverdict\tR1\tR2\tR3\tR4\tR5\n");
  for (const row of rows) {
    process.stdout.write(`${row}\n`);
  }
  return 0;
}

const isMain =
  process.argv[1] !== undefined &&
  /scripts\/catalog-fixtures(\.ts)?$/.test(process.argv[1]);

if (isMain) {
  runCatalog(process.argv.slice(2)).then(
    (code) => {
      process.exit(code);
    },
    (err: unknown) => {
      process.stderr.write(`catalog: ${(err as Error).message}\n`);
      process.exit(1);
    },
  );
}
