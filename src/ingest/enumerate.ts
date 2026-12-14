import type { Transport } from "../clients/transport.js";
import { extractEntityRows } from "../clients/entities.js";

// Listing enumeration: fetch the companies and governments solana listings
// plus the entities authority list, then resolve each listing row to an
// entity id. Resolution order per row: direct id/entity_id/slug, else a
// single unique case-insensitive name match against entities/list. Symbol
// matching is never used. Rows that resolve neither way are reported as
// unresolved and must never receive a verdict.

export type ListingKind = "company" | "government";

export interface ResolvedListing {
  entityId: string;
  name: string;
  kind: ListingKind;
  holdings: number | null;
  row: Record<string, unknown>;
}

export interface UnresolvedListing {
  name: string;
  kind: ListingKind;
  index: number;
  reason: string;
}

export interface Enumeration {
  resolved: ResolvedListing[];
  unresolved: UnresolvedListing[];
}

function rowId(row: Record<string, unknown>): string | undefined {
  for (const key of ["id", "entity_id", "slug"] as const) {
    const value = row[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

function rowName(row: Record<string, unknown>): string | undefined {
  for (const key of [
    "name",
    "company_name",
    "entity_name",
    "government_name",
  ] as const) {
    const value = row[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return undefined;
}

function rowHoldings(row: Record<string, unknown>): number | null {
  const value = row["total_holdings"];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function resolveRows(
  rows: Record<string, unknown>[],
  authority: Record<string, unknown>[],
  kind: ListingKind,
): { resolved: ResolvedListing[]; unresolved: UnresolvedListing[] } {
  const reason = `no unique case-insensitive name match in ${authority.length} entities`;
  const resolved: ResolvedListing[] = [];
  const unresolved: UnresolvedListing[] = [];
  rows.forEach((row, index) => {
    const direct = rowId(row);
    const name = rowName(row) ?? `row ${index}`;
    if (direct !== undefined) {
      resolved.push({
        entityId: direct,
        name,
        kind,
        holdings: rowHoldings(row),
        row,
      });
      return;
    }
    const listed = rowName(row);
    if (listed !== undefined && authority.length > 0) {
      const wanted = listed.trim().toLowerCase();
      const matches = authority.filter((candidate) => {
        const candidateName = rowName(candidate);
        if (candidateName === undefined) {
          return false;
        }
        return candidateName.trim().toLowerCase() === wanted;
      });
      if (matches.length === 1) {
        const matchedId = rowId(matches[0] as Record<string, unknown>);
        if (matchedId !== undefined) {
          resolved.push({
            entityId: matchedId,
            name,
            kind,
            holdings: rowHoldings(row),
            row,
          });
          return;
        }
      }
    }
    unresolved.push({ name, kind, index, reason });
  });
  return { resolved, unresolved };
}

export async function enumerateListings(
  transport: Transport,
): Promise<Enumeration> {
  const [companiesBody, governmentsBody, entitiesBody] = await Promise.all([
    transport.listCompanies(),
    transport.listGovernments(),
    transport.listEntities(),
  ]);
  const authority = extractEntityRows(entitiesBody);
  const companies = resolveRows(extractEntityRows(companiesBody), authority, "company");
  const governments = resolveRows(
    extractEntityRows(governmentsBody),
    authority,
    "government",
  );
  return {
    resolved: [...companies.resolved, ...governments.resolved],
    unresolved: [...companies.unresolved, ...governments.unresolved],
  };
}
