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
  --manifest <path>   Manifest path (default: fixtures/manifest.json).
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
    strategy: z.enum(["first", "all"]),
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
  entity_id?: string;
  page?: number;
  cap_limited?: boolean;
  unresolved?: boolean;
}

type EntityResolution =
  | { entityId: string }
  | { unresolved: true; name: string };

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

function extractRows(body: unknown): unknown[] {
  if (Array.isArray(body)) {
    return body;
  }
  if (body !== null && typeof body === "object") {
    const found = Object.values(body as Record<string, unknown>).find((v) =>
      Array.isArray(v),
    ) as unknown[] | undefined;
    return found ?? [];
  }
  return [];
}

function rowId(row: unknown): string | undefined {
  if (row === null || typeof row !== "object" || Array.isArray(row)) {
    return undefined;
  }
  const record = row as Record<string, unknown>;
  for (const key of ["id", "entity_id", "slug"] as const) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

function rowName(row: unknown): string | undefined {
  if (row === null || typeof row !== "object" || Array.isArray(row)) {
    return undefined;
  }
  const record = row as Record<string, unknown>;
  for (const key of [
    "name",
    "company_name",
    "entity_name",
    "government_name",
  ] as const) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return undefined;
}

function resolveEntityId(body: unknown, from: string): string {
  const candidates = extractRows(body);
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
    `record: response "${from}" has no id/entity_id/slug field to resolve {entity_id}`,
  );
}

function resolveAllEntities(
  listingBody: unknown,
  entitiesListBody?: unknown,
): EntityResolution[] {
  const rows = extractRows(listingBody);
  const authorityRows =
    entitiesListBody === undefined ? [] : extractRows(entitiesListBody);
  const out: EntityResolution[] = [];
  rows.forEach((row, index) => {
    const direct = rowId(row);
    if (direct !== undefined) {
      out.push({ entityId: direct });
      return;
    }
    const name = rowName(row);
    if (name !== undefined && authorityRows.length > 0) {
      const wanted = name.trim().toLowerCase();
      const matches = authorityRows.filter((candidate) => {
        const candidateName = rowName(candidate);
        if (candidateName === undefined) {
          return false;
        }
        return candidateName.trim().toLowerCase() === wanted;
      });
      if (matches.length === 1) {
        const matchedId = rowId(matches[0]);
        if (matchedId !== undefined) {
          out.push({ entityId: matchedId });
          return;
        }
      }
    }
    out.push({
      unresolved: true,
      name:
        name ??
        (row !== null && typeof row === "object" && !Array.isArray(row)
          ? `row ${index}`
          : `row ${index}`),
    });
  });
  return out;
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
  const baseUrl = base.endsWith("/") ? base : `${base}/`;
  const url = new URL(path.replace(/^\/+/, ""), baseUrl);
  const params = request.params ?? {};
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }
  if (request.paginate === true && !url.searchParams.has("per_page")) {
    url.searchParams.set("per_page", "250");
  }
  return url.toString();
}

function priceUrlForDate(base: string, date: string): string {
  const baseUrl = base.endsWith("/") ? base : `${base}/`;
  const url = new URL("coins/solana/history", baseUrl);
  url.searchParams.set("date", date);
  url.searchParams.set("localization", "false");
  return url.toString();
}

function isRequiredListing(request: PlanRequest): boolean {
  const path = request.path.split("?")[0] ?? request.path;
  return (
    path === "/entities/list" ||
    /^\/(?:companies|governments)\/public_treasury\/[^/]+$/.test(path)
  );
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

const TX_DATE_KEYS = [
  "transaction_date",
  "date",
  "timestamp",
  "date_unix",
] as const;

function normalizeTxDate(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  if (value >= 1e12 && value < 1e14) {
    return value;
  }
  if (value >= 1e8 && value < 1e11) {
    return value * 1000;
  }
  return undefined;
}

function extractTxDates(body: unknown): number[] {
  const found: number[] = [];
  let items: unknown[] = [];
  if (Array.isArray(body)) {
    items = body;
  } else if (body !== null && typeof body === "object") {
    for (const value of Object.values(body as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        items.push(...value);
      }
    }
  }
  for (const item of items) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    for (const key of TX_DATE_KEYS) {
      const ms = normalizeTxDate(record[key]);
      if (ms !== undefined) {
        found.push(ms);
        break;
      }
    }
  }
  return found;
}

function formatPriceDate(ms: number): string {
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = String(d.getUTCFullYear());
  return `${dd}-${mm}-${yyyy}`;
}

function distinctPriceDates(bodies: unknown[]): string[] {
  const seen = new Set<string>();
  for (const body of bodies) {
    for (const ms of extractTxDates(body)) {
      seen.add(formatPriceDate(ms));
    }
  }
  return [...seen].sort();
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
      const direct = manifest.get(request.id);
      if (direct !== undefined) {
        ordered[request.id] = direct;
      }
      const expanded = [...manifest.keys()]
        .filter(
          (key) =>
            key !== request.id &&
            (key.startsWith(`${request.id}-`) ||
              key.startsWith(`${request.id}--`)),
        )
        .sort();
      for (const key of expanded) {
        const entry = manifest.get(key);
        if (entry !== undefined && ordered[key] === undefined) {
          ordered[key] = entry;
        }
      }
    }
    const remaining = [...manifest.keys()]
      .filter((key) => ordered[key] === undefined)
      .sort();
    for (const key of remaining) {
      const entry = manifest.get(key);
      if (entry !== undefined) {
        ordered[key] = entry;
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

  function findEntitiesListBody(): unknown {
    // The entities-list request is paginated (per_page=250, page=N until a
    // short page): merge every recorded page so entity_ref: all expansion
    // resolves against the full authority list, not just page 1.
    const merged: unknown[] = [];
    let found = false;
    for (const candidate of plan.requests) {
      if (!candidate.path.includes("entities/list")) {
        continue;
      }
      const single = readKnownBody(candidate.id);
      if (single !== undefined) {
        merged.push(...extractRows(single));
        found = true;
      }
      for (let page = 1; page <= plan.max_pages; page += 1) {
        const body = readKnownBody(`${candidate.id}-p${page}`);
        if (body === undefined) {
          break;
        }
        merged.push(...extractRows(body));
        found = true;
        if (!pagedBody(body, plan.per_page)) {
          break;
        }
      }
    }
    return found ? merged : undefined;
  }

  const historyEntryIds: string[] = [];

  async function fetchSingle(
    entryId: string,
    url: string,
    extra?: Partial<ManifestEntry>,
  ): Promise<{ parsed: unknown; fresh: boolean } | null> {
    const filePath = join(outRoot, day, `${entryId}.json`);
    if (existsSync(filePath) && !force) {
      if (manifest.get(entryId) === undefined) {
        const text = readFileSync(filePath, "utf-8");
        manifest.set(entryId, {
          url: redactUrl(url),
          status: 200,
          content_type: "application/json",
          body_sha256: sha256Hex(text),
          recorded_at: new Date().toISOString(),
          tool_version: ENGINE_VERSION,
          file: filePath,
          ...extra,
        });
        persistManifest();
      }
      try {
        const parsed = JSON.parse(readFileSync(filePath, "utf-8")) as unknown;
        bodies.set(entryId, parsed);
        return { parsed, fresh: false };
      } catch {
        return { parsed: undefined, fresh: false };
      }
    }
    let response: Response;
    try {
      response = await fetchWithRetry(url, { apiKey });
    } catch (err) {
      process.stderr.write(
        `record: request "${entryId}" failed: ${(err as Error).message}\n`,
      );
      return null;
    }
    if (response.status === 401 || response.status === 403) {
      persistManifest();
      process.stderr.write(
        `record: request "${entryId}" refused with HTTP ${response.status}; fixtures must be authorized data — aborting.\n`,
      );
      return null;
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
      ...extra,
    });
    persistManifest();
    return { parsed, fresh: true };
  }

  for (const request of plan.requests) {
    if (request.entity_ref !== undefined && request.entity_ref.strategy === "all") {
      const source = readKnownBody(request.entity_ref.from);
      if (source === undefined) {
        process.stderr.write(
          `record: request "${request.id}" references unknown response "${request.entity_ref.from}"\n`,
        );
        return 1;
      }
      const entitiesListBody = findEntitiesListBody();
      const resolutions = resolveAllEntities(source, entitiesListBody);
      const listingEntry = manifest.get(request.entity_ref.from);
      for (let index = 0; index < resolutions.length; index += 1) {
        const resolution = resolutions[index] as EntityResolution;
        if ("unresolved" in resolution) {
          const markerId = `${request.id}--unresolved--${index}`;
          if (manifest.get(markerId) !== undefined && !force) {
            continue;
          }
          if (listingEntry === undefined) {
            process.stderr.write(
              `record: request "${request.id}" has no manifest entry for "${request.entity_ref.from}" to mark unresolved\n`,
            );
            return 1;
          }
          manifest.set(markerId, {
            url: listingEntry.url,
            status: listingEntry.status,
            content_type: listingEntry.content_type,
            body_sha256: listingEntry.body_sha256,
            recorded_at: new Date().toISOString(),
            tool_version: ENGINE_VERSION,
            file: listingEntry.file,
            unresolved: true,
          });
          persistManifest();
          continue;
        }
        const entityId = resolution.entityId;
        if (request.paginate === true) {
          for (let page = 1; page <= plan.max_pages; page += 1) {
            const params = {
              per_page: plan.per_page,
              ...(request.params ?? {}),
              page,
            };
            const entryId = `${request.id}-${entityId}-p${page}`;
            if (!historyEntryIds.includes(entryId)) {
              historyEntryIds.push(entryId);
            }
            const url = buildUrl(base, { ...request, params }, entityId);
            const result = await fetchSingle(entryId, url, {
              entity_id: entityId,
              page,
            });
            if (result === null) {
              return 1;
            }
            const perPage = Number(
              new URL(url).searchParams.get("per_page") ?? plan.per_page,
            );
            const isFull = pagedBody(result.parsed, perPage);
            if (page >= plan.max_pages) {
              if (isFull) {
                const current = manifest.get(entryId);
                if (current !== undefined && current.cap_limited !== true) {
                  manifest.set(entryId, { ...current, cap_limited: true });
                  persistManifest();
                }
              }
              break;
            }
            if (!isFull) {
              break;
            }
          }
        } else {
          const entryId = `${request.id}-${entityId}-p1`;
          if (!historyEntryIds.includes(entryId)) {
            historyEntryIds.push(entryId);
          }
          const url = buildUrl(base, request, entityId);
          const result = await fetchSingle(entryId, url, {
            entity_id: entityId,
            page: 1,
          });
          if (result === null) {
            return 1;
          }
        }
      }
      continue;
    }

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

    const isHistory = request.path.includes("transaction_history");
    const pages = request.paginate === true ? plan.max_pages : 1;
    for (let page = 1; page <= pages; page += 1) {
      const params =
        request.paginate === true
          ? { per_page: plan.per_page, ...(request.params ?? {}), page }
          : (request.params ?? {});
      const entryId =
        request.paginate === true && pages > 1
          ? `${request.id}-p${page}`
          : request.id;
      if (isHistory && !historyEntryIds.includes(entryId)) {
        historyEntryIds.push(entryId);
      }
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
        if (isRequiredListing(request)) {
          const status = manifest.get(entryId)?.status;
          if (status !== undefined && (status < 200 || status >= 300)) {
            process.stderr.write(
              `record: required listing "${entryId}" has HTTP ${status} in the existing manifest; rerun with --force or remove the stale output.\n`,
            );
            return 1;
          }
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

      if (
        isRequiredListing(request) &&
        (response.status < 200 || response.status >= 300)
      ) {
        process.stderr.write(
          `record: required listing "${entryId}" returned HTTP ${response.status}; aborting before derived history/price requests.\n`,
        );
        return 1;
      }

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

  const historyBodies: unknown[] = [];
  for (const entryId of historyEntryIds) {
    const body = bodies.has(entryId)
      ? bodies.get(entryId)
      : readKnownBody(entryId);
    if (body !== undefined) {
      historyBodies.push(body);
    }
  }
  const derived = distinctPriceDates(historyBodies);
  const explicit = plan.price_dates ?? [];
  const wanted = [...new Set([...derived, ...explicit])].sort();
  for (const date of wanted) {
    const entryId = `price-${date}`;
    const url = priceUrlForDate(base, date);
    const result = await fetchSingle(entryId, url);
    if (result === null) {
      return 1;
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
