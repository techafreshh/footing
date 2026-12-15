# FOOTING

FOOTING is a reconciliation ledger for Solana corporate treasuries. Coingecko
already publishes, for tracked companies, a transaction history where each row
is a claim with the filing attached. FOOTING recomputes that ledger
independently and returns a deterministic verdict that cites its evidence and
replays byte-identically. Where a public treasury address is disclosed, the
disclosed holding is checked a second time against the Solana chain.

When there is no disclosure trail to check, the verdict is `unverifiable` —
never clean. The refusal is the product.

## Status — live run, 2026-12-15 (read this first)

Live at **https://footing.techa.pro** — the web ledger at `/`, the machine-readable
report at `/report.json`.

One watcher pass (captured `2026-12-15T14:56:08Z`) enumerated all 24 Solana
treasury entities Coingecko lists, resolved every one to an entity ID
(**0 unresolved**), and stored one snapshot and verdict per entity:

| Verdict | Count | Entities |
|---|---|---|
| `reconciled` | 1 | Remixpoint |
| `anomalous` | 9 | BitGo Holdings, DeFi Development Corp., Forward Industries, Galaxy Digital Holdings Ltd, SOL Strategies, SkyAI Inc (formerly Sharps Technology), Torrent Capital, Upexi, WIZE Inc (formerly Mobcast Holdings Inc.) |
| `unverifiable` | 14 | 13 missing price/value · 4 cannot chain (fewer than two transactions) |
| `stale` | 0 | |

- **R1 (balance chain) fires on 4 entities**: defi-dev, forward-industries,
  sol-strategies, upexi. Forward Industries' break is 2026-06-30: prior
  7,013,536 + net 508,618 = 7,522,154 expected, 7,552,698 reported,
  diff **+30,544**.
- **R2 (price plausibility) fires on 6**; **R3 (cost basis) on 8**; R4, R5 never fire.
- **0 of 24 publish a treasury address** (`config/treasury-addresses.json` is
  empty), so R5 records `unavailable` for every entity. That outcome is a
  finding, not a reason to delete the rule.
- `unverifiable` is a first-class outcome, never a clean pass: 13 entities have
  rows with no usable transaction value or price (Coingecko returns `0` as the
  missing sentinel), and 4 disclose fewer than two transactions so the balance
  chain cannot be tested at all.

### What the committed fixtures still show

The recordings under `fixtures/recorded/2026-12-07/` were captured before two
fixes (#33, #34). Replayed offline they resolve 8 of 24 listed entities and give
4 `anomalous` / 4 `unverifiable` — the recorded `entities/list` is a single
100-row page and the recorded history carried rows for every coin an entity
held. Both are fixed in the client and rules: the live watcher pages
`entities/list` (`per_page=250` until a short page) and filters history to
`coin_id = solana`. The fixtures were not re-recorded; the live run above is the
current truth.

No fixture is synthesized for `clean-chain`, `zero-history`, or
`truncated-trail`; ephemeral synthetic probes (`acceptance-clean`,
`acceptance-empty`, `acceptance-truncated`, `acceptance-xss`) exist only inside
the throwaway acceptance database and are labelled synthetic wherever they
appear.

## Headline numbers

The report page leads with two denominators, never a bare count:

- **X of N** tracked Solana treasury entities are unverifiable,
- where **N** tracked entities are **N of M** entities listed by Coingecko,
- **M − N** listed entities could not be resolved to a disclosure trail,
- **Z of N** tracked entities publish a treasury address that can be checked
  onchain (today 0).

Live, 2026-12-15: **14 of 24** tracked are unverifiable, where 24 tracked is
**24 of 24** listed (0 unresolved), and **0 of 24** publish a treasury address.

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
| `GET /report` | Server-rendered ledger page (this repo). On the live deployment `/report` redirects to `/`. |
| `GET /` | Live web ledger (deployed instance): denominators, entity table, replay, health. |
| `GET /report.json` | Machine-readable report (deployed instance): denominators, thresholds, verdict counts, per-entity verdicts, why-unverifiable breakdown. |
| `POST /mcp` | Streamable HTTP JSON-RPC with the `check_treasury` tool. |

Error shapes are stable: `400 invalid_entity_id`, `404 unknown_entity`,
`400 invalid_hash`, `404 unknown_hash`, `500 replay_mismatch`, each as
`{error:{code,message}}`. A malformed id returns 400, never 500.

Example (live, 2026-12-15 — the one reconciled entity and one anomalous):

```sh
curl https://footing.techa.pro/verdict/remixpoint | head -c 300
# {"counts":{"coins":1,"transactions":2,"truncated":false},
#  "entity":{"coin":"solana","id":"remixpoint","name":"Remixpoint",...},
#  "verdict":"reconciled",...}

curl https://footing.techa.pro/verdict/forward-industries | head -c 300
# {"counts":{"coins":1,"transactions":10,"truncated":false},
#  "entity":{"coin":"solana","id":"forward-industries","name":"Forward Industries",...},
#  "rules":[{"id":"R1","result":"fire",...}],"verdict":"anomalous",...}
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

The watcher runs every 6 hours (`watcher.interval_hours: 6`): the Compose
`watcher` loop on the live deployment, or `deploy/footing-watch.timer` on the
bare-metal path. See `docs/runbook.md` for deployment, backups, and `/health`
monitoring.

## Out of scope (deliberately not built)

No trading or price prediction; no equity or share-price data; no PDF filing
parsing; no non-Solana coins; no token/DeFi positions; no market-cap data; no
accusation surface; no user accounts or multi-tenancy; no UI beyond the
read-only web ledger and its JSON report; no onchain writes of any kind; no
alerts. An LLM never sets a verdict, score, threshold, or rule outcome.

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
- Live ledger: https://footing.techa.pro
- JSON report: https://footing.techa.pro/report.json
- MCP endpoint: https://footing.techa.pro/mcp (`check_treasury`)
- Demo video: https://youtu.be/GdFbRDJw0_w
- Submitted to the Coingecko **Long Tail** hackathon (1–15 Dec 2026): AI Agents track and Analytics, Data & Media track
