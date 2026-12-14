import type { SnapshotTransaction } from "../domain/types.js";

// Raw history row shape as returned by
// GET /public_treasury/{entity_id}/transaction_history: `date` is
// milliseconds, `holding_net_change` is signed, and 0 is the missing
// sentinel for the two usd fields.
export interface RawHistoryRow {
  date: unknown;
  holding_net_change: unknown;
  holding_balance: unknown;
  transaction_value_usd: unknown;
  average_entry_value_usd: unknown;
  source_url: unknown;
  type: unknown;
  coin_id?: unknown;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// 0 is the missing sentinel for value/average (105 of 152 recorded rows).
// Normalize 0 to null at ingest, before R2/R3 ever see the row. -0 compares
// equal to 0 and normalizes the same way.
function asNullableUsd(value: unknown): number | null {
  const n = asFiniteNumber(value);
  if (n === null || n === 0) {
    return null;
  }
  return n;
}

function asNullableText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

// Extract the transaction array from a history response body, which is
// either { transactions: [...] } (live API) or a bare array (test doubles).
export function extractHistoryRows(body: unknown): RawHistoryRow[] {
  if (Array.isArray(body)) {
    return body as RawHistoryRow[];
  }
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    const direct = record["transactions"];
    if (Array.isArray(direct)) {
      return direct as RawHistoryRow[];
    }
    const nested = Object.values(record).find((v) => Array.isArray(v));
    if (Array.isArray(nested)) {
      return nested as RawHistoryRow[];
    }
  }
  return [];
}

function asCoinId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

// Map raw rows to snapshot transactions: keep the row's coin_id (falling
// back to the allowed coin when the raw row carries none, so legacy
// coin-less rows are kept, never silently dropped), drop rows for other
// coins defensively, null the 0-sentinel usd fields, convert milliseconds
// to unix seconds, then stable-sort ascending by date (preserving API order
// within equal dates so parallel filings stay in filing order) and assign
// seq 1..N.
export function normalizeTransactions(
  rows: RawHistoryRow[],
  allowedCoin?: string,
): SnapshotTransaction[] {
  const filtered =
    allowedCoin === undefined
      ? rows
      : rows.filter((row) => {
          const coin = asCoinId(row.coin_id) ?? allowedCoin;
          return coin === allowedCoin;
        });
  const decorated = filtered.map((row, index) => {
    const ms = asFiniteNumber(row.date);
    return {
      coin_id: asCoinId(row.coin_id) ?? allowedCoin ?? "",
      date_unix: ms === null ? NaN : Math.floor(ms / 1000),
      signed_delta: asFiniteNumber(row.holding_net_change),
      holding_balance: asFiniteNumber(row.holding_balance),
      transaction_value_usd: asNullableUsd(row.transaction_value_usd),
      average_entry_value_usd: asNullableUsd(row.average_entry_value_usd),
      source_url: asNullableText(row.source_url),
      type: asNullableText(row.type),
      index,
    };
  });
  decorated.sort((a, b) => {
    if (a.date_unix !== b.date_unix) {
      return a.date_unix - b.date_unix;
    }
    return a.index - b.index;
  });
  return decorated.map((row, seq) => ({
    seq: seq + 1,
    coin_id: row.coin_id,
    date_unix: row.date_unix,
    signed_delta: row.signed_delta,
    holding_balance: row.holding_balance,
    transaction_value_usd: row.transaction_value_usd,
    average_entry_value_usd: row.average_entry_value_usd,
    source_url: row.source_url,
    type: row.type,
  }));
}
