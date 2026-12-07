import type { EvidenceRow, RuleOutcome, Snapshot } from "./types.js";

function rowNumbersFrom(detail: unknown): number[] {
  if (!detail || typeof detail !== "object") {
    return [];
  }
  const d = detail as Record<string, unknown>;
  const out: number[] = [];
  for (const key of ["breaks", "breaches"]) {
    const list = d[key];
    if (Array.isArray(list)) {
      for (const item of list) {
        if (item && typeof item === "object") {
          const row = (item as Record<string, unknown>)["row"];
          if (typeof row === "number" && Number.isFinite(row)) {
            out.push(row);
          }
        }
      }
    }
  }
  const single = d["row"];
  if (typeof single === "number" && Number.isFinite(single)) {
    out.push(single);
  }
  const disclosureRow = d["disclosure_row"];
  if (typeof disclosureRow === "number" && Number.isFinite(disclosureRow)) {
    out.push(disclosureRow);
  }
  return out;
}

export function collectEvidence(
  snapshot: Snapshot,
  rules: RuleOutcome[],
): EvidenceRow[] {
  const wanted = new Set<number>();
  for (const r of rules) {
    if (!r.detail) {
      continue;
    }
    for (const n of rowNumbersFrom(r.detail)) {
      wanted.add(n);
    }
  }
  const bySeq = new Map<number, (typeof snapshot.transactions)[number]>();
  for (const t of snapshot.transactions) {
    bySeq.set(t.seq, t);
  }
  const rows: EvidenceRow[] = [];
  for (const seq of wanted) {
    const t = bySeq.get(seq);
    if (!t) {
      continue;
    }
    rows.push({
      row: t.seq,
      date_unix: t.date_unix,
      source_url: t.source_url,
      type: t.type,
      signed_delta: t.signed_delta,
      holding_balance: t.holding_balance,
      transaction_value_usd: t.transaction_value_usd,
    });
  }
  rows.sort((a, b) => {
    if (a.date_unix !== b.date_unix) {
      return a.date_unix - b.date_unix;
    }
    return a.row - b.row;
  });
  const seen = new Set<number>();
  const deduped: EvidenceRow[] = [];
  for (const r of rows) {
    if (seen.has(r.row)) {
      continue;
    }
    seen.add(r.row);
    deduped.push(r);
  }
  return deduped;
}
