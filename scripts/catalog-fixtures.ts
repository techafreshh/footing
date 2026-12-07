import { resolveManifestPath } from "../src/clients/fixture-transport.js";
import { loadConfig } from "../src/config.js";
import { loadEnv } from "../src/env.js";
import {
  loadRecordedSnapshots,
  missingScenariosLine,
} from "../src/ingest/recordings.js";

const USAGE = `footing fixtures:catalog — print an entity x rule (R1-R5) matrix from the recordings.

Usage: npm run fixtures:catalog [-- --dir <path>]

Derives canonical snapshots from fixtures/recorded/ plus
fixtures/manifest.json through the same ingest normalization the watcher
uses (zero usd values to null, stable date-ascending order, signed deltas,
truncated detection), then evaluates R1-R5 per resolved entity. Unresolved
listings are counted and never guessed.

Options:
  --help         Print this usage and exit 0.
  --dir <path>   Recordings root (default: fixtures/recorded). Read recursively.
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

  loadEnv();
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    process.stderr.write(`catalog: ${(err as Error).message}\n`);
    return 1;
  }
  let manifestPath: string;
  try {
    manifestPath = resolveManifestPath(dir);
  } catch {
    process.stderr.write(`catalog: no recordings found in ${dir}\n`);
    return 1;
  }

  let universe;
  try {
    universe = await loadRecordedSnapshots({
      recordedDir: dir,
      manifestPath,
      config,
    });
  } catch (err) {
    process.stderr.write(`catalog: ${(err as Error).message}\n`);
    if (/no listings|no entries|missing or invalid/.test((err as Error).message)) {
      process.stderr.write(`catalog: no recordings found in ${dir}\n`);
    }
    return 1;
  }
  if (universe.evaluated.length === 0) {
    process.stderr.write(`catalog: no recordings found in ${dir}\n`);
    return 1;
  }

  process.stdout.write("entity\tverdict\tR1\tR2\tR3\tR4\tR5\n");
  for (const item of universe.evaluated) {
    const byId = new Map(item.outcomes.map((o) => [o.id, o.result]));
    process.stdout.write(
      [
        item.listing.entityId,
        item.verdict,
        byId.get("R1") ?? "?",
        byId.get("R2") ?? "?",
        byId.get("R3") ?? "?",
        byId.get("R4") ?? "?",
        byId.get("R5") ?? "?",
      ].join("\t") + "\n",
    );
  }
  process.stdout.write(
    `unresolved: ${universe.unresolved.length} (never guessed)\n`,
  );
  process.stdout.write(`${missingScenariosLine()}\n`);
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
