import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import { html } from "hono/html";
import { loadAllowlist, lookupAllowlist } from "../allowlist.js";
import type { FootingConfig } from "../config.js";
import { getSnapshotInputs } from "../db/repository.js";
import { sentenceFor } from "../domain/copy.js";
import type {
  EvidenceRow,
  RuleOutcome,
  Snapshot,
  SnapshotTransaction,
  Verdict,
} from "../domain/types.js";
import {
  getLatestVerdictByEntity,
  listEntitiesWithVerdicts,
} from "../services/entity-service.js";
import {
  getDenominators,
  getLastRunInfo,
  type Denominators,
  type LastRunInfo,
} from "../services/health-service.js";
import { ENGINE_VERSION } from "../version.js";

export const REPORT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

export const REPORT_DISCLAIMER =
  "FOOTING compares arithmetic in public filings with Coingecko's published transaction history and, where a public address is disclosed, public Solana account balances. It reports differences. It does not allege wrongdoing and is not investment advice. FOOTING is an independent hackathon project and is not affiliated with Coingecko.";

const REPO_URL = "https://github.com/techafreshh/footing";

export interface ReportDeps {
  config: FootingConfig;
  store?: DatabaseSync;
}

export interface ReportEntityRow {
  id: string;
  name: string;
  type: string;
  verdict: string | null;
  snapshotHash: string | null;
  capturedAt: string | null;
  newestDisclosure: string | null;
  firedRules: string[];
  chainStatus: string;
  chainAddress: string | null;
  chainSlot: number | null;
  chainTotalLamports: string | null;
  truncated: boolean;
  rules: RuleOutcome[];
  evidence: EvidenceRow[];
  transactions: SnapshotTransaction[];
  holdings: number | null;
  allowSourceUrl: string | null;
  detailSentence: string;
}

export interface WhyGroup {
  key: string;
  label: string;
  sentence: string;
  count: number;
  entities: string[];
}

export interface ReportModel {
  coin: string;
  denominators: Denominators;
  unresolved: number;
  verdictCounts: Record<string, number>;
  entities: ReportEntityRow[];
  whyUnverifiable: WhyGroup[];
  thresholds: FootingConfig["rules"];
  lastRun: LastRunInfo | null;
  latestCapture: string | null;
}

function severityRank(verdict: string | null): number {
  switch (verdict) {
    case "anomalous":
      return 0;
    case "unverifiable":
      return 1;
    case "stale":
      return 2;
    case "reconciled":
      return 3;
    default:
      return 4;
  }
}

function isoDay(dateUnix: number): string {
  return new Date(dateUnix * 1000).toISOString().slice(0, 10);
}

function isUsableNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function unitPriceOf(
  value: number | null,
  delta: number | null,
): number | null {
  if (!isUsableNumber(value) || !isUsableNumber(delta) || delta === 0) {
    return null;
  }
  return value / Math.abs(delta);
}

function thresholdFor(ruleId: string, thresholds: FootingConfig["rules"]): string {
  switch (ruleId) {
    case "R1":
      return `r1_balance_tolerance=${thresholds.r1_balance_tolerance}`;
    case "R2":
      return `r2_price_band=${thresholds.r2_price_band}`;
    case "R3":
      return `r3_cost_basis_tolerance=${thresholds.r3_cost_basis_tolerance}, r3_cost_basis_floor_usd=${thresholds.r3_cost_basis_floor_usd}`;
    case "R4":
      return "fetch scope + row count";
    case "R5":
      return `r5_chain_tolerance_sol=${thresholds.r5_chain_tolerance_sol}`;
    default:
      return "—";
  }
}

function txBySeq(
  transactions: SnapshotTransaction[],
  seq: number,
): SnapshotTransaction | undefined {
  for (const t of transactions) {
    if (t.seq === seq) {
      return t;
    }
  }
  return undefined;
}

export function buildReportModel(
  store: DatabaseSync | undefined,
  config: FootingConfig,
): ReportModel {
  const denominators = getDenominators(store, config);
  const unresolved = Math.max(0, denominators.listed - denominators.tracked);
  const verdictCounts: Record<string, number> = {
    reconciled: 0,
    anomalous: 0,
    stale: 0,
    unverifiable: 0,
    no_verdict: 0,
  };
  if (store === undefined) {
    return {
      coin: config.coin,
      denominators,
      unresolved,
      verdictCounts,
      entities: [],
      whyUnverifiable: emptyWhyGroups(),
      thresholds: config.rules,
      lastRun: null,
      latestCapture: null,
    };
  }
  const summaries = listEntitiesWithVerdicts(store);
  let allowlist: ReturnType<typeof loadAllowlist> = [];
  try {
    allowlist = loadAllowlist(config.chain.allowlist);
  } catch {
    allowlist = [];
  }
  const entities: ReportEntityRow[] = [];
  let latestCapture: string | null = null;
  for (const summary of summaries) {
    const key = summary.latest_verdict ?? "no_verdict";
    verdictCounts[key] = (verdictCounts[key] ?? 0) + 1;
    if (summary.snapshot === null) {
      entities.push({
        id: summary.id,
        name: summary.name,
        type: summary.type,
        verdict: null,
        snapshotHash: null,
        capturedAt: null,
        newestDisclosure: null,
        firedRules: [],
        chainStatus: "unknown",
        chainAddress: null,
        chainSlot: null,
        chainTotalLamports: null,
        truncated: false,
        rules: [],
        evidence: [],
        transactions: [],
        holdings: null,
        allowSourceUrl: lookupAllowlist(allowlist, summary.id)?.source_url ?? null,
        detailSentence: "No verdict has been stored for this entity.",
      });
      continue;
    }
    let rules: RuleOutcome[] = [];
    let evidence: EvidenceRow[] = [];
    let transactions: SnapshotTransaction[] = [];
    let chainStatus = "unknown";
    let chainAddress: string | null = null;
    let chainSlot: number | null = null;
    let chainTotalLamports: string | null = null;
    let truncated = false;
    let holdings: number | null = null;
    let capturedAt: string | null = summary.snapshot.captured_at;
    try {
      const { verdictJson } = getLatestVerdictByEntity(store, summary.id);
      const parsed = JSON.parse(verdictJson) as {
        rules?: RuleOutcome[];
        evidence?: EvidenceRow[];
        snapshot?: { captured_at?: string };
      };
      if (Array.isArray(parsed.rules)) {
        rules = parsed.rules;
      }
      if (Array.isArray(parsed.evidence)) {
        evidence = parsed.evidence;
      }
      if (typeof parsed.snapshot?.captured_at === "string") {
        capturedAt = parsed.snapshot.captured_at;
      }
    } catch {
      rules = [];
      evidence = [];
    }
    try {
      const inputsJson = getSnapshotInputs(store, summary.snapshot.hash);
      if (inputsJson !== null) {
        const snapshot = JSON.parse(inputsJson) as Snapshot;
        transactions = snapshot.transactions ?? [];
        chainStatus = snapshot.chain?.status ?? "unknown";
        chainAddress = snapshot.chain?.address ?? null;
        chainSlot = snapshot.chain?.slot ?? null;
        chainTotalLamports = snapshot.chain?.total_lamports ?? null;
        truncated = snapshot.truncated === true;
        holdings =
          typeof snapshot.holdings === "number" ? snapshot.holdings : null;
        if (typeof snapshot.captured_at === "string") {
          capturedAt = snapshot.captured_at;
        }
      }
    } catch {
      transactions = [];
    }
    let newestDisclosure: string | null = null;
    let newestUnix = -Infinity;
    for (const t of transactions) {
      if (isUsableNumber(t.date_unix) && t.date_unix > newestUnix) {
        newestUnix = t.date_unix;
      }
    }
    if (Number.isFinite(newestUnix)) {
      newestDisclosure = isoDay(newestUnix);
    }
    const firedRules = rules.filter((r) => r.result === "fire").map((r) => r.id);
    const verdict = summary.latest_verdict;
    let detailSentence = "No verdict has been stored for this entity.";
    if (verdict !== null) {
      try {
        detailSentence = sentenceFor(verdict as Verdict);
      } catch {
        detailSentence = sentenceFor("unverifiable" as Verdict);
      }
    }
    if (capturedAt !== null && (latestCapture === null || capturedAt > latestCapture)) {
      latestCapture = capturedAt;
    }
    entities.push({
      id: summary.id,
      name: summary.name,
      type: summary.type,
      verdict,
      snapshotHash: summary.snapshot.hash,
      capturedAt,
      newestDisclosure,
      firedRules,
      chainStatus,
      chainAddress,
      chainSlot,
      chainTotalLamports,
      truncated,
      rules,
      evidence,
      transactions,
      holdings,
      allowSourceUrl: lookupAllowlist(allowlist, summary.id)?.source_url ?? null,
      detailSentence,
    });
  }
  entities.sort((a, b) => {
    const rank = severityRank(a.verdict) - severityRank(b.verdict);
    if (rank !== 0) {
      return rank;
    }
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  const lastRun = getLastRunInfo(store);
  if (latestCapture === null && lastRun?.finished_at) {
    latestCapture = lastRun.finished_at;
  }
  return {
    coin: config.coin,
    denominators,
    unresolved,
    verdictCounts,
    entities,
    whyUnverifiable: buildWhyGroups(entities),
    thresholds: config.rules,
    lastRun,
    latestCapture,
  };
}

function emptyWhyGroups(): WhyGroup[] {
  return [
    {
      key: "no_trail",
      label: "no disclosure trail",
      sentence: sentenceFor("no_transaction_history"),
      count: 0,
      entities: [],
    },
    {
      key: "partial",
      label: "partial fetch",
      sentence:
        "A required page or request was missing, so coverage cannot be confirmed.",
      count: 0,
      entities: [],
    },
    {
      key: "cannot_chain",
      label: "cannot chain (fewer than two transactions)",
      sentence: sentenceFor("fewer_than_two_transactions"),
      count: 0,
      entities: [],
    },
    {
      key: "missing_price",
      label: "missing price/value",
      sentence: sentenceFor("price_or_value_missing"),
      count: 0,
      entities: [],
    },
    {
      key: "chain_failed",
      label: "chain read failed",
      sentence: sentenceFor("chain_read_failed"),
      count: 0,
      entities: [],
    },
  ];
}

function buildWhyGroups(entities: ReportEntityRow[]): WhyGroup[] {
  const groups = emptyWhyGroups();
  const byKey = new Map(groups.map((g) => [g.key, g] as const));
  const unverifiable = entities.filter((e) => e.verdict === "unverifiable");
  for (const e of unverifiable) {
    const has = (id: string, result: string): boolean =>
      e.rules.some((r) => r.id === id && r.result === result);
    if (has("R4", "fire")) {
      const g = byKey.get("no_trail");
      if (g !== undefined) {
        g.count += 1;
        g.entities.push(e.id);
      }
    }
    if (e.truncated || has("R4", "unavailable")) {
      const g = byKey.get("partial");
      if (g !== undefined) {
        g.count += 1;
        g.entities.push(e.id);
      }
    }
    if (has("R1", "not_applicable")) {
      const g = byKey.get("cannot_chain");
      if (g !== undefined) {
        g.count += 1;
        g.entities.push(e.id);
      }
    }
    if (has("R2", "unavailable") || has("R3", "unavailable")) {
      const g = byKey.get("missing_price");
      if (g !== undefined) {
        g.count += 1;
        g.entities.push(e.id);
      }
    }
    if (
      e.rules.some(
        (r) => r.id === "R5" && r.result === "unavailable" && r.reason === "chain_read_failed",
      )
    ) {
      const g = byKey.get("chain_failed");
      if (g !== undefined) {
        g.count += 1;
        g.entities.push(e.id);
      }
    }
  }
  for (const g of groups) {
    g.entities.sort();
  }
  return groups;
}

const BASE_STYLE = [
  "body{font-family:Georgia,Times New Roman,serif;color:#111;background:#fff;",
  "max-width:72rem;margin:0 auto;padding:1.5rem;line-height:1.5}",
  "h1,h2,h3{line-height:1.25}",
  "table{border-collapse:collapse;width:100%;margin:1rem 0}",
  "th,td{border:1px solid #999;padding:0.35rem 0.5rem;text-align:left;vertical-align:top}",
  "th{background:#f2f2f2}",
  "code,.num{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}",
  ".num{text-align:right}",
  ".badge{display:inline-block;padding:0.1rem 0.5rem;border:1px solid #111;border-radius:999px}",
  ".badge-anomalous{background:#7f1d1d;color:#fff;border-color:#7f1d1d}",
  ".badge-unverifiable{background:#fef3c7;border-color:#92400e}",
  ".muted{color:#444}",
  "details{margin:0.75rem 0;border:1px solid #999;padding:0.5rem 0.75rem}",
  "summary{cursor:pointer;font-weight:bold}",
  "@media print{body{max-width:none;padding:0}details{break-inside:avoid}}",
].join("\n");

export function renderReport(model: ReportModel): string {
  const d = model.denominators;
  const counts = model.verdictCounts;
  const unverifiable = counts["unverifiable"] ?? 0;
  const reconciled = counts["reconciled"] ?? 0;
  const anomalous = counts["anomalous"] ?? 0;
  const stale = counts["stale"] ?? 0;
  const noVerdict = counts["no_verdict"] ?? 0;

  const countRows = (
    [
      ["reconciled", "reconciled", reconciled],
      ["anomalous", "anomalous", anomalous],
      ["stale", "stale", stale],
      ["unverifiable", "unverifiable", unverifiable],
      ["no_verdict", "not yet checked", noVerdict],
    ] as Array<[string, string, number]>
  ).map(
    ([key, label, n]) => html`<tr id="${`count-${key}`}">
      <td><a href="${`#verdict-${key}`}">${label}</a></td>
      <td class="num">${n}</td>
    </tr>`,
  );

  const whyRows = model.whyUnverifiable.map(
    (g) => html`<tr>
      <td>${g.label}</td>
      <td class="num">${g.count}</td>
      <td>${g.sentence}</td>
      <td>${g.entities.length > 0 ? g.entities.join(", ") : "—"}</td>
    </tr>`,
  );

  const seenGroups = new Set<string>();
  const tableRows: unknown[] = [];
  for (const e of model.entities) {
    const groupKey = e.verdict ?? "no_verdict";
    if (!seenGroups.has(groupKey)) {
      seenGroups.add(groupKey);
      tableRows.push(html`<tr id="${`verdict-${groupKey}`}">
        <th colspan="8">${groupKey} (${counts[groupKey] ?? 0})</th>
      </tr>`);
    }
    tableRows.push(html`<tr id="${`row-${e.id}`}">
      <td>${e.name}</td>
      <td>${e.type}</td>
      <td>${e.newestDisclosure ?? "—"}</td>
      <td><span class="${`badge badge-${e.verdict ?? "none"}`}">${e.verdict ?? "no verdict"}</span></td>
      <td>${e.firedRules.length > 0 ? e.firedRules.join(", ") : "—"}</td>
      <td>${e.chainStatus}</td>
      <td><code>${e.snapshotHash ?? "—"}</code></td>
      <td><a href="${`#entity-${e.id}`}">evidence</a></td>
    </tr>`);
  }

  const detailBlocks = model.entities.map((e) => {
    const ruleRows = e.rules.map(
      (r) => html`<tr>
        <td><code>${r.id}</code></td>
        <td>${r.result}</td>
        <td>${r.reason !== undefined ? sentenceFor(r.reason) : "—"}</td>
        <td><code>${thresholdFor(r.id, model.thresholds)}</code></td>
      </tr>`,
    );
    const evidenceRows =
      e.evidence.length > 0
        ? e.evidence.map((row) => {
            const full = txBySeq(e.transactions, row.row);
            const avg = full?.average_entry_value_usd ?? null;
            const unit = unitPriceOf(row.transaction_value_usd, row.signed_delta);
            const date = isoDay(row.date_unix);
            const filing =
              row.source_url !== null && row.source_url !== ""
                ? html`<a href="${row.source_url}">filing</a>`
                : html`—`;
            return html`<tr>
              <td class="num">${row.row}</td>
              <td>${date}</td>
              <td>${row.type ?? "—"}</td>
              <td class="num">${row.signed_delta ?? "—"}</td>
              <td class="num">${row.holding_balance ?? "—"}</td>
              <td class="num">${row.transaction_value_usd ?? "—"}</td>
              <td class="num">${avg ?? "—"}</td>
              <td class="num">${unit ?? "—"}</td>
              <td>${filing}</td>
            </tr>`;
          })
        : [html`<tr><td colspan="9">No cited rows.</td></tr>`];
    const explorer =
      e.chainAddress !== null && e.chainAddress !== ""
        ? html`<a href="${`https://explorer.solana.com/address/${e.chainAddress}`}">explorer</a>`
        : html`—`;
    const allowSource =
      e.allowSourceUrl !== null && e.allowSourceUrl !== ""
        ? html`<a href="${e.allowSourceUrl}">allowlist source</a>`
        : html`—`;
    const chainLine =
      e.chainStatus === "no_address"
        ? "No published treasury address was on record, so the chain check was recorded unavailable."
        : e.chainStatus === "error"
          ? "The chain read returned an error, so onchain comparison is incomplete."
          : e.chainStatus === "ok"
            ? "The chain read completed at finalized commitment."
            : "No chain read has been recorded for this entity.";
    return html`<details id="${`entity-${e.id}`}">
      <summary>${e.name} — ${e.verdict ?? "no verdict"}</summary>
      <p>${e.detailSentence}</p>
      <h4>Rules</h4>
      <table>
        <thead><tr><th>rule</th><th>result</th><th>reason</th><th>threshold</th></tr></thead>
        <tbody>${ruleRows}</tbody>
      </table>
      <h4>Evidence</h4>
      <table>
        <thead><tr><th>row</th><th>date</th><th>type</th><th>net change</th><th>balance</th><th>value</th><th>average entry</th><th>unit price</th><th>filing</th></tr></thead>
        <tbody>${evidenceRows}</tbody>
      </table>
      <h4>Chain read</h4>
      <p>${chainLine}</p>
      <ul>
        <li>address: <code>${e.chainAddress ?? "—"}</code> (${explorer})</li>
        <li>slot: <code>${e.chainSlot ?? "—"}</code></li>
        <li>total lamports: <code>${e.chainTotalLamports ?? "—"}</code></li>
        <li>tolerance: <code>${`r5_chain_tolerance_sol=${model.thresholds.r5_chain_tolerance_sol}`}</code></li>
        <li>disclosed holding: <code>${e.holdings ?? "—"}</code></li>
        <li>allowlist: ${allowSource}</li>
      </ul>
      <p>snapshot: <code>${e.snapshotHash ?? "—"}</code> at ${e.capturedAt ?? "—"}</p>
    </details>`;
  });

  const thresholdRows = (
    [
      ["r1_balance_tolerance", model.thresholds.r1_balance_tolerance],
      ["r2_price_band", model.thresholds.r2_price_band],
      ["r3_cost_basis_tolerance", model.thresholds.r3_cost_basis_tolerance],
      ["r3_cost_basis_floor_usd", model.thresholds.r3_cost_basis_floor_usd],
      ["r5_chain_tolerance_sol", model.thresholds.r5_chain_tolerance_sol],
      ["freshness_days", model.thresholds.freshness_days],
    ] as Array<[string, number]>
  ).map(
    ([key, value]) => html`<tr>
      <td><code>${key}</code></td>
      <td class="num">${value}</td>
    </tr>`,
  );

  const enumerationWarning = d.enumeration_complete
    ? html``
    : html`<p><strong>Enumeration is incomplete:</strong> ${d.listed} is a lower bound;
      some listed entities could not be fetched.</p>`;

  const unresolvedNote =
    model.unresolved > 0
      ? html`<p><strong>${model.unresolved} of ${d.listed} listed entities</strong>
          could not be resolved to a Coingecko entity ID. They count toward the listed
          denominator, never toward tracked, and never receive a verdict.</p>`
      : html``;

  const chainHeadline =
    d.with_treasury_address === 0
      ? html`<p>0 of ${d.tracked} tracked entities publish a treasury address; the chain check is recorded
          unavailable for every entity.</p>`
      : html`<p>${d.with_treasury_address} of ${d.tracked} tracked entities publish a treasury address
          that can be checked onchain.</p>`;

  const emptyNote =
    model.entities.length === 0
      ? html`<p>no runs yet: the watcher has not recorded a run, so there is nothing to report.</p>`
      : html``;

  const lastRunLine =
    model.lastRun !== null
      ? `run ${model.lastRun.id}: ${model.lastRun.status ?? "unknown"} at ${model.lastRun.finished_at ?? model.lastRun.started_at ?? "—"}`
      : "no runs yet";

  const page = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>FOOTING report</title>
<style>${BASE_STYLE}</style>
</head>
<body>
<header>
<h1>FOOTING</h1>
<p>A reconciliation ledger for Solana corporate treasuries.</p>
<p class="muted">latest capture: ${model.latestCapture ?? "—"}</p>
<nav>
<a href="${REPO_URL}">repository</a> · <a href="/entities">entities JSON</a> · <a href="/health">health JSON</a>
</nav>
</header>
<main>
<section>
<h2>Headline</h2>
<p>${unverifiable} of ${d.tracked} tracked Solana treasury entities are unverifiable,
where ${d.tracked} tracked entities are ${d.tracked} of ${d.listed} entities listed by Coingecko.</p>
${chainHeadline}
${enumerationWarning}
${unresolvedNote}
${emptyNote}
</section>
<section>
<h2>Verdict counts</h2>
<table>
<thead><tr><th>verdict</th><th>count</th></tr></thead>
<tbody>${countRows}</tbody>
</table>
</section>
<section>
<h2>Why unverifiable</h2>
<table>
<thead><tr><th>reason</th><th>count</th><th>meaning</th><th>entities</th></tr></thead>
<tbody>${whyRows}</tbody>
</table>
</section>
<section>
<h2>Entity table</h2>
<table id="entity-table">
<thead><tr><th>name</th><th>type</th><th>newest disclosure</th><th>verdict</th><th>fired rules</th><th>chain</th><th>snapshot</th><th>detail</th></tr></thead>
<tbody>${tableRows}</tbody>
</table>
</section>
<section>
<h2>Per-entity detail</h2>
${detailBlocks}
</section>
<section>
<h2>Method and thresholds</h2>
<p>R1 checks that each holding balance equals the prior balance plus the signed net change, within the configured tolerance.</p>
<p>R2 checks that each row value sits within the configured band around the market price for its date.</p>
<p>R3 recomputes the average entry from buys and sells and compares it with the claimed value, within tolerance and floor.</p>
<p>R4 confirms that a disclosure trail was fetched; a missing trail or a fetch error leaves the verdict unverifiable.</p>
<p>R5 compares the disclosed holding with the onchain total within the chain tolerance.</p>
<p>Freshness: a verdict is stale when the newest disclosure is older than the freshness window and no other check fired.</p>
<p>Chain scope: the chain check covers allowlisted treasury addresses at finalized commitment; entities without a published address record R5 unavailable without degrading the verdict.</p>
<p>What is not checked: intent, custody, or off-ledger agreements; the page reports arithmetic differences only.</p>
<table>
<thead><tr><th>threshold</th><th>value</th></tr></thead>
<tbody>${thresholdRows}</tbody>
</table>
</section>
<section>
<h2>Disclaimer</h2>
<p>${REPORT_DISCLAIMER}</p>
</section>
</main>
<footer>
<p class="muted">engine ${ENGINE_VERSION} · last run: ${lastRunLine}</p>
<p class="muted">Data: Coingecko published transaction history; chain reads: Solana RPC at finalized commitment.</p>
</footer>
</body>
</html>`;
  return page.toString();
}

export function registerReportRoute(app: Hono, deps: ReportDeps): void {
  app.get("/report", () => {
    const model = buildReportModel(deps.store, deps.config);
    const body = renderReport(model);
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": REPORT_CSP,
        "cache-control": "no-store",
      },
    });
  });
}
