import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Transport } from "./transport.js";

// Offline transport over the committed Phase 0 recordings. It reads the
// manifest plus the recorded response bodies and serves them for the exact
// URLs the live client would call. No network access: this module performs
// only filesystem reads.
export interface FixtureTransportOptions {
  recordedDir: string;
  manifestPath: string;
}

interface ManifestEntry {
  url: string;
  status: number;
  file: string;
  entity_id?: string;
  page?: number;
  cap_limited?: boolean;
  unresolved?: boolean;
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

function loadManifest(manifestPath: string): Record<string, ManifestEntry> {
  let raw: string;
  try {
    raw = readFileSync(manifestPath, "utf-8");
  } catch {
    throw new Error(
      `fixture-transport: manifest not found at "${manifestPath}"`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error(
      `fixture-transport: manifest at "${manifestPath}" is not valid JSON`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      `fixture-transport: manifest at "${manifestPath}" must be an object`,
    );
  }
  const entries = parsed as Record<string, ManifestEntry>;
  for (const [id, entry] of Object.entries(entries)) {
    if (typeof entry.url === "string" && /x_?cg_?pro_?api_?key/i.test(entry.url)) {
      throw new Error(
        `fixture-transport: manifest entry "${id}" leaks key material in its URL`,
      );
    }
  }
  return entries;
}

function extractFixtureRows(body: unknown): Record<string, unknown>[] {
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

export function createFixtureTransport(
  options: FixtureTransportOptions,
): Transport {
  const recordedDir = resolve(options.recordedDir);
  const manifest = loadManifest(options.manifestPath);
  const byBasename = new Map<string, string>();
  const files: string[] = [];
  collectJsonFiles(recordedDir, files);
  for (const file of files) {
    const name = basename(file);
    if (!byBasename.has(name)) {
      byBasename.set(name, file);
    }
  }
  const bodyCache = new Map<string, unknown>();

  function readBody(fileName: string): unknown {
    const cached = bodyCache.get(fileName);
    if (cached !== undefined) {
      return cached;
    }
    const path = byBasename.get(fileName);
    if (path === undefined) {
      return undefined;
    }
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as unknown;
    bodyCache.set(fileName, parsed);
    return parsed;
  }

  function requireBody(fileName: string, what: string): unknown {
    const body = readBody(fileName);
    if (body === undefined) {
      throw new Error(
        `fixture-transport: no recorded body "${fileName}" for ${what} ` +
          `under "${options.recordedDir}" (manifest lists ${Object.keys(manifest).length} entries)`,
      );
    }
    return body;
  }

  return {
    listCompanies(): Promise<unknown> {
      return Promise.resolve(requireBody("companies-solana.json", "companies listing"));
    },
    listGovernments(): Promise<unknown> {
      return Promise.resolve(
        requireBody("governments-solana.json", "governments listing"),
      );
    },
    listEntities(): Promise<unknown> {
      // Offline parity with the paged live client: merge the page-1 body
      // plus any recorded entities-list-p<N>.json pages, sorted by page.
      const merged: Record<string, unknown>[] = [];
      const base = readBody("entities-list.json");
      merged.push(...extractFixtureRows(base));
      const pages: Array<{ page: number; file: string }> = [];
      for (const name of byBasename.keys()) {
        const match = /^entities-list-p(\d+)\.json$/.exec(name);
        if (match !== null) {
          pages.push({ page: Number(match[1]), file: name });
        }
      }
      pages.sort((a, b) => a.page - b.page);
      for (const { file } of pages) {
        merged.push(...extractFixtureRows(readBody(file)));
      }
      if (merged.length > 0) {
        return Promise.resolve(merged);
      }
      return Promise.resolve(requireBody("entities-list.json", "entities list"));
    },
    historyPage(entityId: string, page: number, _perPage: number, _coinId?: string): Promise<unknown> {
      const company = readBody(`history-companies-${entityId}-p${page}.json`);
      if (company !== undefined) {
        return Promise.resolve(company);
      }
      const government = readBody(
        `history-governments-${entityId}-p${page}.json`,
      );
      if (government !== undefined) {
        return Promise.resolve(government);
      }
      // No recorded page: the trail ends here. The snapshot builder treats
      // a short/empty page as the pagination terminator.
      return Promise.resolve({ transactions: [] });
    },
    coinHistory(_coinId: string, ddMmYyyy: string): Promise<unknown> {
      const body = readBody(`price-${ddMmYyyy}.json`);
      // No recorded price for this day: the caller records a miss (null)
      // instead of inventing a price.
      return Promise.resolve(body ?? {});
    },
  };
}

export function manifestEntryCount(options: FixtureTransportOptions): number {
  return Object.keys(loadManifest(options.manifestPath)).length;
}

// The recordings root holds dated subdirectories and the manifest lives
// next to it (fixtures/recorded -> fixtures/manifest.json). Accept a
// manifest placed inside the root as well so flat layouts work too.
export function resolveManifestPath(recordedDir: string): string {
  const sibling = join(dirname(resolve(recordedDir)), "manifest.json");
  if (existsSync(sibling)) {
    return sibling;
  }
  const inside = join(resolve(recordedDir), "manifest.json");
  if (existsSync(inside)) {
    return inside;
  }
  throw new Error(
    `fixture-transport: no manifest.json next to or inside "${recordedDir}"`,
  );
}
