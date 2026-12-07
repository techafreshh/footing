import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  API_KEY_HEADER,
  fetchWithRetry,
  getApiKey,
  redactUrl,
  resolveBaseUrl,
} from "../src/clients/coingecko.js";

const PRICE_PROBE_DATE = "01-01-2025";
const MISSING_ENTITY = "__footing_probe_missing__";

const REQUIRED_ENDPOINTS = [
  "GET /entities/list?coin_ids=solana",
  "GET /companies/public_treasury/solana",
  "GET /governments/public_treasury/solana",
  "GET /public_treasury/{entity_id}/transaction_history (page 1)",
  "GET /public_treasury/{entity_id}/transaction_history (page 2)",
  "GET /coins/solana/history?date=dd-mm-yyyy&localization=false",
] as const;

const USAGE = `footing fixtures:probe — document the CoinGecko API surface once with the Analyst key.

Usage: npm run fixtures:probe [-- --out <path>] [--base-url <url>]

Required endpoints probed:
${REQUIRED_ENDPOINTS.map((e) => `  - ${e}`).join("\n")}

Options:
  --help            Print this usage and exit 0.
  --out <path>      Probe document path (default: docs/api-probe.md).
  --base-url <url>  API base URL (default: COINGECKO_BASE_URL or the Pro base URL).

Requires COINGECKO_API_KEY in the environment. The key value and all request
headers are never written to the probe document.
`;

interface ProbedCall {
  label: string;
  method: string;
  url: string;
  status: number;
  contentType: string;
  bodyText: string;
  bodyJson: unknown;
  rateLimitHeaders: Record<string, string>;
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
    throw new Error(`probe: ${name} requires a value`);
  }
  return value;
}

function summarizeShape(value: unknown, depth: number): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    if (depth <= 0) {
      return `array[${value.length}]`;
    }
    if (value.length === 0) {
      return "array[0]";
    }
    return `array[${value.length}] of ${summarizeShape(value[0], depth - 1)}`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    if (depth <= 0) {
      return `object{${keys.join(", ")}}`;
    }
    const parts = keys.slice(0, 12).map((key) => {
      const child = (value as Record<string, unknown>)[key];
      const childSummary =
        child !== null && typeof child === "object"
          ? summarizeShape(child, depth - 1)
          : typeof child;
      return `${key}: ${childSummary}`;
    });
    const suffix = keys.length > 12 ? `, …(+${keys.length - 12} more)` : "";
    return `object{${parts.join(", ")}${suffix}}`;
  }
  return typeof value;
}

function firstItemSample(value: unknown): string {
  const item = Array.isArray(value) ? value[0] : value;
  if (item === undefined || item === null) {
    return "(empty)";
  }
  const text = JSON.stringify(item);
  return text.length > 500 ? `${text.slice(0, 500)}…(truncated)` : text;
}

function collectRateLimitHeaders(response: Response): Record<string, string> {
  const collected: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower.includes("ratelimit") || lower === "retry-after") {
      collected[lower] = value;
    }
  });
  return collected;
}

function sniffDateFields(value: unknown, found: string[]): void {
  if (value === null || typeof value !== "object" || found.length >= 10) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 3)) {
      sniffDateFields(item, found);
    }
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (found.length >= 10) {
      return;
    }
    if (
      typeof child === "number" &&
      Number.isFinite(child) &&
      /date|time|timestamp|unix/i.test(key)
    ) {
      const unit =
        child >= 1e12 && child < 1e14
          ? "milliseconds (heuristic)"
          : child >= 1e8 && child < 1e11
            ? "seconds (heuristic)"
            : "unknown unit";
      found.push(`${key}=${child} → ${unit}`);
    } else if (child !== null && typeof child === "object") {
      sniffDateFields(child, found);
    }
  }
}

function sniffSignedness(value: unknown): string {
  const deltas: number[] = [];
  function walk(node: unknown): void {
    if (node === null || typeof node !== "object" || deltas.length >= 200) {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item);
      }
      return;
    }
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      if (
        typeof child === "number" &&
        Number.isFinite(child) &&
        /net_change|holding_net_change|delta/i.test(key)
      ) {
        deltas.push(child);
      } else if (child !== null && typeof child === "object") {
        walk(child);
      }
    }
  }
  walk(value);
  if (deltas.length === 0) {
    return "no holding_net_change / delta field observed in sampled bodies";
  }
  const negatives = deltas.filter((n) => n < 0).length;
  const positives = deltas.filter((n) => n > 0).length;
  const zeros = deltas.length - negatives - positives;
  return (
    `sampled ${deltas.length} signed value(s): ` +
    `${negatives} negative, ${positives} positive, ${zeros} zero — ` +
    "field is signed (negative = outflow, positive = inflow)"
  );
}

function sniffPagination(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return "body is not a JSON object/array; no pagination envelope observed";
  }
  if (Array.isArray(value)) {
    return (
      `top level is a bare array[${value.length}] with no pagination envelope; ` +
      "paging is driven by request page/per_page params"
    );
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const pageKeys = keys.filter((k) =>
    /^(page|current_page|total|total_pages|total_count|per_page|count|limit|offset|has_?more|next_?page)$/i.test(
      k,
    ),
  );
  if (pageKeys.length === 0) {
    return `object keys [${keys.slice(0, 12).join(", ")}]; no pagination metadata fields observed`;
  }
  const detail = pageKeys
    .map((k) => `${k}=${JSON.stringify(record[k])}`)
    .join(", ");
  return `pagination metadata observed: ${detail}`;
}

function entitlementNote(calls: ProbedCall[]): string {
  const blocked = calls.filter(
    (c) => c.status === 401 || c.status === 403,
  );
  if (blocked.length === 0) {
    return (
      "No 401/403 entitlement errors were observed; all required calls " +
      "returned 2xx with the provided key."
    );
  }
  return blocked
    .map((c) => {
      const sample =
        c.bodyText.length > 300 ? `${c.bodyText.slice(0, 300)}…` : c.bodyText;
      return `- ${c.label}: HTTP ${c.status} — body sample: ${sample}`;
    })
    .join("\n");
}

function resolveEntityId(listing: unknown): string {
  const candidates: unknown[] = Array.isArray(listing)
    ? listing
    : listing !== null && typeof listing === "object"
      ? (
        (Object.values(listing as Record<string, unknown>).find((v) =>
          Array.isArray(v),
        ) as unknown[]) ?? []
      )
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
    "probe: companies listing has no id/entity_id/slug field to resolve the history entity id",
  );
}

function renderDocument(calls: ProbedCall[], gate: string): string {
  const lines: string[] = [];
  lines.push("# CoinGecko API probe");
  lines.push("");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push("");
  lines.push(
    "Key handling: the request key was sent only as the " +
      `${API_KEY_HEADER} header. The key value and all request headers are ` +
      "never written to this document; URLs below are redacted.",
  );
  lines.push("");
  for (const call of calls) {
    lines.push(`## ${call.label}`);
    lines.push("");
    lines.push(`- Method/URL: \`${call.method} ${redactUrl(call.url)}\``);
    lines.push(`- Status: ${call.status}`);
    lines.push(`- Content-Type: ${call.contentType || "(missing)"}`);
    lines.push(`- Top-level shape: ${summarizeShape(call.bodyJson, 2)}`);
    lines.push(`- First-item sample: \`${firstItemSample(call.bodyJson)}\``);
    const dates: string[] = [];
    sniffDateFields(call.bodyJson, dates);
    lines.push(
      `- Date fields: ${dates.length > 0 ? dates.join("; ") : "(none observed)"}`,
    );
    if (/transaction_history/.test(call.url)) {
      lines.push(`- holding_net_change signedness: ${sniffSignedness(call.bodyJson)}`);
    }
    lines.push(`- Pagination: ${sniffPagination(call.bodyJson)}`);
    const rateEntries = Object.entries(call.rateLimitHeaders);
    lines.push(
      `- Rate-limit headers: ${rateEntries.length > 0 ? rateEntries.map(([k, v]) => `${k}=${v}`).join(", ") : "(none observed)"}`,
    );
    lines.push("");
  }
  lines.push("## Entitlement errors");
  lines.push("");
  lines.push(entitlementNote(calls.filter((c) => !c.label.startsWith("NEGATIVE"))));
  lines.push("");
  lines.push(gate);
  lines.push("");
  return lines.join("\n");
}

export async function runProbe(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (isHelp(argv)) {
    process.stdout.write(USAGE);
    return 0;
  }
  let outPath = "docs/api-probe.md";
  let baseOverride: string | undefined;
  try {
    const out = flagValue(argv, "--out");
    if (out !== undefined) {
      outPath = out;
    }
    baseOverride = flagValue(argv, "--base-url");
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 1;
  }

  let apiKey: string;
  try {
    apiKey = getApiKey(env);
  } catch {
    process.stderr.write(
      "probe: COINGECKO_API_KEY is not set; refusing to call the API.\n",
    );
    return 1;
  }
  const base =
    baseOverride ?? resolveBaseUrl(env);

  async function get(label: string, path: string): Promise<ProbedCall> {
    const url = `${base}${path}`;
    const response = await fetchWithRetry(url, { apiKey });
    const contentType = response.headers.get("content-type") ?? "";
    const bodyText = await response.text();
    let bodyJson: unknown = null;
    try {
      bodyJson = bodyText === "" ? null : (JSON.parse(bodyText) as unknown);
    } catch {
      bodyJson = null;
    }
    return {
      label,
      method: "GET",
      url,
      status: response.status,
      contentType,
      bodyText,
      bodyJson,
      rateLimitHeaders: collectRateLimitHeaders(response),
    };
  }

  try {
    const companies = await get(
      "Treasury listing (companies)",
      "/companies/public_treasury/solana",
    );
    let entityId: string;
    try {
      entityId = resolveEntityId(companies.bodyJson);
    } catch (err) {
      process.stderr.write(`${(err as Error).message}\n`);
      return 1;
    }
    const calls: ProbedCall[] = [
      companies,
      await get("Entities list", "/entities/list?coin_ids=solana"),
      await get(
        "Treasury listing (governments)",
        "/governments/public_treasury/solana",
      ),
      await get(
        "Transaction history page 1",
        `/public_treasury/${entityId}/transaction_history?page=1&per_page=250`,
      ),
      await get(
        "Transaction history page 2",
        `/public_treasury/${entityId}/transaction_history?page=2&per_page=250`,
      ),
      await get(
        "Coin history price",
        `/coins/solana/history?date=${PRICE_PROBE_DATE}&localization=false`,
      ),
      await get(
        "NEGATIVE unknown entity (404 behavior)",
        `/public_treasury/${MISSING_ENTITY}/transaction_history?page=1&per_page=250`,
      ),
    ];
    const required = calls.filter((c) => !c.label.startsWith("NEGATIVE"));
    const failed = required.filter((c) => c.status < 200 || c.status >= 300);
    const gate =
      failed.length === 0
        ? "probe_gate: passed"
        : `probe_gate: FAILED: ${failed.map((c) => `${c.label} → HTTP ${c.status}`).join("; ")}`;
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, renderDocument(calls, gate), "utf-8");
    if (failed.length > 0) {
      process.stderr.write(
        `probe: required call(s) failed: ${failed.map((c) => `${c.label} → HTTP ${c.status}`).join("; ")}\n`,
      );
      return 1;
    }
    return 0;
  } catch (err) {
    process.stderr.write(`probe: ${(err as Error).message}\n`);
    return 1;
  }
}

const isMain =
  process.argv[1] !== undefined &&
  /scripts\/probe-api(\.ts)?$/.test(process.argv[1]);

if (isMain) {
  runProbe(process.argv.slice(2)).then(
    (code) => {
      process.exit(code);
    },
    (err: unknown) => {
      process.stderr.write(`probe: ${(err as Error).message}\n`);
      process.exit(1);
    },
  );
}
