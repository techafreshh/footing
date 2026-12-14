// Single home for entities-list paging state shared by the live client,
// the offline fixture transport, ingest enumeration, and tooling scripts.
// /entities/list is paginated with per_page=250 until a short page, capped
// at 10 pages so enumeration always resolves against the complete
// authority list. Mirror the comment on listAllEntities in coingecko.ts.
export const ENTITIES_PER_PAGE = 250;
export const ENTITIES_MAX_PAGES = 10;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function extractEntityRows(body: unknown): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  if (Array.isArray(body)) {
    for (const item of body) {
      if (isRecord(item)) {
        rows.push(item);
      }
    }
    return rows;
  }
  if (isRecord(body)) {
    const found = Object.values(body).find((v) => Array.isArray(v));
    if (Array.isArray(found)) {
      for (const item of found) {
        if (isRecord(item)) {
          rows.push(item);
        }
      }
    }
  }
  return rows;
}
