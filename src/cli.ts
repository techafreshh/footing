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
import { loadEnv } from "./env.js";
import { watchOnce } from "./watcher.js";

const USAGE = `footing watch --once — run one enumeration pass and store verdicts.

Usage: footing watch --once [--db <path>] [--fixture-dir <dir>] [--clock <iso>]

Options:
  --once             Required: run a single pass and exit.
  --db <path>        SQLite path (default: FOOTING_DB_PATH or ./data/footing.sqlite).
  --fixture-dir <dir>  Recordings root. When set, the pass reads the committed
                       recordings offline; without it the pass uses the live
                       API and requires COINGECKO_API_KEY.
  --clock <iso>      Freeze time at the given ISO timestamp (tests only).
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

const isMain =
  process.argv[1] !== undefined && /cli(\.js|\.ts)?$/.test(process.argv[1]);

if (isMain) {
  runWatch(process.argv.slice(2)).then(
    (code) => {
      process.exit(code);
    },
    (err: unknown) => {
      process.stderr.write(`watch: ${(err as Error).message}\n`);
      process.exit(1);
    },
  );
}
