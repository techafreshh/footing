import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveManifestPath } from "../src/clients/fixture-transport.js";
import { loadConfig } from "../src/config.js";
import { closeDatabase, openDatabase, resolveDbPath } from "../src/db/database.js";
import { classify } from "../src/domain/verdict.js";
import type { RuleOutcome } from "../src/domain/types.js";
import { loadEnv } from "../src/env.js";
import { evaluateAllRules } from "../src/rules/index.js";
import type { EvaluatedSnapshot } from "../src/ingest/recordings.js";
import {
  loadRecordedSnapshots,
  missingScenariosLine,
} from "../src/ingest/recordings.js";
import { storeSnapshotAndVerdict } from "../src/services/verdict-service.js";

const USAGE = `footing seed:fixtures — seed the database and scenario files from the recordings.

Usage: npm run seed:fixtures [-- --dir <path>] [--scenarios <dir>] [--db <path>]

Offline only: derives canonical snapshots from fixtures/recorded/ plus
fixtures/manifest.json through the same ingest normalization the watcher
uses, writes one fixtures/scenarios/*.json file per witnessed scenario
(each carrying top-level expect.verdict), and inserts every resolved
snapshot idempotently. Never invents data: scenarios without a witness in
the recordings fail loudly instead of being synthesized.

Options:
  --help               Print this usage and exit 0.
  --dir <path>         Recordings root (default: fixtures/recorded).
  --scenarios <dir>    Scenario output dir (default: fixtures/scenarios).
  --db <path>          SQLite path (default: FOOTING_DB_PATH or ./data/footing.sqlite).
`;

interface WitnessSpec {
  scenario: string;
  ruleId: string;
  entityId: string;
  // chain-unavailable witnesses R5 no_published_address (unavailable);
  // every other scenario witnesses a fire of its rule.
  unavailableReason?: string;
}

const WITNESSES: WitnessSpec[] = [
  { scenario: "broken-chain", ruleId: "R1", entityId: "forward-industries" },
  { scenario: "price-band", ruleId: "R2", entityId: "galaxy-digital-holdings-ltd" },
  { scenario: "cost-basis", ruleId: "R3", entityId: "defi-dev" },
  {
    scenario: "chain-unavailable",
    ruleId: "R5",
    entityId: "exodus-movement",
    unavailableReason: "chain_read_failed",
  },
];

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
    throw new Error(`seed: ${name} requires a value`);
  }
  return value;
}

function qualifies(outcomes: RuleOutcome[], spec: WitnessSpec): boolean {
  const outcome = outcomes.find((o) => o.id === spec.ruleId);
  if (outcome === undefined) {
    return false;
  }
  if (spec.unavailableReason !== undefined) {
    return (
      outcome.result === "unavailable" && outcome.reason === spec.unavailableReason
    );
  }
  return outcome.result === "fire";
}

function pickWitness(
  evaluated: EvaluatedSnapshot[],
  spec: WitnessSpec,
): EvaluatedSnapshot {
  const candidates = evaluated.filter((e) => qualifies(e.outcomes, spec));
  if (candidates.length === 0) {
    throw new Error(
      `seed: scenario "${spec.scenario}" has no witness in the recordings ` +
        `(no resolved entity qualifies on ${spec.ruleId}); refusing to invent one`,
    );
  }
  const preferred = candidates.find((e) => e.listing.entityId === spec.entityId);
  if (preferred !== undefined) {
    return preferred;
  }
  const [first] = [...candidates].sort((a, b) =>
    a.listing.entityId < b.listing.entityId ? -1 : 1,
  );
  if (first === undefined) {
    throw new Error(`seed: scenario "${spec.scenario}" has no witness`);
  }
  return first;
}

export async function runSeed(
  argv: string[],
  _env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (isHelp(argv)) {
    process.stdout.write(USAGE);
    return 0;
  }
  let recordedDir = "fixtures/recorded";
  let scenariosDir = "fixtures/scenarios";
  let dbPath: string | undefined;
  try {
    const dir = flagValue(argv, "--dir");
    if (dir !== undefined) {
      recordedDir = dir;
    }
    const out = flagValue(argv, "--scenarios");
    if (out !== undefined) {
      scenariosDir = out;
    }
    dbPath = flagValue(argv, "--db");
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 1;
  }

  loadEnv();
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    process.stderr.write(`seed: ${(err as Error).message}\n`);
    return 1;
  }
  let manifestPath: string;
  try {
    manifestPath = resolveManifestPath(recordedDir);
  } catch (err) {
    process.stderr.write(`seed: ${(err as Error).message}\n`);
    return 1;
  }

  let universe;
  try {
    universe = await loadRecordedSnapshots({
      recordedDir,
      manifestPath,
      config,
    });
  } catch (err) {
    process.stderr.write(`seed: ${(err as Error).message}\n`);
    return 1;
  }

  const store = openDatabase(dbPath ?? resolveDbPath());
  try {
    mkdirSync(scenariosDir, { recursive: true });
    for (const item of universe.evaluated) {
      storeSnapshotAndVerdict(store, item.snapshot);
    }
    for (const spec of WITNESSES) {
      if (spec.scenario === "chain-unavailable") {
        // Constructed-observation-only overlay: the recordings always resolve
        // to no_address, so no recorded snapshot can witness a transport
        // failure. Reuse the preferred witness trail verbatim and overlay
        // only the chain observation plus a chain-scoped error.
        const base =
          universe.evaluated.find(
            (e) => e.listing.entityId === spec.entityId,
          ) ?? pickWitness(universe.evaluated, { ...spec, unavailableReason: "no_published_address" });
        const overlay = {
          ...base.snapshot,
          chain: {
            status: "error" as const,
            address: base.snapshot.chain.address,
            total_lamports: null,
            slot: null,
          },
          fetch: {
            errors: [
              ...base.snapshot.fetch.errors,
              {
                scope: "chain",
                message: "chain read failed: simulated transport failure",
              },
            ],
          },
        };
        const outcomes = evaluateAllRules(overlay);
        const verdict = classify(overlay, outcomes);
        const fired = outcomes
          .filter((o) => o.result === "fire")
          .map((o) => o.id);
        storeSnapshotAndVerdict(store, overlay);
        const scenario = {
          ...overlay,
          expect: { verdict, fired },
        };
        writeFileSync(
          join(scenariosDir, `${spec.scenario}.json`),
          `${JSON.stringify(scenario, null, 2)}\n`,
          "utf-8",
        );
        process.stdout.write(
          `seed: scenario ${spec.scenario} <- ${base.listing.entityId} ` +
            `(verdict=${verdict} fired=${fired.join(",") || "none"})\n`,
        );
        continue;
      }
      let witness: EvaluatedSnapshot;
      try {
        witness = pickWitness(universe.evaluated, spec);
      } catch (err) {
        process.stderr.write(`${(err as Error).message}\n`);
        return 1;
      }
      const fired = witness.outcomes
        .filter((o) => o.result === "fire")
        .map((o) => o.id);
      const scenario = {
        ...witness.snapshot,
        expect: { verdict: witness.verdict, fired },
      };
      writeFileSync(
        join(scenariosDir, `${spec.scenario}.json`),
        `${JSON.stringify(scenario, null, 2)}\n`,
        "utf-8",
      );
      process.stdout.write(
        `seed: scenario ${spec.scenario} <- ${witness.listing.entityId} ` +
          `(verdict=${witness.verdict} fired=${fired.join(",") || "none"})\n`,
      );
    }
    process.stdout.write(
      `seed: stored ${universe.evaluated.length + 1} snapshots ` +
        `(${universe.evaluated.length} recorded plus the chain-unavailable ` +
        `error overlay, ${universe.unresolved.length} unresolved, never guessed)\n`,
    );
    process.stdout.write(`${missingScenariosLine()}\n`);
    return 0;
  } finally {
    closeDatabase(store);
  }
}

const isMain =
  process.argv[1] !== undefined &&
  /scripts\/seed-fixture-db(\.ts)?$/.test(process.argv[1]);

if (isMain) {
  runSeed(process.argv.slice(2)).then(
    (code) => {
      process.exit(code);
    },
    (err: unknown) => {
      process.stderr.write(`seed: ${(err as Error).message}\n`);
      process.exit(1);
    },
  );
}
