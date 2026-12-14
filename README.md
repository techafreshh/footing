# FOOTING

FOOTING is a reconciliation ledger for Solana corporate treasuries. Coingecko
already publishes, for tracked companies, a transaction history where each row
is a claim with the filing attached. FOOTING recomputes that ledger
independently and returns a deterministic verdict that cites its evidence and
replays byte-identically. Where a public treasury address is disclosed, the
disclosed holding is checked a second time against the Solana chain.

When there is no disclosure trail to check, the verdict is `unverifiable` —
never clean. The refusal is the product.

## Phase-0 finding (read this first)

The committed recordings contain **no clean entity**, and this README does not
invent one:

- 4 of 8 resolvable Solana companies are `anomalous` (bitgo-holdings,
  defi-dev, forward-industries, galaxy-digital-holdings-ltd) and 4 are
  `unverifiable` (defi-technologies, devvstream, digitalx, exodus-movement).
- Only 2 of 8 fire R1 (balance chain break), both on their SOL trail alone:
  defi-dev breaks 4 times and forward-industries breaks once (2026-06-30:
  prior 7,013,536 + net 508,618 = 7,522,154 expected, 7,552,698 reported,
  diff +30,544). The other 6 have no SOL-chain break. Earlier counts that
  fired R1 on all 8 were cross-coin artifacts: the unfiltered trail added
  bitcoin balances to solana balances and reported the step as a break.
- bitgo-holdings and devvstream hold a single SOL row each, so R1 is
  `not_applicable` and precedence degrades both to `unverifiable`.
- 16 of 24 listed companies cannot be resolved to a Coingecko entity ID and
  are never checked. They are counted, never guessed. The live client pages
  `GET /entities/list` with `per_page=250` until a short page (`coin_ids`
  is client-side only on this endpoint), so this cutoff is a limitation of
  the committed single-page recording — not the fetcher: rerunning the
  fixed code against the committed fixtures still resolves the same 8 and
  reports each of the 16 with a reason citing the 100-row authority.
  Resolving the rest needs an operator re-record with the Analyst key.
- 0 of 8 tracked publish a treasury address (the allowlist
  `config/treasury-addresses.json` is empty), so the chain check records R5
  `unavailable` for every entity. That outcome is a finding, not a reason to
  delete the rule.
- Earlier PRD examples that assume one reconciled entity are superseded by
  this finding. There is no reconciled live example to show.
- `clean-chain`, `zero-history`, and `truncated-trail` have no witness in the
  recordings, so no fixture is synthesized for them. Ephemeral synthetic
  probes (`acceptance-clean`, `acceptance-empty`, `acceptance-truncated`,
  `acceptance-xss`) exist only inside the throwaway acceptance database and
  are labeled as synthetic everywhere they appear. They are never presented
  as live data.

## Headline numbers

The report page leads with two denominators, never a bare count:

- **X of N** tracked Solana treasury entities are unverifiable,
- where **N** tracked entities are **N of M** entities listed by Coingecko,
- **M − N** listed entities could not be resolved to a disclosure trail,
- **Z of N** tracked entities publish a treasury address that can be checked
  onchain (today 0).

On a seeded database: 3 of 12 tracked are unverifiable, where 12 tracked are
12 of 28 listed (16 unresolvable), and 0 of 12 tracked publish a treasury
address.

## Quickstart (offline, no keys)

```sh
npm ci && npm run build && npm test
npm run seed:fixtures
npm start
```

- `npm ci && npm run build && npm test` passes on a clean checkout with no
  `COINGECKO_API_KEY` or `SOLANA_RPC_URL` set. The suite never touches the
  live API; recordings under `fixtures/recorded/` plus
  `fixtures/manifest.json` are the only data source.
- `npm run seed:fixtures` derives canonical snapshots from the recordings
  through the same ingest normalization the watcher uses, stores them
  idempotently, writes one `fixtures/scenarios/*.json` file per witnessed
  scenario (each carrying top-level `expect.verdict`), and prints the
  coverage line for the three scenarios with no witness. It refuses to invent
  data: scenarios without a witness fail loudly instead of being
  synthesized.
- `npm start` serves the API on `http://127.0.0.1:3000` (`PORT`/`HOST`
  override; `FOOTING_DB_PATH` selects the SQLite file).
- `bash scripts/acceptance.sh` runs the hermetic P01–P15 probe suite
  (replay, guards, idempotency, report, MCP, CLI parity) against a throwaway
  database and an ephemeral port. Exit 0 means 15/15 PASS.

Other useful commands: `npm run typecheck` (`tsc --noEmit`), `npm run lint`,
`npm run fixtures:catalog` (entity × R1–R5 matrix from the recordings),
`footing watch --once --fixture-dir fixtures/recorded --clock <iso>` for a
frozen-clock offline watcher pass.

## API

| Method & path | Meaning |
|---|---|
| `GET /health` | Status, engine version, configured thresholds, denominators, last run. Never carries secrets. |
| `GET /entities` | Tracked entities with latest verdicts plus denominators. |
| `GET /verdict/{entity}` | Latest verdict for a tracked entity id, e.g. `GET /verdict/forward-industries`. |
| `GET /verdict/{hash}` | Replay a stored verdict by snapshot hash (`sha256:…`). Recomputes from the stored snapshot and returns byte-identical bytes; a tampered row returns 500 `replay_mismatch`. |
| `GET /report` | Server-rendered ledger page: denominators, verdict counts, entity table, per-entity evidence, thresholds. |
| `POST /mcp` | Streamable HTTP JSON-RPC with the `check_treasury` tool. |

Error shapes are stable: `400 invalid_entity_id`, `404 unknown_entity`,
`400 invalid_hash`, `404 unknown_hash`, `500 replay_mismatch`, each as
`{error:{code,message}}`. A malformed id returns 400, never 500.

Example (recorded, anomalous — no live entity reconciles):

```sh
curl http://127.0.0.1:3000/verdict/forward-industries | head -c 300
# {"entity":{"id":"forward-industries",...},"verdict":"anomalous",
#  "rules":[{"id":"R1","result":"fire",...}],...}
```

## CLI

```sh
node dist/cli.js entities [--json] [--db <path>]
node dist/cli.js verdict forward-industries [--db <path>]
node dist/cli.js replay sha256:<64 hex> [--db <path>]
node dist/cli.js report [--json] [--db <path>]
node dist/cli.js watch --once --fixture-dir fixtures/recorded --clock <iso> [--db <path>]
```

Exit codes: 0 success, 2 usage/validation, 3 unknown entity/hash,
4 replay mismatch. `replay` stdout equals `GET /verdict/<hash>` bytes.

## MCP

```sh
curl -X POST http://127.0.0.1:3000/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}'
curl -X POST http://127.0.0.1:3000/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
curl -X POST http://127.0.0.1:3000/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"check_treasury","arguments":{"entity":"forward-industries"}}}'
```

The single tool is `check_treasury`. It returns the stored verdict JSON as
`content[0].text` plus `structuredContent`, with `isError: true` (over HTTP
200) for unknown entities, malformed ids, and unknown tools.

## Rules and precedence

| ID | Rule | Fires when |
|---|---|---|
| R1 | Balance chain | A holding balance differs from prior balance plus signed net change beyond tolerance. |
| R2 | Price plausibility | A row value sits outside the configured band around the market price for its date. |
| R3 | Cost basis | The recomputed average entry differs from the claimed value beyond tolerance and floor. |
| R4 | Coverage | No disclosure trail was fetched. This rule *is* the unverifiable case. |
| R5 | Chain agreement | The disclosed holding differs from the onchain total beyond tolerance. |

Verdict precedence, first match wins: truncated or zero transactions →
`unverifiable`; any fire → `anomalous`; R1 not applicable → `unverifiable`;
last disclosure older than the freshness window → `stale`; otherwise
`reconciled`. Missing input downgrades a verdict; it never manufactures a
finding. R5 records `unavailable` (never a pass) when no address is
published or the chain read fails; a failed chain read degrades the verdict
to `unverifiable` even when the ledger trail disagrees (fail-closed).

Configured thresholds (also printed by `/health`):

| Threshold | Value |
|---|---|
| `r1_balance_tolerance` | 0.5 |
| `r2_price_band` | 0.25 |
| `r3_cost_basis_tolerance` | 0.01 |
| `r3_cost_basis_floor_usd` | 0.01 |
| `r5_chain_tolerance_sol` | 1.0 |
| `freshness_days` | 120 |

The watcher runs on a 6-hour systemd schedule
(`deploy/footing-watch.timer`, `watcher.interval_hours: 6` documents the
same cadence); the timer owns the actual schedule. See `docs/runbook.md`
for deployment, backups, and `/health` monitoring.

## Out of scope (deliberately not built)

No trading or price prediction; no equity or share-price data; no PDF filing
parsing; no non-Solana coins; no token/DeFi positions; no market-cap data; no
accusation surface; no user accounts or multi-tenancy; no UI beyond the
generated report page; no onchain writes of any kind; no alerts. An LLM never
sets a verdict, score, threshold, or rule outcome.

## Disclaimers

FOOTING compares arithmetic in public filings with Coingecko's published
transaction history and, where a public address is disclosed, public Solana
account balances. It reports differences. It does not allege wrongdoing and
is not investment advice. FOOTING is an independent hackathon project and is
not affiliated with Coingecko.

This output reports arithmetic only and makes no statement about intent.
Verdicts cite the filing rows behind them; a verdict nobody can trace to a
filing is a bug.

## Pattern reuse

The reconciliation pattern (immutable ledger, deterministic rules, replayable
verdicts) is reused from prior projects `chaperone`, `kintsugi`, and
`gatekeep`; no code reused — every line in this repo was written for FOOTING.

## Links

- Repository: https://github.com/techafreshh/footing
- Live report / video: operator gates (public URL, DNS, and the 90-second
  video showing one entity that reconciles and one whose balances do not
  chain are produced at submission time, not in this repo).
