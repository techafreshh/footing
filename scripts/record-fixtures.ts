import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  fetchWithRetry,
  getApiKey,
  redactUrl,
  resolveBaseUrl,
} from "../src/clients/coingecko.js";
import { sha256Hex } from "../src/domain/canonical.js";
import { ENGINE_VERSION } from "../src/version.js";

const GATE_MARKER = "probe_gate: passed";

const USAGE = `footing fixtures:record — record raw CoinGecko response bodies driven by a plan.

Usage: npm run fixtures:record -- --plan <path> [--out <dir>] [--manifest <path>] [--probe-file <path>] [--base-url <url>] [--force]

Options:
  --help               Print this usage and exit 0.
  --plan <path>        Record plan JSON (required). See fixtures/record-plan.json.
  --out <dir>          Body output root (default: fixtures/recorded).
  --manifest <path>    Manifest path (default: fixtures/manifest.json).
  --probe-file <path>  Probe gate file (default: docs/api-probe.md).
  --base-url <url>     API base URL override (default: COINGECKO_BASE_URL or Pro base).
  --force              Refetch even when the body file already exists.

Requires COINGECKO_API_KEY and a probe gate file containing the exact line
"probe_gate: passed". Resumable: existing bodies are skipped unless --force.
The key value is never written to any output file.
`;

const entityRefSchema = z
  .object({
    from: z.string().min(1),
    strategy: z.literal("first"),
  })
  .strict();

const planRequestSchema = z
  .object({
    id: z.string().min(1),
    method: z.literal("GET"),
    path: z.string().min(1),
    entity_ref: entityRefSchema.optional(),
    params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    paginate: z.boolean().optional(),
  })
  .strict();

const planSchema = z
  .object({
    coin: z.literal("solana"),
    per_page: z.number().int().positive(),
    max_pages: z.number().int().positive(),
    price_dates: z.array(z.string().min(1)).optional(),
    requests: z.array(planRequestSchema).min(1),
  })
  .strict();

type Plan = z.infer<typeof planSchema>;
type PlanRequest = Plan["requests"][number];

export interface ManifestEntry {
  url: string;
  status: number;
  content_type: string;
  body_sha256: string;
  recorded_at: string;
  tool_version: string;
  file: string;
}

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
    throw new Error(`record: ${name} requires a value`);
  }
  return value;
}

function hasFlag(argv: string[], name: string): boolean {
  return argv.includes(name);
}

function utcDay(): string {
  return new Date().toISOString().slice(0, 10);
}

function resolveEntityId(body: unknown, from: string): string {
  const candidates: unknown[] = Array.isArray(body)
    ? body
    : body !== null && typeof body === "object"
      ? ((Object.values(body as Record<string, unknown>).find((v) =>
        Array.isArray(v),
      ) as unknown[]) ?? [])
      : [];
  for (const key of ["id", "entity_id", "slug"] as const) {
    for (const item of candidates) {
      if (
        item !== null &&
        typeof item === "object" &&
        typeof (item as Record<string, unknown>)[key] === "string" &&
        ((item as Record<string, unknown>)[key] as string).length > 0
      ) {
        return (item as Record<string, unknown>)[key] as string;
      }
    }
  }
  throw new Error(
    `record: response for "${from}" has no id/entity_id/slug field to resolve {entity_id}`,
  );
}

function buildUrl(base: string, request: PlanRequest, entityId?: string): string {
  let path = request.path;
  if (path.includes("{entity_id}")) {
    if (entityId === undefined) {
      throw new Error(
        `record: request "${request.id}" needs {entity_id} but no entity id is available`,
      );
    }
    path = path.split("{entity_id}").join(entityId);
  }
  const url = new URL(path, base.endsWith("/") ? base : `${base}/`);
  const params = request.params ?? {};
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }
  if (request.paginate === true && !url.searchParams.has("per_page")) {
    url.searchParams.set("per_page", "250");
  }
  return url.toString();
}

function pagedBody(body: unknown, perPage: number): boolean {
  if (Array.isArray(body)) {
    return body.length >= perPage;
  }
  if (body !== null && typeof body === "object") {
    for (const value of Object.values(body as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        return value.length >= perPage;
      }
    }
  }
  return true;
}

export async function runRecord(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (isHelp(argv)) {
    process.stdout.write(USAGE);
    return 0;
  }
  let planPath: string | undefined;
  let outRoot = "fixtures/recorded";
  let manifestPath = "fixtures/manifest.json";
  let probeFile = "docs/api-probe.md";
  let baseOverride: string | undefined;
  const force = hasFlag(argv, "--force");
  try {
    planPath = flagValue(argv, "--plan");
    const out = flagValue(argv, "--out");
    if (out !== undefined) {
      outRoot = out;
    }
    const manifest = flagValue(argv, "--manifest");
    if (manifest !== undefined) {
      manifestPath = manifest;
    }
    const probe = flagValue(argv, "--probe-file");
    if (probe !== undefined) {
      probeFile = probe;
    }
    baseOverride = flagValue(argv, "--base-url");
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 1;
  }
  if (planPath === undefined) {
    process.stderr.write("record: --plan <path> is required\n");
    return 1;
  }

  let apiKey: string;
  try {
    apiKey = getApiKey(env);
  } catch {
    process.stderr.write(
      "record: COINGECKO_API_KEY is not set; refusing to record.\n",
    );
    return 1;
  }

  let gateText: string;
  try {
    gateText = readFileSync(probeFile, "utf-8");
  } catch {
    process.stderr.write(
      `record: probe gate file "${probeFile}" is missing; run fixtures:probe until it contains "${GATE_MARKER}".\n`,
    );
    return 1;
  }
  if (!gateText.split("\n").some((line) => line.trim() === GATE_MARKER)) {
    process.stderr.write(
      `record: probe gate file "${probeFile}" does not contain "${GATE_MARKER}"; run fixtures:probe first.\n`,
    );
    return 1;
  }

  let plan: Plan;
  try {
    const raw: unknown = JSON.parse(readFileSync(planPath, "utf-8"));
    plan = planSchema.parse(raw);
  } catch (err) {
    process.stderr.write(
      `record: invalid plan "${planPath}": ${(err as Error).message}\n`,
    );
    return 1;
  }
  const seen = new Set<string>();
  for (const request of plan.requests) {
    if (seen.has(request.id)) {
      process.stderr.write(`record: duplicate request id "${request.id}"\n`);
      return 1;
    }
    seen.add(request.id);
  }

  const base = baseOverride ?? resolveBaseUrl(env);
  const day = utcDay();
  const bodies = new Map<string, unknown>();
  const manifest = new Map<string, ManifestEntry>();
  if (existsSync(manifestPath)) {
    try {
      const existing = JSON.parse(
        readFileSync(manifestPath, "utf-8"),
      ) as Record<string, ManifestEntry>;
      for (const [id, entry] of Object.entries(existing)) {
        manifest.set(id, entry);
      }
    } catch {
      // A corrupt manifest is replaced below; bodies on disk still gate refetch.
    }
  }

  function persistManifest(): void {
    mkdirSync(dirname(manifestPath), { recursive: true });
    const ordered: Record<string, ManifestEntry> = {};
    for (const request of plan.requests) {
      const entry = manifest.get(request.id);
      if (entry !== undefined) {
        ordered[request.id] = entry;
      }
    }
    for (const [id, entry] of manifest) {
      if (ordered[id] === undefined) {
        ordered[id] = entry;
      }
    }
    writeFileSync(manifestPath, `${JSON.stringify(ordered, null, 2)}\n`, "utf-8");
  }

  function readKnownBody(id: string): unknown {
    if (bodies.has(id)) {
      return bodies.get(id);
    }
    const entry = manifest.get(id);
    if (entry !== undefined && existsSync(entry.file)) {
      try {
        const text = readFileSync(entry.file, "utf-8");
        const parsed: unknown = JSON.parse(text);
        bodies.set(id, parsed);
        return parsed;
      } catch {
        return undefined;
      }
    }
    const fallback = join(outRoot, day, `${id}.json`);
    if (existsSync(fallback)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(fallback, "utf-8"));
        bodies.set(id, parsed);
        return parsed;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  for (const request of plan.requests) {
    let entityId: string | undefined;
    if (request.entity_ref !== undefined) {
      const source = readKnownBody(request.entity_ref.from);
      if (source === undefined) {
        process.stderr.write(
          `record: request "${request.id}" references unknown response "${request.entity_ref.from}"\n`,
        );
        return 1;
      }
      try {
        entityId = resolveEntityId(source, request.entity_ref.from);
      } catch (err) {
        process.stderr.write(`${(err as Error).message}\n`);
        return 1;
      }
    }

    const pages = request.paginate === true ? plan.max_pages : 1;
    for (let page = 1; page <= pages; page += 1) {
      const params =
        request.paginate === true
          ? { ...(request.params ?? {}), page }
          : (request.params ?? {});
      const entryId =
        request.paginate === true && pages > 1
          ? `${request.id}-p${page}`
          : request.id;
      const filePath = join(outRoot, day, `${entryId}.json`);

      if (existsSync(filePath) && !force) {
        if (manifest.get(entryId) === undefined) {
          const text = readFileSync(filePath, "utf-8");
          manifest.set(entryId, {
            url: redactUrl(
              buildUrl(base, { ...request, params }, entityId),
            ),
            status: 200,
            content_type: "application/json",
            body_sha256: sha256Hex(text),
            recorded_at: new Date().toISOString(),
            tool_version: ENGINE_VERSION,
            file: filePath,
          });
          persistManifest();
        }
        try {
          bodies.set(entryId, JSON.parse(readFileSync(filePath, "utf-8")) as unknown);
        } catch {
          // Leave unparsed; downstream entity resolution will fail loudly.
        }
        continue;
      }

      const url = buildUrl(base, { ...request, params }, entityId);
      let response: Response;
      try {
        response = await fetchWithRetry(url, { apiKey });
      } catch (err) {
        process.stderr.write(
          `record: request "${entryId}" failed: ${(err as Error).message}\n`,
        );
        return 1;
      }
      if (response.status === 401 || response.status === 403) {
        persistManifest();
        process.stderr.write(
          `record: request "${entryId}" refused with HTTP ${response.status}; fixtures must be authorized data — aborting.\n`,
        );
        return 1;
      }
      const contentType = response.headers.get("content-type") ?? "";
      const bodyText = await response.text();
      let parsed: unknown = null;
      try {
        parsed = bodyText === "" ? null : (JSON.parse(bodyText) as unknown);
      } catch {
        parsed = null;
      }
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, bodyText, "utf-8");
      bodies.set(entryId, parsed);
      manifest.set(entryId, {
        url: redactUrl(url),
        status: response.status,
        content_type: contentType,
        body_sha256: sha256Hex(bodyText),
        recorded_at: new Date().toISOString(),
        tool_version: ENGINE_VERSION,
        file: filePath,
      });
      persistManifest();

      if (request.paginate === true) {
        const perPage = Number(
          new URL(url).searchParams.get("per_page") ?? plan.per_page,
        );
        if (!pagedBody(parsed, perPage) || page >= plan.max_pages) {
          break;
        }
      } else {
        break;
      }
    }
  }
  return 0;
}

const isMain =
  process.argv[1] !== undefined &&
  /scripts\/record-fixtures(\.ts)?$/.test(process.argv[1]);

if (isMain) {
  runRecord(process.argv.slice(2)).then(
    (code) => {
      process.exit(code);
    },
    (err: unknown) => {
      process.stderr.write(`record: ${(err as Error).message}\n`);
      process.exit(1);
    },
  );
}
