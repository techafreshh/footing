import type { Transport } from "../clients/transport.js";
import type { SnapshotFetchError } from "../domain/types.js";
import { extractHistoryRows } from "./normalize.js";

// Page one history trail through the transport: fetch page 1..maxPages and
// stop at the first short or empty page. Transport errors end the trail and
// are reported as history fetch errors so R4 can mark the snapshot
// accordingly instead of inventing rows.
export interface CollectedHistory {
  bodies: unknown[];
  errors: SnapshotFetchError[];
}

export async function collectHistoryPages(
  transport: Transport,
  entityId: string,
  perPage: number,
  maxPages: number,
  coinId?: string,
): Promise<CollectedHistory> {
  const bodies: unknown[] = [];
  const errors: SnapshotFetchError[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    let body: unknown;
    try {
      body = await transport.historyPage(entityId, page, perPage, coinId);
    } catch (err) {
      errors.push({
        scope: "history",
        message: (err as Error).message,
      });
      break;
    }
    bodies.push(body);
    if (extractHistoryRows(body).length < perPage) {
      break;
    }
  }
  return { bodies, errors };
}
