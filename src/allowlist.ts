// Treasury address allowlist: the only onchain identities the watcher may
// attribute to an entity. Validation is startup-fatal and purely offline:
// every failure mentions allowlist so the operator can find the cause.

import { readFileSync } from "node:fs";
import { decodeBase58 } from "./clients/solana.js";

export interface AllowlistEntry {
  entity: string;
  address: string;
  source_url: string;
  stake_accounts: string[];
}

export type Allowlist = AllowlistEntry[];

function isBase5832(value: unknown): boolean {
  if (typeof value !== "string" || value.length === 0) {
    return false;
  }
  try {
    return decodeBase58(value).length === 32;
  } catch {
    return false;
  }
}

export function loadAllowlist(path: string): Allowlist {
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    throw new Error(
      `allowlist: cannot read "${path}": ${(err as Error).message}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (err) {
    throw new Error(
      `allowlist: "${path}" is not valid JSON: ${(err as Error).message}`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`allowlist: "${path}" must be a JSON array`);
  }
  const entries: AllowlistEntry[] = [];
  const entities = new Set<string>();
  const treasury = new Set<string>();
  const stakes = new Set<string>();
  parsed.forEach((item, index) => {
    const where = `allowlist: entry ${index}`;
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`${where} must be an object`);
    }
    const record = item as Record<string, unknown>;
    const entity = record["entity"];
    if (typeof entity !== "string" || entity.trim() === "") {
      throw new Error(`${where} has empty entity`);
    }
    const address = record["address"];
    if (!isBase5832(address)) {
      throw new Error(
        `${where} has invalid allowlist address (must be 32-byte base58)`,
      );
    }
    const sourceUrl = record["source_url"];
    if (typeof sourceUrl !== "string" || sourceUrl.trim() === "") {
      throw new Error(`${where} has empty allowlist source_url`);
    }
    const rawStakes = record["stake_accounts"];
    let stakeAccounts: string[] = [];
    if (rawStakes !== undefined) {
      if (!Array.isArray(rawStakes)) {
        throw new Error(`${where} stake_accounts must be an array`);
      }
      stakeAccounts = rawStakes.map((entry) => {
        if (!isBase5832(entry)) {
          throw new Error(
            `${where} has invalid allowlist stake address (must be 32-byte base58)`,
          );
        }
        return entry as string;
      });
    }
    if (entities.has(entity as string)) {
      throw new Error(`${where} duplicates allowlist entity "${entity}"`);
    }
    entities.add(entity as string);
    if (treasury.has(address as string) || stakes.has(address as string)) {
      throw new Error(`${where} duplicates allowlist address "${address}"`);
    }
    treasury.add(address as string);
    for (const stake of stakeAccounts) {
      if (treasury.has(stake) || stakes.has(stake)) {
        throw new Error(
          `${where} duplicates allowlist stake address "${stake}"`,
        );
      }
      stakes.add(stake);
    }
    const seenStakes = new Set<string>();
    for (const stake of stakeAccounts) {
      if (seenStakes.has(stake)) {
        throw new Error(
          `${where} duplicates allowlist stake address "${stake}"`,
        );
      }
      seenStakes.add(stake);
    }
    entries.push({
      entity: entity as string,
      address: address as string,
      source_url: sourceUrl as string,
      stake_accounts: stakeAccounts,
    });
  });
  return entries;
}

export function lookupAllowlist(
  allowlist: Allowlist,
  entityId: string,
): AllowlistEntry | undefined {
  return allowlist.find((entry) => entry.entity === entityId);
}
