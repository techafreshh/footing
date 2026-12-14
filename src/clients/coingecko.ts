import { loadConfig } from "../config.js";
import type { Transport } from "./transport.js";

export const PRO_API_BASE = "https://pro-api.coingecko.com/api/v3";

export const API_KEY_HEADER = "x-cg-pro-api-key";

const FALLBACK_MIN_INTERVAL_MS = 250;
const FALLBACK_MAX_ATTEMPTS = 5;

export function getApiKey(env: NodeJS.ProcessEnv = process.env): string {
  const key = env.COINGECKO_API_KEY;
  if (key === undefined || key === "") {
    throw new Error("COINGECKO_API_KEY is not set");
  }
  return key;
}

export function resolveBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.COINGECKO_BASE_URL;
  if (base === undefined || base === "") {
    return PRO_API_BASE;
  }
  return base.replace(/\/+$/, "");
}

export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete("x_cg_pro_api_key");
    parsed.searchParams.delete("x-cg-pro-api-key");
    parsed.searchParams.delete("x_cg_demo_api_key");
    return parsed.toString();
  } catch {
    return url
      .replace(/[?&]x_cg_pro_api_key=[^&#]*/g, "")
      .replace(/[?&]x-cg-pro-api-key=[^&#]*/g, "")
      .replace(/[?&]x_cg_demo_api_key=[^&#]*/g, "");
  }
}

function resolveTiming(): { minIntervalMs: number; maxAttempts: number } {
  try {
    const config = loadConfig();
    return {
      minIntervalMs: config.coingecko.min_interval_ms,
      maxAttempts: config.coingecko.max_attempts,
    };
  } catch {
    return {
      minIntervalMs: FALLBACK_MIN_INTERVAL_MS,
      maxAttempts: FALLBACK_MAX_ATTEMPTS,
    };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function retryDelayMs(response: Response, minIntervalMs: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.max(seconds * 1000, minIntervalMs);
    }
    const dateMs = Date.parse(retryAfter);
    if (Number.isFinite(dateMs)) {
      return Math.max(dateMs - Date.now(), minIntervalMs);
    }
  }
  return minIntervalMs;
}

export interface FetchWithRetryOptions {
  apiKey?: string;
  maxAttempts?: number;
  minIntervalMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const FETCH_TIMEOUT_MS = 15000;

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

export async function fetchWithRetry(
  url: string,
  options: FetchWithRetryOptions = {},
): Promise<Response> {
  const timing = resolveTiming();
  const maxAttempts = options.maxAttempts ?? timing.maxAttempts;
  const minIntervalMs = options.minIntervalMs ?? timing.minIntervalMs;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        headers:
          options.apiKey === undefined || options.apiKey === ""
            ? {}
            : { [API_KEY_HEADER]: options.apiKey },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await sleep(minIntervalMs);
        continue;
      }
      throw err;
    }
    if (!isRetryableStatus(response.status) || attempt >= maxAttempts) {
      return response;
    }
    await response.arrayBuffer().catch(() => undefined);
    await sleep(retryDelayMs(response, minIntervalMs));
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("fetchWithRetry: exhausted attempts");
}

export interface LiveTransportOptions {
  baseUrl: string;
  apiKey: string;
}

// /entities/list is paginated: per_page defaults to 100 (max 250) and page
// defaults to 1. A single page ends at "Galaxy Digital Holdings Ltd", so
// name resolution must merge every page before matching. coin_ids is not a
// documented parameter on this endpoint; holder filtering stays
// client-side via the unique case-insensitive name match in enumerate.ts.
export const ENTITIES_PER_PAGE = 250;
export const ENTITIES_MAX_PAGES = 10;

function extractEntityRows(body: unknown): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  if (Array.isArray(body)) {
    for (const item of body) {
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        rows.push(item as Record<string, unknown>);
      }
    }
    return rows;
  }
  if (body !== null && typeof body === "object") {
    const found = Object.values(body as Record<string, unknown>).find((v) =>
      Array.isArray(v),
    );
    if (Array.isArray(found)) {
      for (const item of found) {
        if (item !== null && typeof item === "object" && !Array.isArray(item)) {
          rows.push(item as Record<string, unknown>);
        }
      }
    }
  }
  return rows;
}

async function getJson(url: string, options: LiveTransportOptions): Promise<unknown> {
  const response = await fetchWithRetry(url, { apiKey: options.apiKey });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `coingecko: GET ${redactUrl(url)} returned HTTP ${response.status}`,
    );
  }
  const text = await response.text();
  try {
    return text === "" ? null : (JSON.parse(text) as unknown);
  } catch {
    throw new Error(`coingecko: GET ${redactUrl(url)} returned non-JSON body`);
  }
}

async function listAllEntities(
  base: string,
  options: LiveTransportOptions,
): Promise<unknown> {
  // Mirror collectHistoryPages: stop at the first short (< per_page) page
  // so enumeration always resolves against the complete authority list.
  const merged: Record<string, unknown>[] = [];
  for (let page = 1; page <= ENTITIES_MAX_PAGES; page += 1) {
    const body = await getJson(
      `${base}/entities/list?per_page=${ENTITIES_PER_PAGE}&page=${page}`,
      options,
    );
    const rows = extractEntityRows(body);
    merged.push(...rows);
    if (rows.length < ENTITIES_PER_PAGE) {
      break;
    }
  }
  return merged;
}

export function createLiveTransport(options: LiveTransportOptions): Transport {
  const base = options.baseUrl.replace(/\/+$/, "");
  return {
    listCompanies(): Promise<unknown> {
      return getJson(`${base}/companies/public_treasury/solana`, options);
    },
    listGovernments(): Promise<unknown> {
      return getJson(`${base}/governments/public_treasury/solana`, options);
    },
    listEntities(): Promise<unknown> {
      return listAllEntities(base, options);
    },
    historyPage(entityId: string, page: number, perPage: number, coinId?: string): Promise<unknown> {
      const params = new URLSearchParams({
        coin_ids: coinId ?? "solana",
        per_page: String(perPage),
        page: String(page),
      });
      return getJson(
        `${base}/public_treasury/${encodeURIComponent(entityId)}/transaction_history?${params.toString()}`,
        options,
      );
    },
    coinHistory(coinId: string, ddMmYyyy: string): Promise<unknown> {
      const params = new URLSearchParams({
        date: ddMmYyyy,
        localization: "false",
      });
      return getJson(
        `${base}/coins/${encodeURIComponent(coinId)}/history?${params.toString()}`,
        options,
      );
    },
  };
}
