---
type: project
created: 2026-12-06
status: ready-to-build
tags: [coingecko, long-tail-hackathon, footing, treasury-reconciliation, build-brief]
---

# FOOTING: Build Brief (Coingecko Long Tail Hackathon)

**For:** a coding agent or factory loop, via a PRD derived from this brief. New standalone repo
`techafreshh/footing`. This brief is the source of truth for what to build and why; the long-form
design is `docs/superpowers/specs/2026-12-06-solana-treasury-reconciliation-design.md` in the
second-brain vault. Do not reuse code from `chaperone`, `kintsugi`, or `gatekeep` — the pattern is
reusable, the code is not, and prior work must be disclosed in the README as pattern-only.

**Product:** FOOTING — a reconciliation engine for corporate crypto treasuries. Coingecko already
publishes, for every tracked company, a transaction history where each row is a claim with the
filing attached: date, `source_url`, `holding_net_change`, `transaction_value_usd`,
`holding_balance`, `average_entry_value_usd`. FOOTING recomputes that ledger independently and
returns a verdict that cites its evidence and replays byte-identically. For a Solana treasury it
checks the disclosed holding a second time against the chain. When there is no disclosure trail to
check, the verdict is `unverifiable` — never `clean`. The refusal is the product.

**Competition:** Coingecko **Long Tail** hackathon on Superteam Earn. Build window **1–15 Dec
2026**, results **22 Dec 2026**. Repo public before submissions close. Primary track **AI Agents
with Coingecko Data**; secondary **Analytics, Data & Media** if multi-track entry is permitted.
Five winners per track, 25 across the hackathon, judged by Coingecko — which means the API use has
to be load-bearing, not decorative.

**Success =** a judge opens the live URL, sees a ledger that has been accumulating verdicts for
several days, picks a company, and can check every number themselves against the filing text and
the chain. Plus a 90-second video showing one entity reconcile and one whose balances do not chain.

## 0. Why this

Everyone reads Coingecko's treasury *summary*, which is one number per company. Almost nobody reads
the *transaction history*, which is the evidence trail, because it requires an Analyst plan and
sits four levels down in the docs. The interesting product is not "who holds the most SOL." It is
"does the disclosed number survive being recomputed."

FOOTING fits the hackathon's own thesis: Coingecko indexes 21,000+ coins and 51M+ onchain tokens,
and the long tail is unusable without trust primitives. This is a trust primitive over their own
treasury dataset, which no other submission will be building.

The Solana leg is what could not be done on most assets: SOL treasury holdings sit in enumerable
staking accounts, so the claim can be checked against the chain as well as against the filing. That
is the one sentence that justifies this being a Solana project rather than a finance project.

## 1. What the data actually is

Confirmed from the Coingecko Pro API reference (`docs.coingecko.com/reference/...`):

- `GET /entities/list` — company and government entities, with entity IDs. Paged with `per_page=250` until a short page (up to `ENTITIES_MAX_PAGES`); `coin_ids` is never sent on this endpoint and holder filtering is client-side only via the unique case-insensitive name match in `enumerate.ts` (`enumerateListings` / `resolveRows`).
- `GET /{entity}/public_treasury/{coin_id}` — holdings for every company or government holding one
  coin. `entity` is `companies` or `governments`; `per_page` up to 250. Returns per company:
  `total_holdings`, `total_entry_value_usd`, `total_current_value_usd`,
  `percentage_of_total_supply`, plus `name`, `symbol`, `country`.
- `GET /public_treasury/{entity_id}/transaction_history` — the core dataset. Per transaction:
  `date` (unix), `source_url` (the filing PDF), `coin_id`, `type` (`buy` | `sell`),
  `holding_net_change`, `transaction_value_usd`, `holding_balance`, `average_entry_value_usd`.
  Data from **August 2020** onward. **Page > 1 requires the Analyst plan or above.**
  `per_page` default 100, valid 1–250. Sortable by date, net change, value, average cost.
- `GET /{entity}/public_treasury/{entity_id}/chart` — historical holdings chart by entity and coin.
- Coin price on a given date: `GET /coins/{id}/history?date=dd-mm-yyyy` for a single day, or
  `GET /coins/{id}/market_chart/range` for a window. Use `history` for the price-plausibility rule.

**Unverified, and must be checked before anything is built:** whether the Analyst plan actually
covers all four treasury endpoints plus coin history, and what the rate limit is. The API docs list
only "Demo plan: 100 calls/min" and do not state Analyst limits. Assume nothing: probe each endpoint
once with the key and record the result.

**Also unknown:** the cache/update frequency of the treasury endpoints (the docs field is blank).
Therefore the watcher must never assume freshness. It records what it fetched and when, and the
freshness rule compares against the snapshot's own capture time.

## 2. The claim discipline (non-negotiable)

This is the part a reviewer will attack if it is wrong, and the part that makes the product worth
anything.

1. **The verdict comes from deterministic rules. Never from a model.** An LLM may write the prose
   sentence shown next to a verdict. It may never set the verdict, a score, a threshold, or a rule
   outcome. No exceptions, no "the model judges the edge case."
2. **Insufficient input is not a fired rule.** A rule fires only when the data needed to evaluate it
   is present *and* the recomputation disagrees. Missing input downgrades the verdict; it never
   manufactures a finding. With history starting August 2020, an unknown opening balance is the
   common case, not the exceptional one.
3. **Every verdict cites its evidence.** Rule outcomes reference the specific transaction rows, and
   those rows carry `source_url`. A verdict nobody can trace to a filing is a bug.
4. **Never allege fraud or wrongdoing, in code, copy, README or video.** The product reports
   arithmetic results. "Balances do not chain" is a finding. "They lied" is not permitted language.
5. **A truncated or partial fetch can never reconcile.** It degrades to `unverifiable`.
6. **No wall-clock field anywhere inside the verdict object.** The snapshot's `captured_at` is the
   only timestamp. This is what makes replay byte-identical.

## 3. Rules

Each rule is independently testable against a fixture. Implement as pure functions over a snapshot.

| ID | Rule | Fires when | Not applicable when |
|---|---|---|---|
| **R1** | Balance chain | For consecutive transactions of one coin, `holding_balance[n-1] + holding_net_change[n] != holding_balance[n]`, beyond integer rounding tolerance | Fewer than 2 transactions |
| **R2** | Price plausibility | `transaction_value_usd / abs(holding_net_change)` deviates from the coin's price on that date by more than the configured band | `holding_net_change` is 0, or no price is available for that date |
| **R3** | Cost basis | Recomputed cumulative average entry differs from the claimed `average_entry_value_usd` | The trail does not open at a known zero opening balance |
| **R4** | Coverage | The entity appears in the holdings endpoint for a coin but returns no transaction history | Applies always; this rule *is* the unverifiable case |
| **R5** | Chain agreement | Disclosed holding differs from the sum of the entity's onchain balances at its allowlisted address, beyond tolerance | No allowlisted address, or no disclosure at or before capture time |

**R5 scope, deliberately thin.** Read the native SOL balance at the allowlisted address, plus any
named stake account whose withdraw authority is that address. Compare against the most recent
disclosed holding at or before `captured_at`. Do **not** run `getProgramAccounts` scans across the
stake program: they are expensive, frequently disabled on public RPC, and would fail laps for
reasons unrelated to the product. An address we cannot find is `unavailable`, not a pass.

**Verdict precedence**, evaluated top to bottom, first match wins:

1. `truncated == true`, or zero transactions → **`unverifiable`**
2. any rule outcome is `fire` → **`anomalous`** (name each fired rule)
3. R1 not applicable → **`unverifiable`** (cannot chain what cannot be chained)
4. last disclosure older than the freshness window → **`stale`**
5. otherwise → **`reconciled`**

Thresholds live in config, not in code: rounding tolerance (R1), price band (R2), cost-basis
tolerance (R3), chain tolerance (R5), freshness window. Start conservative, record the chosen
values, and print them in `/health` so a judge can see the bar being applied.

## 4. Verdict contract

```json
{
  "entity": { "id": "strategy", "name": "Strategy", "coin": "solana", "type": "company" },
  "verdict": "anomalous",
  "rules": [
    { "id": "R1", "result": "pass" },
    { "id": "R2", "result": "fire", "detail": { "row": 4, "implied_usd": 41200, "market_usd": 187.4 } },
    { "id": "R3", "result": "not_applicable", "reason": "trail does not open at a known balance" },
    { "id": "R4", "result": "pass" },
    { "id": "R5", "result": "unavailable", "reason": "no published treasury address" }
  ],
  "evidence": [
    { "date": 1778457600000, "type": "buy", "holding_net_change": 535,
      "holding_balance": 818869, "transaction_value_usd": 42981900,
      "source_url": "https://.../form-8-k_05-11-2026.pdf" }
  ],
  "counts": { "transactions": 34, "coins": 1, "truncated": false },
  "snapshot": { "hash": "sha256:...", "captured_at": "2026-12-09T14:22:05Z" }
}
```

`result` is one of `pass`, `fire`, `not_applicable`, `unavailable`. `GET /verdict/{hash}` recomputes
from the stored snapshot and must return a byte-identical object. Test this with a fixture: same
hash, two calls, diff empty.

## 5. Architecture

- **Runtime:** TypeScript on Node, one service. Fastify or Hono. `env.mode: host` in the factory —
  no Docker, no Rust, no toolchain beyond Node.
- **Store:** one SQLite file. Tables: `entities`, `snapshots` (hash, captured_at, raw inputs),
  `verdicts` (entity, hash, verdict, rules JSON), `runs`.
- **Coingecko client:** the official TypeScript SDK or plain `fetch` against
  `pro-api.coingecko.com/api/v3` with the `x-cg-pro-api-key` header. `per_page=250`. Retry on 429
  with backoff; on repeated failure, record the run as partial and degrade affected verdicts.
- **Solana client:** `@solana/web3.js`, read-only, one configured RPC endpoint. No wallet, no keys,
  no writes.
- **Watcher:** separate entrypoint, systemd timer, off by default in tests. Each pass: for every
  tracked entity, fetch holdings + transaction history, fetch the price series once per coin, read
  the chain where applicable, store the snapshot, run the rules, write the verdict. Idempotent —
  re-running must not duplicate rows.
- **Surfaces:**
  - HTTP: `GET /entities`, `GET /verdict/{entity}`, `GET /verdict/{hash}`, `GET /report`, `GET /health`.
  - CLI: `footing entities`, `footing verdict <entity>`, `footing replay <hash>`, `footing report`.
  - MCP: one tool `check_treasury(entity)` returning the verdict object, shipped as **streamable
    HTTP** so a remote judge can call it without installing anything. stdio is available locally
    but is not the judged path.
- **Report page:** server-rendered from the ledger. Leads with the two denominators, not with a
  chart: "X of Y tracked entities are unverifiable, where Y is N of M listed entities." Then the
  entity table with verdict badges. Then the rules and their configured thresholds. No dark-mode
  dashboard theatre; this should read like a filing, not a trading terminal.

## 6. Testing, fixture-first

The factory's probes run against a locally started server and must never touch the live API. A
network-dependent test is a flaky test and a burned lap.

**Recorded fixtures, committed to the repo**, cover at minimum: a clean balance chain; a broken
chain; a value that misses the price band; a cost basis that does not recompute; an entity with zero
transactions; an entity whose chain read is unavailable; a trail long enough to be truncated.

The holdout scenario must include: a malformed entity ID returns 400 (not 500); an unknown entity
returns 404; an entity with no history returns `unverifiable` and never `reconciled`; replaying a
hash twice returns identical bytes; `/health` reports the configured thresholds.

Fixtures are recorded **once** by the operator with the Analyst key and committed. If the builder
cannot record them, it must stop and report rather than invent them — invented fixtures test the
builder's own assumptions, and the first live watcher pass will disagree with them.

## 7. Judging artifacts

- Public repo, public URL, 90-second video. The URL matters because a judge can call the API
  directly, which is the only honest way to demo a product whose claim is "verify it yourself."
- The watcher must be running from the day fixtures land. "It has been reconciling since 9 December"
  is evidence a screen recording cannot fake.
- The video: 90 seconds, three beats — an entity that reconciles, an entity whose balances do not
  chain with the filing linked on screen, and the unverifiable count on the report page. No music,
  no intro.
- README: what it does, the two denominators, how to run it against fixtures, what is deliberately
  out of scope, and a one-line disclosure of pattern reuse from prior projects.

## 8. Non-goals and anti-goals

**Non-goals:** no trading or price prediction; no equity or share-price data (the treasury-value vs
market-cap comparison needs equity prices Coingecko does not carry); no accusation surface; no user
accounts or multi-tenancy; no UI beyond the generated report page; no onchain writes of any kind.

**Anti-goals — any of these means the build failed even if it runs:**

- A dashboard of green ticks with nothing to say. If everything reconciles, the product has no
  reason to exist and judges will see it in ten seconds.
- An LLM anywhere in the verdict path.
- A verdict that cannot replay.
- A chain check that fails open.
- A headline statistic whose denominator is unstated.
- Inflated `anomalous` counts caused by treating missing data as disagreement.

## 9. Operator checklist (not issues — do not slice these)

These need the human, and must not become backlog items:

1. Register for Long Tail, claim the Analyst API key.
2. Probe each required endpoint once with the key; confirm entitlement and rate limit. Record results.
3. Record the fixtures and commit them. **Nothing downstream can start until this exists.**
4. Decide which entities to track, and build the treasury-address allowlist from publicly disclosed
   addresses (or confirm the list is empty).
5. Deploy: VPS, systemd timer for the watcher, DNS, secrets in the service environment only.
6. Record the video, submit, and confirm whether multi-track entry is allowed.

## 10. Open questions the builder must not guess at

- If any treasury endpoint is not covered by the Analyst plan, **stop and report**. Do not substitute
  scraping, and do not silently reduce scope.
- If `transaction_history` returns more rows than page 1 can reach, record `truncated: true` and
  degrade to `unverifiable`. Do not reconcile from a partial trail.
- If no Solana treasury entity publishes a treasury address, R5 ships anyway and every entity records
  `unavailable`. That outcome is a finding — "0 of N publish a treasury address" — not a reason to
  delete the rule.

## 11. Definition of done

1. `GET /verdict/{entity}` returns a verdict built from a committed fixture, with every rule outcome
   and evidence row cited.
2. `GET /verdict/{hash}` replays byte-identically, proven by a scenario probe.
3. The report page leads with both denominators and the configured thresholds are visible.
4. The watcher has run unattended for at least 48 hours against the live API and `runs` shows it.
5. `check_treasury` answers over streamable HTTP from a machine that is not the server.
6. The 90-second video exists, and every number in it came from the running service.
