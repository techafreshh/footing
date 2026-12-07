import { loadConfig } from "../config.js";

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
  fetchImpl?: typeof fetch;
}

export async function fetchWithRetry(
  url: string,
  options: FetchWithRetryOptions = {},
): Promise<Response> {
  const timing = resolveTiming();
  const maxAttempts = options.maxAttempts ?? timing.maxAttempts;
  const minIntervalMs = options.minIntervalMs ?? timing.minIntervalMs;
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
      });
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await sleep(minIntervalMs);
        continue;
      }
      throw err;
    }
    if (response.status !== 429 || attempt >= maxAttempts) {
      return response;
    }
    await response.arrayBuffer().catch(() => undefined);
    await sleep(retryDelayMs(response, minIntervalMs));
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("fetchWithRetry: exhausted attempts");
}
