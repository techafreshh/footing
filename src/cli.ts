#!/usr/bin/env node
import { fixedClock, systemClock } from "./clock.js";
import type { Clock } from "./clock.js";
import {
  createLiveTransport,
  getApiKey,
  resolveBaseUrl,
} from "./clients/coingecko.js";
import {
  createFixtureTransport,
  resolveManifestPath,
} from "./clients/fixture-transport.js";
import type { Transport } from "./clients/transport.js";
import { loadAllowlist } from "./allowlist.js";
import type { Allowlist } from "./allowlist.js";
import {
  createSolanaChainReader,
  resolveSolanaRpcUrl,
} from "./clients/solana.js";
import type { SolanaChainReader } from "./clients/solana.js";
import { loadConfig } from "./config.js";
import { closeDatabase, openDatabase, resolveDbPath } from "./db/database.js";
import { canonicalize } from "./domain/canonical.js";
import { loadEnv } from "./env.js";
import { watchOnce } from "./watcher.js";
import { ENTITY_ID_RE, HASH_RE } from "./http/errors.js";
import {
  NoVerdictError,
  UnknownEntityError,
  getLatestVerdictByEntity,
  listEntitiesWithVerdicts,
} from "./services/entity-service.js";
import { getDenominators, getHealth } from "./services/health-service.js";
import {
  ReplayMismatchError,
  UnknownVerdictError,
  replayVerdict,
} from "./services/verdict-service.js";

const USAGE = `footing — offline analyst commands plus one watcher pass.

Usage:
  footing watch --once [--db <path>] [--fixture-dir <dir>] [--clock <iso>]
  footing entities [--db <path>] [--json]
  footing verdict <entity> [--db <path>]
  footing replay <hash> [--db <path>]
  footing report [--db <path>] [--json]
  footing health [--db <path>] [--json]

Options:
  --once             Required for watch: run a single pass and exit.
  --db <path>        SQLite path (default: FOOTING_DB_PATH or ./data/footing.sqlite).
  --fixture-dir <dir>  Recordings root for watch --once offline runs.
  --clock <iso>      Freeze time at the given ISO timestamp (tests only).
  --json             Print canonical JSON instead of the text table (entities, report, health).

Exit codes: 0 success, 2 usage/validation, 3 unknown entity/hash, 4 replay mismatch.
`;

function flagValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`watch: ${name} requires a value`);
  }
  return value;
}

function hasFlag(argv: string[], name: string): boolean {
  return argv.includes(name);
}

function rejectUnknownFlags(argv: string[], cmd: string, allowed: string[]): number | null {
  for (const arg of argv) {
    if (arg.startsWith("--") && !allowed.includes(arg)) {
      process.stderr.write(`${cmd}: unknown flag '${arg}'.\n`);
      return 2;
    }
  }
  return null;
}

function resolveDbFlag(argv: string[], cmd: string): { path?: string; code?: number } {
  try {
    const value = flagValue(argv, "--db");
    return { path: value };
  } catch (err) {
    process.stderr.write(`${cmd}: ${(err as Error).message}\n`);
    return { code: 2 };
  }
}

function positionalArgs(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--db") {
      i += 1;
      continue;
    }
    if (arg === "--json") {
      continue;
    }
    if (arg.startsWith("--")) {
      continue;
    }
    out.push(arg);
  }
  return out;
}

export async function runWatch(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (!argv.includes("--once")) {
    process.stderr.write(USAGE);
    process.stderr.write("watch: --once is required; without it nothing runs.\n");
    return 1;
  }
  if (argv[0] !== "watch") {
    process.stderr.write(USAGE);
    process.stderr.write("watch: expected the watch command.\n");
    return 1;
  }
  let dbPath: string | undefined;
  let fixtureDir: string | undefined;
  let clockIso: string | undefined;
  try {
    dbPath = flagValue(argv, "--db");
    fixtureDir = flagValue(argv, "--fixture-dir");
    clockIso = flagValue(argv, "--clock");
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 1;
  }

  loadEnv();
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    process.stderr.write(`watch: ${(err as Error).message}\n`);
    return 1;
  }
  let allowlist: Allowlist;
  try {
    allowlist = loadAllowlist(config.chain.allowlist);
  } catch (err) {
    process.stderr.write(`watch: ${(err as Error).message}\n`);
    return 1;
  }
  const rpcUrl = resolveSolanaRpcUrl(env);
  let reader: SolanaChainReader | undefined;
  if (rpcUrl !== undefined) {
    reader =
      allowlist.length === 0
        ? undefined
        : createSolanaChainReader({
            endpoint: rpcUrl,
            commitment: config.chain.commitment,
          });
  }
  const clock: Clock =
    clockIso !== undefined ? fixedClock(clockIso) : systemClock;

  let transport: Transport;
  if (fixtureDir !== undefined) {
    let manifestPath: string;
    try {
      manifestPath = resolveManifestPath(fixtureDir);
    } catch (err) {
      process.stderr.write(`watch: ${(err as Error).message}\n`);
      return 1;
    }
    transport = createFixtureTransport({
      recordedDir: fixtureDir,
      manifestPath,
    });
  } else {
    let apiKey: string;
    try {
      apiKey = getApiKey(env);
    } catch {
      process.stderr.write(
        "watch: COINGECKO_API_KEY is not set; pass --fixture-dir for an offline run.\n",
      );
      return 1;
    }
    transport = createLiveTransport({
      baseUrl: resolveBaseUrl(env),
      apiKey,
    });
  }

  const store = openDatabase(dbPath ?? resolveDbPath());
  try {
    const result = await watchOnce({
      transport,
      clock,
      store,
      config,
      chain: { allowlist, ...(reader !== undefined ? { reader } : {}) },
    });
    process.stdout.write(
      `watch: status=${result.status} resolved=${result.resolved} ` +
        `unresolved=${result.unresolved} verdicts=${result.verdicts} ` +
        `run=${result.runId}\n`,
    );
    return result.status === "failed" ? 1 : 0;
  } finally {
    closeDatabase(store);
  }
}

export async function runEntities(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  void env;
  const bad = rejectUnknownFlags(argv, "entities", ["--db", "--json"]);
  if (bad !== null) {
    return bad;
  }
  const dbFlag = resolveDbFlag(argv, "entities");
  if (dbFlag.code !== undefined) {
    return dbFlag.code;
  }
  loadEnv();
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    process.stderr.write(`entities: ${(err as Error).message}\n`);
    return 1;
  }
  const store = openDatabase(dbFlag.path ?? resolveDbPath());
  try {
    const denominators = getDenominators(store, config);
    const entities = listEntitiesWithVerdicts(store);
    if (hasFlag(argv, "--json")) {
      process.stdout.write(
        `${canonicalize({ coin: config.coin, denominators, entities })}\n`,
      );
      return 0;
    }
    process.stdout.write(
      `tracked=${denominators.tracked} listed=${denominators.listed} ` +
        `with_treasury_address=${denominators.with_treasury_address} ` +
        `enumeration_complete=${denominators.enumeration_complete}\n`,
    );
    for (const e of entities) {
      process.stdout.write(
        `${e.id}\t${e.name}\t${e.type}\t${e.latest_verdict ?? "no_verdict"}\t${e.snapshot?.hash ?? "-"}\n`,
      );
    }
    return 0;
  } finally {
    closeDatabase(store);
  }
}

export async function runVerdict(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  void env;
  const bad = rejectUnknownFlags(argv, "verdict", ["--db", "--json"]);
  if (bad !== null) {
    return bad;
  }
  const dbFlag = resolveDbFlag(argv, "verdict");
  if (dbFlag.code !== undefined) {
    return dbFlag.code;
  }
  const positional = positionalArgs(argv);
  const entityId = positional[0];
  if (entityId === undefined || positional.length !== 1) {
    process.stderr.write("verdict: expected exactly one <entity> argument.\n");
    process.stderr.write(USAGE);
    return 2;
  }
  if (!ENTITY_ID_RE.test(entityId)) {
    process.stderr.write(`verdict: invalid entity id '${entityId}'.\n`);
    return 2;
  }
  loadEnv();
  const store = openDatabase(dbFlag.path ?? resolveDbPath());
  try {
    try {
      const { verdictJson } = getLatestVerdictByEntity(store, entityId);
      process.stdout.write(`${verdictJson}\n`);
      return 0;
    } catch (err) {
      if (err instanceof UnknownEntityError || err instanceof NoVerdictError) {
        process.stderr.write(`verdict: ${(err as Error).message}\n`);
        return 3;
      }
      throw err;
    }
  } finally {
    closeDatabase(store);
  }
}

export async function runReplay(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  void env;
  const bad = rejectUnknownFlags(argv, "replay", ["--db"]);
  if (bad !== null) {
    return bad;
  }
  const dbFlag = resolveDbFlag(argv, "replay");
  if (dbFlag.code !== undefined) {
    return dbFlag.code;
  }
  const positional = positionalArgs(argv);
  const hash = positional[0];
  if (hash === undefined || positional.length !== 1) {
    process.stderr.write("replay: expected exactly one <hash> argument.\n");
    process.stderr.write(USAGE);
    return 2;
  }
  if (!HASH_RE.test(hash)) {
    process.stderr.write(`replay: invalid hash '${hash}'.\n`);
    return 2;
  }
  loadEnv();
  const store = openDatabase(dbFlag.path ?? resolveDbPath());
  try {
    try {
      const bytes = replayVerdict(store, hash);
      process.stdout.write(`${bytes}\n`);
      return 0;
    } catch (err) {
      if (err instanceof UnknownVerdictError) {
        process.stderr.write(`replay: ${(err as Error).message}\n`);
        return 3;
      }
      if (err instanceof ReplayMismatchError) {
        process.stderr.write(`replay: ${(err as Error).message}\n`);
        return 4;
      }
      throw err;
    }
  } finally {
    closeDatabase(store);
  }
}

export async function runReport(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  void env;
  const bad = rejectUnknownFlags(argv, "report", ["--db", "--json"]);
  if (bad !== null) {
    return bad;
  }
  const dbFlag = resolveDbFlag(argv, "report");
  if (dbFlag.code !== undefined) {
    return dbFlag.code;
  }
  loadEnv();
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    process.stderr.write(`report: ${(err as Error).message}\n`);
    return 1;
  }
  const store = openDatabase(dbFlag.path ?? resolveDbPath());
  try {
    const denominators = getDenominators(store, config);
    const entities = listEntitiesWithVerdicts(store);
    const verdict_counts: Record<string, number> = {
      reconciled: 0,
      anomalous: 0,
      stale: 0,
      unverifiable: 0,
      no_verdict: 0,
    };
    for (const e of entities) {
      const key = e.latest_verdict ?? "no_verdict";
      verdict_counts[key] = (verdict_counts[key] ?? 0) + 1;
    }
    if (hasFlag(argv, "--json")) {
      process.stdout.write(
        `${canonicalize({ coin: config.coin, denominators, verdict_counts, entities })}\n`,
      );
      return 0;
    }
    process.stdout.write(
      `${verdict_counts["unverifiable"] ?? 0} of ${denominators.tracked} tracked Solana treasury entities are unverifiable, ` +
        `where ${denominators.tracked} is ${denominators.listed} entities listed by Coingecko.\n`,
    );
    process.stdout.write(
      `${denominators.with_treasury_address} of ${denominators.tracked} publish a treasury address that can be checked onchain.\n`,
    );
    process.stdout.write(
      `reconciled=${verdict_counts["reconciled"] ?? 0} anomalous=${verdict_counts["anomalous"] ?? 0} ` +
        `stale=${verdict_counts["stale"] ?? 0} unverifiable=${verdict_counts["unverifiable"] ?? 0} ` +
        `no_verdict=${verdict_counts["no_verdict"] ?? 0}\n`,
    );
    for (const e of entities) {
      process.stdout.write(
        `${e.id}\t${e.name}\t${e.type}\t${e.latest_verdict ?? "no_verdict"}\t${e.snapshot?.hash ?? "-"}\n`,
      );
    }
    return 0;
  } finally {
    closeDatabase(store);
  }
}

export async function runHealth(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  void env;
  const bad = rejectUnknownFlags(argv, "health", ["--db", "--json"]);
  if (bad !== null) {
    return bad;
  }
  const dbFlag = resolveDbFlag(argv, "health");
  if (dbFlag.code !== undefined) {
    return dbFlag.code;
  }
  loadEnv();
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    process.stderr.write(`health: ${(err as Error).message}\n`);
    return 1;
  }
  const store = openDatabase(dbFlag.path ?? resolveDbPath());
  try {
    process.stdout.write(`${canonicalize(getHealth(store, config))}\n`);
    return 0;
  } finally {
    closeDatabase(store);
  }
}

export async function runCli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const cmd = argv[0];
  if (cmd === "watch") {
    return runWatch(argv, env);
  }
  if (cmd === "entities") {
    return runEntities(argv.slice(1), env);
  }
  if (cmd === "verdict") {
    return runVerdict(argv.slice(1), env);
  }
  if (cmd === "replay") {
    return runReplay(argv.slice(1), env);
  }
  if (cmd === "report") {
    return runReport(argv.slice(1), env);
  }
  if (cmd === "health") {
    return runHealth(argv.slice(1), env);
  }
  if (cmd === undefined || cmd === "--help" || cmd === "-h") {
    process.stdout.write(USAGE);
    return cmd === undefined ? 2 : 0;
  }
  process.stderr.write(USAGE);
  process.stderr.write(`unknown command '${cmd}'.\n`);
  return 2;
}

const isMain =
  process.argv[1] !== undefined && /cli(\.js|\.ts)?$/.test(process.argv[1]);

if (isMain) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exit(code);
    },
    (err: unknown) => {
      process.stderr.write(`footing: ${(err as Error).message}\n`);
      process.exit(1);
    },
  );
}
