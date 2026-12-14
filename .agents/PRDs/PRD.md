# FOOTING — Product Requirements Document

| Field | Value |
|---|---|
| Product | FOOTING |
| Repo | `techafreshh/footing` (public before submissions close) |
| Document date | 2026-12-06 |
| Status | Ready to build — Phase 0 probe and fixture gate outstanding |
| Source of truth | `footing-brief.md` (this PRD adds decisions and precision; the brief wins on intent) |
| Hackathon | Coingecko **Long Tail** on Superteam Earn, 1–15 Dec 2026, results 22 Dec 2026 |
| Tracks | Primary: **AI Agents with Coingecko Data**. Secondary: **Analytics, Data & Media** if multi-track entry is permitted |
| MVP scope | All Coingecko-listed **Solana** treasury entities, companies and governments |
| Primary consumer of this document | A coding agent or factory loop building the repo; secondarily the human operator |

---

## 1. Executive Summary

FOOTING is a reconciliation engine for corporate crypto treasuries. Coingecko already publishes, for every tracked company and government holding a coin, a transaction history where each row is a disclosure claim with the filing attached: date, `source_url`, `holding_net_change`, `transaction_value_usd`, `holding_balance`, `average_entry_value_usd`. Almost nobody reads that trail, because it requires an Analyst plan and sits four levels down in the documentation. Everyone reads the one-number treasury summary.

FOOTING reads the trail. It independently recomputes the ledger and returns a verdict that cites the specific rows and filings behind it. Every verdict is computed by deterministic rules from an immutable snapshot, so `/verdict/{hash}` replays byte-identically. For a Solana treasury with a publicly disclosed address, FOOTING reads the chain a second time: native SOL plus any named stake account whose withdraw authority is that address, compared against the most recent disclosed holding. When there is no disclosure trail, the verdict is `unverifiable`, never `clean`. **The refusal is the product.**

The MVP is deliberately one asset and one denominator. It tracks every Solana entity Coingecko lists, companies and governments, and reports honestly how many of those entities can be checked at all. It is not a dashboard of green ticks. The Coingecko Pro API is load-bearing: every verdict is computed from the transaction-history rows, not from the summary number. Without that dataset there is no product. It is a filing-style report and an API whose claim is "verify it yourself": each number links to the filing, the chain read links to an explorer, and the verdict never changes on replay.

**MVP goal:** by 15 December 2026, a judge can open the live URL, pick a Solana treasury entity, check every number against the linked filing and the chain, and call `GET /verdict/{hash}` twice to get identical bytes. The watcher has accumulated at least 48 hours of unattended runs, and the 90-second video uses only numbers produced by the running service.

---

## 2. Mission

### 2.1 Mission statement

Make disclosed treasury numbers checkable rather than trusted. Recompute the claim; cite the evidence; refuse to bless what cannot be checked.

### 2.2 Core principles

1. **Recompute, do not repeat.** The product's output is an independent calculation over the published rows, never a restatement of Coingecko's summary.
2. **Refusal over a false clean.** Missing input downgrades a verdict. It never manufactures a finding and never becomes a pass.
3. **Deterministic rules, never a model.** The verdict, rule outcomes, thresholds, and scores are computed by pure functions. No LLM is in the verdict path, and the MVP has no LLM dependency at all.
4. **Evidence or it did not happen.** Every fired rule cites row indices that carry `source_url`. A verdict nobody can trace to a filing is a bug.
5. **Fail closed.** A partial fetch, a failed chain read, or an unverifiable stake account cannot reconcile. A chain check that cannot run is reported `unavailable`, never `pass`.
6. **State the denominator.** Any headline count is printed as `X of Y`, with Y defined in the same sentence and M (the listed universe) visible.

---

## 3. Target Users

### 3.1 Primary: the hackathon judge

Technical, skeptical, time-constrained, and evaluating whether the Coingecko API is load-bearing. They will open the live URL, scan the headline, pick one company, and try to falsify a number. They may call the API or the MCP tool directly.

Needs:
- A report that leads with a real finding, not a wall of green.
- Filing links next to every cited row.
- A replay endpoint that proves the verdict is not hand-written.
- A clear statement of what FOOTING does and does not claim.

### 3.2 Secondary: the treasury analyst or researcher

Tracks corporate Solana treasuries and wants a fast, citable answer to "does this disclosed ledger recompute?"

Needs:
- Verdicts by entity and by snapshot hash.
- A CLI that works from a checkout without a browser.
- Machine-readable evidence rows, not screenshots.
- A visible freshness window so an old disclosure is not mistaken for a current one.

### 3.3 Secondary: the agent developer

Builds an agent that answers treasury questions and wants a trust primitive rather than a scraped number.

Needs:
- One MCP tool, `check_treasury(entity)`, over streamable HTTP.
- A stable JSON verdict with machine-readable reason codes.
- No installation and no API key to call the public endpoint.

### 3.4 Operator: the person running the service

The human on the hackathon checklist. Records fixtures with the Analyst key, maintains the treasury-address allowlist, deploys the service, runs the watcher, records the video.

Needs:
- A fixture recorder and a fixture catalogue that make tests offline and repeatable.
- `/health` with thresholds, last-run status, and denominators.
- A systemd unit and timer, secrets only in the service environment.
- A runbook that says what to do when the API probe fails or a fixture scenario is missing.

---

## 4. MVP Scope

### 4.1 In scope

**Data and tracking**
- [ ] Enumerate every Solana treasury entity from `GET /companies/public_treasury/solana` and `GET /governments/public_treasury/solana`, `per_page=250`, paginated if needed.
- [ ] Resolve each listing to a Coingecko `entity_id` via the holdings response if present, otherwise via paged unfiltered `GET /entities/list` with `per_page=250` until a short page (`coin_ids` is never sent; holder filtering is client-side only via the unique case-insensitive name match); unresolved listings are reported, never guessed.
- [ ] Track all resolvable Solana entities by default. Operator include/exclude lists are supported and must record a reason.
- [ ] Fetch the full transaction history per entity, paginated with `per_page=250`; page 2+ is expected to work on Analyst and is verified by the probe.
- [ ] Fetch the Coingecko daily SOL price for each distinct transaction date and cache it by `(coin_id, date)`.
- [ ] Read native SOL and named stake accounts at allowlisted treasury addresses.

**Rules and verdicts**
- [ ] R1 balance chain, R2 price plausibility, R3 cost basis, R4 coverage, R5 chain agreement, each as a pure function over a snapshot.
- [ ] Verdict precedence with explicit degradation semantics; `unverifiable` whenever the input cannot support the claim.
- [ ] Evidence rows for every fired rule, including `source_url`, plus boundary evidence for applicable passing rules.
- [ ] Thresholds live in config, are frozen into each snapshot, and are printed by `/health`.

**Persistence and replay**
- [ ] One SQLite file with `entities`, `snapshots`, `verdicts`, `runs`, and a `prices` cache.
- [ ] Canonical JSON and SHA-256 snapshot hashing; `/verdict/{hash}` recomputes from the stored snapshot and asserts byte equality with the stored verdict.
- [ ] No wall-clock field inside the verdict object; `snapshot.captured_at` is the only timestamp.

**Surfaces**
- [ ] HTTP: `GET /entities`, `GET /verdict/{entity}`, `GET /verdict/{hash}`, `GET /report`, `GET /health`.
- [ ] CLI: `footing entities`, `footing verdict <entity>`, `footing replay <hash>`, `footing report`, plus operator command `footing watch --once`.
- [ ] MCP: one tool `check_treasury(entity)` over streamable HTTP at `/mcp`; stdio available locally but not the judged path.
- [ ] Server-rendered report page leading with both denominators, entity verdict table, per-entity evidence, thresholds, and the non-accusation disclaimer.

**Operations and artifacts**
- [ ] Fixture recorder run once by the operator with the Analyst key; committed raw recordings under `fixtures/recorded/`.
- [ ] Scenario fixtures covering clean, broken chain, price-band miss, cost-basis miss, zero history, chain unavailable, truncated trail, and stale.
- [ ] Fully offline test suite with a network guard; no test touches the live API or RPC.
- [ ] systemd service and timer, deployment runbook, README, public URL, 90-second video.
- [ ] Watcher running unattended for at least 48 hours before submission.

### 4.2 Out of scope

- [ ] Coins other than `solana`; other chains; governments/companies holding non-SOL assets.
- [ ] Equity prices, share counts, market-cap comparisons, or any valuation judgment.
- [ ] Trading, price prediction, portfolio advice, or signals.
- [ ] Parsing or OCR of filing PDFs. The filing is linked, not re-read; the recomputation is over Coingecko's published rows.
- [ ] User accounts, authentication, multi-tenancy, saved views, or write APIs.
- [ ] Any onchain write, wallet, key, or transaction signing.
- [ ] `getProgramAccounts` scans of the stake program, or any discovery of stake accounts not named in the allowlist.
- [ ] A general dashboard or charting UI beyond the single generated report page.
- [ ] LLM-generated verdicts, scores, thresholds, or rule outcomes. Templated prose only.
- [ ] Alerting, webhooks, public API keys, and historical backfill before Coingecko's August 2020 data boundary.
- [ ] Docker, Rust, or any toolchain beyond Node on the host.

### 4.3 Non-goals and anti-goals

**Non-goals** are in 4.2. **Anti-goals mean the build failed even if it runs:**

- A dashboard of green ticks with nothing to say. If everything reconciles, the product has no reason to exist and judges will see it in ten seconds.
- An LLM anywhere in the verdict path.
- A verdict that cannot replay.
- A chain check that fails open.
- A headline statistic whose denominator is unstated.
- Inflated `anomalous` counts caused by treating missing data as disagreement.
- Code reused from `chaperone`, `kintsugi`, or `gatekeep`. The pattern is reusable; the code is not. The README discloses pattern-only reuse.
- Any language that alleges fraud or wrongdoing, in code, copy, report, README, or video.

---

## 5. User Stories

### US-1 — Judge verifies a reconciled entity

As a hackathon judge, I want to pick a Solana treasury company and see that its published transaction ledger recomputes, so that I can judge whether the reconciliation is real.

**Example:** The report shows "DeFi Development Corp — reconciled". I open the row, see 34 transactions, R1 pass over 33 consecutive links, R2 pass over 30 priced rows, R3 not applicable because the trail does not open at a known zero balance, R4 pass, R5 pass against the allowlisted address. Every cited row links to the filing. The snapshot hash and capture time are visible.

**Acceptance:** `GET /verdict/{entity}` returns `verdict: "reconciled"` for a seeded clean fixture; every fired or applicable rule has a result and every evidence row has `source_url`.

### US-2 — Judge inspects an anomalous entity and opens the filing

As a hackathon judge, I want to see exactly where a disclosed ledger stops chaining and open the filing for that row, so that I can check the arithmetic myself.

**Example:** The report shows "Anomalous — R1 fired at row 12: previous balance 818,334 + net change 535 = 818,869, but the next disclosed balance is 818,334." The evidence row links to the 8-K PDF. The copy says "balances do not chain", not "they lied."

**Acceptance:** For a broken-chain fixture, `verdict: "anomalous"`, R1 `result: "fire"`, detail includes the break rows, and the corresponding evidence rows carry the fixture's `source_url`.

### US-3 — Judge sees the unverifiable denominator

As a hackathon judge, I want the report to lead with how many tracked entities cannot be checked, so that I can see the refusal is the product rather than an edge case.

**Example:** The first sentence reads: "3 of 11 tracked Solana treasury entities are unverifiable, where 11 is 11 of 14 entities listed by Coingecko." Below it: "4 of 11 publish a treasury address that can be checked onchain." A breakdown says two have no transaction history and one could not chain.

**Acceptance:** The report renders both denominators from seeded data, with X, Y, N, and M all computed from the database, not hardcoded.

### US-4 — Skeptic replays a verdict by hash

As a skeptic, I want to replay a verdict from its snapshot hash and receive byte-identical output, so that I know the verdict is computed rather than curated.

**Example:** I call `GET /verdict/sha256:ab12...` twice. Both bodies have the same SHA-256. I run `footing replay sha256:ab12...` from a checkout and get the same bytes.

**Acceptance:** Two HTTP calls produce identical response bodies; the CLI replay matches the HTTP body; a committed replay test enforces this in CI.

### US-5 — Analyst asks for an entity verdict from the CLI

As a treasury analyst, I want a single command that prints the latest verdict and evidence for an entity, so that I can cite it without opening a browser.

**Example:** `footing verdict defi-development-corp` prints the canonical verdict JSON. `footing entities` prints the tracked universe and latest verdicts. `footing report` prints the headline denominators and entity table as text.

**Acceptance:** All CLI commands run against the local SQLite file without a running HTTP server; exit code 3 for unknown entities; `--json` is available where a table is the default.

### US-6 — Agent calls the MCP tool

As an agent developer, I want to call one MCP tool over streamable HTTP and receive the verdict object, so that my agent can cite a trust primitive instead of a scraped number.

**Example:** I add `https://footing.example.com/mcp` to my MCP client, call `check_treasury({ "entity": "defi-development-corp" })`, and receive the same verdict JSON as the HTTP API, including rule outcomes and evidence.

**Acceptance:** The MCP endpoint completes initialize, tools/list, and tools/call against a remote-shaped HTTP request; unknown entities return `isError: true`, not a thrown transport error.

### US-7 — Operator records fixtures once and tests offline

As the operator, I want to record live API responses once with the Analyst key and commit them, so that every later test and probe runs without network access or secrets.

**Example:** I run `npm run fixtures:record -- --plan fixtures/record-plan.json`, review the manifest and redaction, commit `fixtures/recorded/2026-12-07/`, then run `npm test` with the network disabled. The fixture catalogue reports which required scenarios exist and which are missing. If one is missing, the build stops and reports rather than inventing data.

**Acceptance:** The recorder writes raw response bodies plus a manifest with URLs, statuses, and body hashes; no secret is written; tests fail if `fetch` is called outside the fixture transport.

### US-8 — Operator monitors the watcher

As the operator, I want to see the last run, its status, thresholds, and per-entity freshness, so that I can tell a judge the watcher has been running and know when a fetch is degrading verdicts.

**Example:** `/health` reports `status: "ok"`, the configured thresholds, the tracked/listed denominators, the last run start/finish/status, and whether any entity is stale due to repeated fetch failures. systemd `footing-watch.timer` fires every six hours; `runs` shows a continuous history.

**Acceptance:** A seeded partial run produces `/health` `status: "degraded"` and names the affected entity count; a clean run returns `ok`; no secret appears in the response or logs.

### Technical user story — Factory loop builds from the slice backlog

As the coding agent running a factory loop, I want each slice to have a single objective, explicit dependencies, and runnable acceptance, so that a lap either passes or reports a precise blocker.

**Acceptance:** Every slice in §13.3 maps to files, commands, and a probe; no slice depends on live network access; Phase 0 blockers are explicit.

---

## 6. Claim Discipline and Verdict Semantics

This section is normative. If implementation and this section disagree, this section wins.

### 6.1 Non-negotiable rules

1. **Verdicts come from deterministic rules, never a model.** Rules are pure functions of a snapshot. No network, no clock, no randomness, no environment reads inside the rule path. An LLM may never set a verdict, score, threshold, or rule outcome. The MVP ships with no LLM dependency.
2. **Insufficient input is not a fired rule.** A rule fires only when the data needed to evaluate it is present and the recomputation disagrees. Missing input yields `unavailable` or `not_applicable` and downgrades the overall verdict. It never creates a finding.
3. **Every verdict cites its evidence.** Fired rules reference row indices; evidence rows carry `source_url`. Passing rules cite boundary rows where meaningful. A verdict with a fired rule and no evidence rows fails acceptance.
4. **Never allege fraud or wrongdoing.** The product reports arithmetic. "Balances do not chain" is a finding. "They lied" is forbidden. This applies to code, templates, README, report, MCP tool description, and video script.
5. **A truncated or partial fetch never reconciles.** It degrades to `unverifiable`, even if a rule already fired on the fetched portion. The fired rule remains visible as a signal, not as a verdict.
6. **No wall-clock field inside the verdict object.** `snapshot.captured_at` is the only timestamp. Rules receive it; they never call `Date.now()`. This is what makes replay byte-identical.

### 6.2 Result taxonomy

Each rule returns exactly one of:

| Result | Meaning | Effect on verdict |
|---|---|---|
| `pass` | The rule was computable and the recomputation agrees within tolerance. | None |
| `fire` | The rule was computable and the recomputation disagrees. | `anomalous`, unless higher precedence applies |
| `not_applicable` | The rule is not meaningful for this snapshot by design (e.g. fewer than two transactions, zero net change, no claimed average, no disclosure before capture). | Depends on rule and precedence; R1 n/a forces `unverifiable` |
| `unavailable` | The rule should apply, but required input is missing or a required external read failed. | Degrades to `unverifiable` for R1, R2, R3, R4, and for R5 when an address is configured but the read failed |

`unavailable` is not a pass. `not_applicable` is not a pass either; it is an explicit statement that the check could not be meaningfully performed. The report renders both distinctly.

### 6.3 Verdict precedence and degradation

Evaluate top to bottom; first match wins. Rule results are computed first, then the verdict is classified.

```ts
type Verdict = "reconciled" | "anomalous" | "stale" | "unverifiable";

function classify(snapshot, rules): Verdict {
  // 1. Nothing to chain or an incomplete trail.
  if (snapshot.truncated || snapshot.transactions.length === 0) return "unverifiable";

  // 2. A computable rule disagrees.
  if (rules.some(r => r.result === "fire")) return "anomalous";

  // 3. Cannot chain what cannot be chained.
  if (rules.R1.result === "not_applicable") return "unverifiable";

  // 4. Fail closed when a required input was missing.
  if (rules.R1.result === "unavailable") return "unverifiable";
  if (rules.R2.result === "unavailable") return "unverifiable";
  if (rules.R3.result === "unavailable") return "unverifiable";
  if (rules.R4.result === "unavailable") return "unverifiable";
  if (rules.R5.result === "unavailable" && rules.R5.reason !== "no_published_address") {
    return "unverifiable";
  }

  // 5. No disagreement, but the newest disclosure is outside the window.
  if (ageDays(snapshot.captured_at, lastDisclosureDate(snapshot)) > freshnessDays(snapshot)) {
    return "stale";
  }

  return "reconciled";
}
```

**Interpretation notes, deliberately recorded:**

- Step 4 extends the brief's step 3 by treating a *missing required input* the same as an inability to chain. This is the "fail closed" reading of claim discipline #2 and anti-goal "a chain check that fails open." It does not change the brief's stated order: fire still beats a missing-input downgrade.
- R5 `unavailable` with reason `no_published_address` is **not** degrading. It is a coverage finding: no address was published, so no chain check exists to fail. This is required for the product to have any `reconciled` entities, because most Solana treasury entities are expected to publish no address. If no entity publishes an address, the finding is "0 of N publish a treasury address", not a reason to delete R5.
- R5 `unavailable` because an address is allowlisted but the RPC read failed or a named stake account's withdraw authority could not be verified **is** degrading. It is a configured check that failed closed.
- R3 `not_applicable` (unknown opening balance) is the common case and does **not** degrade. It is explicitly allowed by the brief and must not make every entity unverifiable.
- R2 `not_applicable` only when every transaction has zero net change. Missing prices are `unavailable`, not `not_applicable`, because the rule should have applied and the input was missing. This is a deliberate split of the brief's combined "not applicable" cell into the taxonomy's two failure modes.
- `stale` is reachable only when no rule fired and no required input was missing. A stale ledger with a fired rule is `anomalous`.

### 6.4 Language rules

**Approved:** reconciled, anomalous, stale, unverifiable, "balances do not chain", "does not recompute", "no disclosure trail", "the filing is the claim; the chain is the second check", "unverifiable, not clean", "arithmetic difference", "reported difference", "within tolerance", "outside the configured band".

**Forbidden:** fraud, fraudulent, lied, lie, lying, misappropriated, embezzled, stole, stolen, scam, fake, forged, manipulated, manipulation, wrongdoing, guilty, crime, criminal, cover-up, "proves fraud", "hides", "cooked the books". Do not describe a difference as intentional. Do not call an entity dishonest.

**Required disclaimer on the report and README:**

> FOOTING compares arithmetic in public filings with Coingecko's published transaction history and, where a public address is disclosed, public Solana account balances. It reports differences. It does not allege wrongdoing and is not investment advice. FOOTING is an independent hackathon project and is not affiliated with Coingecko.

Templates are deterministic constants. No model writes or rewrites them at runtime. A unit test scans the copy constants for forbidden terms.

---

## 7. Core Architecture & Patterns

### 7.1 System shape

One TypeScript service on Node, one SQLite file, one read-only Solana RPC endpoint, one Coingecko Pro API key. Three entrypoints share the same domain code:

- `src/index.ts` — HTTP server (JSON API, report page, MCP streamable HTTP).
- `src/cli.ts` — operator and analyst CLI, including `watch --once`.
- `src/mcp/stdio.ts` — local stdio MCP server, not the judged path.

```
Coingecko Pro API ──┐
                    ├──> ingest ──> snapshot (canonical JSON, sha256) ──> SQLite
Solana RPC ─────────┘                                      │
                                                           ├──> rules R1–R5 (pure)
                                                           ├──> verdict (deterministic)
                                                           └──> HTTP / CLI / MCP / report
```

The watcher is a separate process from the server. The server never calls Coingecko or Solana; every read is served from SQLite. The only recomputation in the read path is `/verdict/{hash}`, which reads the stored snapshot and reruns the pure rules.

### 7.2 Data flow

1. **Enumerate listings.** Fetch companies and governments holding `solana`; resolve entity IDs; upsert `entities`; record the listed universe.
2. **Fetch disclosure trail.** For each tracked entity, fetch holdings and every transaction-history page up to the configured cap. Mark `truncated` if any required page or request is missing.
3. **Fetch prices.** For each distinct UTC transaction date, read the price from the `prices` cache or call `/coins/solana/history`. Missing price rows make R2 unavailable for the affected rows.
4. **Read the chain.** For an allowlisted entity, call `getBalance` and `getAccountInfo` for named stake accounts at finalized commitment. Verify stake account owner and withdraw authority. Any unverifiable configured read makes R5 unavailable and the verdict fail closed.
5. **Build the snapshot.** Normalize signed deltas and timestamp units, but preserve the raw values and the fetch metadata. Attach the frozen `rule_config`, `engine_version`, and `captured_at`.
6. **Hash and persist.** Canonical-serialize the snapshot, SHA-256 it, insert if absent, and store it immutably.
7. **Compute rules and verdict.** Run R1–R5 as pure functions, assemble evidence, classify the verdict, canonical-serialize, and store the verdict for listing/report queries.
8. **Serve.** `/verdict/{entity}` and the report read stored verdicts. `/verdict/{hash}` recomputes from the snapshot and asserts byte equality.

### 7.3 Directory structure

```
footing/
├── package.json
├── package-lock.json
├── tsconfig.json
├── tsconfig.build.json
├── vitest.config.ts
├── eslint.config.js
├── .env.example
├── .gitignore
├── LICENSE
├── README.md
├── config/
│   ├── footing.config.json
│   └── treasury-addresses.json
├── fixtures/
│   ├── record-plan.json
│   ├── manifest.json
│   ├── recorded/                 # operator-recorded raw responses, committed
│   │   └── 2026-12-07/
│   ├── scenarios/                # derived from recordings; executable specs
│   │   ├── clean-chain.json
│   │   ├── broken-chain.json
│   │   ├── price-band.json
│   │   ├── cost-basis.json
│   │   ├── zero-history.json
│   │   ├── chain-unavailable.json
│   │   ├── truncated-trail.json
│   │   └── stale.json
│   └── synthetic/                # unit-test-only, clearly labeled, never in probes
├── docs/
│   └── api-probe.md              # Phase 0 probe results, key redacted
├── src/
│   ├── index.ts
│   ├── cli.ts
│   ├── watcher.ts
│   ├── version.ts                # ENGINE_VERSION
│   ├── config.ts                 # zod schema, load, validate, redact
│   ├── logger.ts
│   ├── clock.ts                  # injectable now() for tests
│   ├── db/
│   │   ├── schema.sql
│   │   ├── database.ts
│   │   └── repository.ts
│   ├── domain/
│   │   ├── types.ts
│   │   ├── canonical.ts          # canonical JSON + sha256
│   │   ├── verdict.ts            # assembly + precedence
│   │   ├── evidence.ts
│   │   └── copy.ts               # deterministic reason-code -> sentence templates
│   ├── rules/
│   │   ├── r1-balance-chain.ts
│   │   ├── r2-price-plausibility.ts
│   │   ├── r3-cost-basis.ts
│   │   ├── r4-coverage.ts
│   │   ├── r5-chain-agreement.ts
│   │   └── index.ts
│   ├── clients/
│   │   ├── coingecko.ts          # fetch, retry, rate limit, redaction
│   │   ├── solana.ts             # getBalance, getAccountInfo, stake parse
│   │   └── fixture-transport.ts  # test double; no network
│   ├── ingest/
│   │   ├── enumerate.ts
│   │   ├── snapshot.ts
│   │   ├── prices.ts
│   │   └── normalize.ts
│   ├── http/
│   │   ├── app.ts
│   │   ├── routes.ts
│   │   ├── errors.ts
│   │   └── report.ts             # server-rendered HTML
│   ├── mcp/
│   │   ├── server.ts             # shared MCP server + check_treasury
│   │   └── stdio.ts
│   └── services/
│       ├── verdict-service.ts
│       ├── entity-service.ts
│       └── health-service.ts
├── scripts/
│   ├── probe-api.ts
│   ├── record-fixtures.ts
│   ├── catalog-fixtures.ts
│   ├── seed-fixture-db.ts
│   └── acceptance.sh
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── replay/
│   └── fixtures.ts
└── deploy/
    ├── footing.service
    ├── footing-watch.service
    ├── footing-watch.timer
    └── Caddyfile.example
```

### 7.4 Invariants

| ID | Invariant | Enforced by |
|---|---|---|
| I1 | The verdict is a pure function of the snapshot plus frozen rule config. | Code layout + no-clock/no-network test |
| I2 | No wall-clock or random value inside the verdict object. | Static test scanning `src/rules` and `src/domain/verdict.ts`; replay test |
| I3 | The snapshot hash covers every input that can change the verdict: entity, captured_at, holdings, transactions, prices, chain read, truncation, rule config, schema version, engine version. | Hash test with field-mutation cases |
| I4 | A stored snapshot is immutable. Re-running does not mutate it. | Repository API has no update path for `inputs_json` |
| I5 | A partial fetch never reconciles. | Precedence test; truncated fixture |
| I6 | Missing input never fires a rule. | Rule tests for `unavailable`/`not_applicable` |
| I7 | The read path never calls Coingecko or Solana. | Dependency injection; network guard test |
| I8 | No onchain writes, no wallet, no keys. | Solana client exposes only read methods |
| I9 | Every fired rule cites at least one evidence row with `source_url`. | Verdict assembly test |
| I10 | Report headline denominators are computed, never hardcoded. | Report integration test with two seeds |
| I11 | Verdict-affecting engine code is frozen before the first live snapshot; post-freeze changes must replay every stored snapshot byte-identically. | Full replay test over all live snapshots before any engine deploy |

### 7.5 Snapshot and hash model

The snapshot is the complete, normalized input record needed to recompute a verdict. It is stored as canonical JSON in `snapshots.inputs_json` and hashed as `sha256(canonicalJson(snapshot))`.

```ts
type Snapshot = {
  schema_version: 1;
  engine_version: string;            // e.g. "1.0.0", frozen into the hash
  entity: {
    id: string;
    name: string;
    coin: "solana";
    type: "company" | "government";
    symbol: string | null;
    country: string | null;
  };
  captured_at: string;               // ISO-8601 UTC, seconds precision: YYYY-MM-DDTHH:mm:ssZ
  truncated: boolean;
  fetch: {
    holdings_url: string;
    history_pages: Array<{ page: number; per_page: number; count: number; status: number }>;
    history_complete: boolean;
    price_requests: Array<{ date: string; status: "cached" | "fetched" | "failed" }>;
    chain_configured: boolean;
    errors: Array<{ scope: "holdings" | "history" | "prices" | "chain"; code: string }>;
  };
  holdings: {
    total_holdings: number;
    total_entry_value_usd: number | null;
    total_current_value_usd: number | null;
    percentage_of_total_supply: number | null;
    raw: Record<string, unknown>;    // the holdings row as returned, extra fields preserved
  } | null;
  transactions: Array<{
    seq: number;                     // stable order after ascending date sort
    date: number;                    // raw value as returned by Coingecko
    date_unix: number;               // normalized to seconds
    source_url: string;
    coin_id: string;
    type: "buy" | "sell";
    holding_net_change: number;      // raw
    signed_delta: number;            // normalized signed delta used by R1/R2/R3
    transaction_value_usd: number | null;
    holding_balance: number | null;
    average_entry_value_usd: number | null;
    raw: Record<string, unknown>;    // the row as returned, extra fields preserved
  }>;
  prices: Record<string, {           // key: YYYY-MM-DD in UTC
    usd: number | null;
    error: string | null;
  }>;
  chain: {
    status: "ok" | "no_address" | "error";
    address: string | null;
    native_lamports: string | null;  // decimal string, BigInt-safe
    stake_accounts: Array<{
      address: string;
      owner: string | null;
      withdraw_authority: string | null;
      lamports: string | null;
      included: boolean;
      reason: string | null;
    }>;
    total_lamports: string | null;
    commitment: "finalized";
    slot: number | null;
    reason: string | null;
  };
  rule_config: {
    r1_balance_tolerance: number;
    r2_price_band: number;
    r3_cost_basis_tolerance: number;
    r3_cost_basis_floor_usd: number;
    r5_chain_tolerance_sol: number;
    freshness_days: number;
  };
};
```

**Canonical JSON rules:**

- UTF-8, object keys sorted by Unicode code unit, arrays in their defined order, no insignificant whitespace.
- Numbers must be finite; `-0` normalizes to `0`; `undefined`, functions, and symbols are rejected.
- Strings are JSON-escaped normally; no locale-dependent formatting.
- Computed values placed in a verdict (`implied_usd`, deviations, differences) are rounded deterministically before insertion: USD to 2 decimals, SOL to 9 decimals, ratios to 4 decimals. Comparisons use unrounded values.
- The hash string is `sha256:` plus 64 lowercase hex characters.

`ENGINE_VERSION` is a semantic constant independent of the package version. Bump it only when verdict output can change; the hash then differs for new snapshots, and old snapshots remain tied to the engine that produced them. It is not a release marker.

`truncated` is true when a required input is incomplete: holdings, history, a price needed by a nonzero-delta row, or a configured chain read. An unused price failure or a `no_address` outcome is not truncation.

**Replay rule:** `/verdict/{hash}` loads `inputs_json`, reruns the pure rule engine with the snapshot's frozen `rule_config` and `engine_version`, canonical-serializes the result, and compares it byte-for-byte with the stored `verdicts.verdict_json`. If they differ, the route returns `500 replay_mismatch` and logs the hash. It never silently serves the stored verdict as if it had recomputed. This makes a code change that alters verdict semantics visible instead of corrupting replay.

**Engine freeze:** the verdict engine must be frozen before the first production snapshot. After that, any change to rule semantics must first replay every stored snapshot byte-identically; if it cannot, do not deploy it. Config and allowlist changes are safe because they are frozen per snapshot and only affect new snapshots. This is why the watcher can start before every surface is polished, but not before the rule engine is final.

**Idempotency:** `snapshots.hash` is the primary key. Re-processing the same `(captured_at, inputs, config, engine)` is a no-op upsert. A later watcher pass with a new `captured_at` legitimately creates a new observation; that is not duplication, because freshness is measured against `captured_at`. Idempotency acceptance uses a frozen clock and fixture transport.

### 7.6 SQLite schema

One file, WAL mode, foreign keys on, a five-second busy timeout. The repository exposes inserts and reads for snapshots and verdicts, never updates. `schema.sql` is applied at startup; migrations are additive and recorded in `PRAGMA user_version`.

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE entities (
  entity_key TEXT PRIMARY KEY,          -- entity_id, or listing:<sha1(name|type)> when unresolved
  entity_id TEXT UNIQUE,                -- Coingecko entity ID; NULL when unresolved
  name TEXT NOT NULL,
  symbol TEXT,
  country TEXT,
  type TEXT NOT NULL CHECK (type IN ('company','government')),
  coin TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  tracked INTEGER NOT NULL DEFAULT 0 CHECK (tracked IN (0,1)),
  resolution TEXT NOT NULL CHECK (resolution IN ('id','name','unresolved')),
  resolution_note TEXT,
  first_seen_run INTEGER NOT NULL,
  last_seen_run INTEGER NOT NULL
);

CREATE TABLE snapshots (
  hash TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL REFERENCES entities(entity_id),
  coin TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  truncated INTEGER NOT NULL CHECK (truncated IN (0,1)),
  engine_version TEXT NOT NULL,
  inputs_json TEXT NOT NULL,            -- canonical snapshot JSON
  rule_config_json TEXT NOT NULL,       -- frozen thresholds used by this snapshot
  created_at TEXT NOT NULL              -- operational only; never in the verdict
);

CREATE TABLE verdicts (
  snapshot_hash TEXT PRIMARY KEY REFERENCES snapshots(hash),
  entity_id TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('reconciled','anomalous','stale','unverifiable')),
  rules_json TEXT NOT NULL,             -- canonical rules array, for queries
  verdict_json TEXT NOT NULL,           -- full canonical verdict object
  captured_at TEXT NOT NULL
);

CREATE TABLE runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','ok','partial','failed')),
  entities_total INTEGER NOT NULL DEFAULT 0,
  entities_ok INTEGER NOT NULL DEFAULT 0,
  entities_partial INTEGER NOT NULL DEFAULT 0,
  errors_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE prices (
  coin_id TEXT NOT NULL,
  date TEXT NOT NULL,                   -- YYYY-MM-DD in UTC
  price_usd REAL NOT NULL,
  raw_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (coin_id, date)
);

CREATE INDEX idx_snapshots_entity_captured ON snapshots(entity_id, captured_at DESC);
CREATE INDEX idx_verdicts_entity_captured ON verdicts(entity_id, captured_at DESC);
```

- `rules_json` exists because the brief names it and because the report can query rule outcomes without parsing the full object. It is derived from the same canonical computation as `verdict_json`; a test keeps them consistent.
- `snapshots.rule_config_json` duplicates the config embedded in `inputs_json` so an operator can audit the applied thresholds without parsing the whole snapshot. A test asserts equality.
- `entity_key` for an unresolved listing is deterministic: `listing:` plus SHA-1 of normalized `name|type`. It counts toward M, never N, and never receives a verdict.
- No table stores a wallet, key, or signed transaction. The database is the entire durable state.

---

## 8. Tools/Features

### 8.1 Enumeration and tracking

- Fetch `GET /companies/public_treasury/solana?per_page=250` and the governments equivalent. Paginate while a full page is returned, up to `ingest.max_pages`.
- Each listing row becomes an `entities` row with `type`, `name`, `symbol`, `country`, `coin`, `active`, and a resolution status.
- **Entity ID resolution order:**
  1. If the holdings row contains an `entity_id`, use it.
  2. Else match against paged unfiltered `GET /entities/list` (`per_page=250` until a short page, `coin_ids` never sent) by normalized name. Exact case-insensitive match required and must be unique.
  3. Else store the listing as `resolution: "unresolved"`, `tracked: 0`. It counts toward M, not N, and appears in the report's data-quality note. Never guess.
- Operator config may include or exclude entity IDs. Every exclusion requires a `reason` string and is shown in `/health` and the report methodology. Default: track every resolvable entity.
- Entities no longer returned by the listings are marked `active = 0`; their snapshots and hash pages remain readable.

**Denominators:**
- **M** = unique active listing rows from the latest complete enumeration across companies and governments.
- **N** = tracked entities: resolved, active, not excluded.
- **Y** = N (the tracked denominator).
- **X** = tracked entities whose latest verdict is `unverifiable`.
- **Z** = tracked entities with a valid allowlisted treasury address.

If enumeration is incomplete, the report must not present M as exact. It shows "M is incomplete: N of an unknown larger universe" with a warning; `/health` reports `degraded`. Never print a clean denominator from a partial listing fetch.

### 8.2 R1 — Balance chain

**Purpose:** the disclosed cumulative balance must equal the previous disclosed balance plus the signed net change.

**Applies:** at least two transactions and all required balance fields present.

**Tolerance:** `r1_balance_tolerance`, in coin units (SOL), default `0.5`. It exists to absorb integer rounding, not to hide breaks.

**Algorithm:**

```
if transactions.length < 2 -> not_applicable(reason: fewer_than_two_transactions)

breaks = []
unevaluable = []
for i in 1..n-1:
  if transactions[i-1].holding_balance is null
     or transactions[i].signed_delta is null
     or transactions[i].holding_balance is null:
    unevaluable.push(i)
    continue
  expected = transactions[i-1].holding_balance + transactions[i].signed_delta
  actual   = transactions[i].holding_balance
  diff     = actual - expected
  if abs(diff) > tolerance:
    breaks.push({ row: i, previous_row: i-1, expected, actual, difference: diff })

if breaks.length > 0 -> fire(reason: balance_chain_break, detail: { breaks, breaks_count, breaks_truncated, rows_unevaluable: unevaluable.length })
if unevaluable.length > 0 -> unavailable(reason: balance_input_missing, detail: { rows_unevaluable: unevaluable.length })
else -> pass(detail: { rows_checked: n-1 })
```

**Missing fields:** a pair with a missing balance or delta is skipped and counted, not treated as a break. A computable break elsewhere still fires: a missing row must not hide a real disagreement. If no break is found and any pair was unevaluable, the rule is `unavailable`.

**Evidence:** every break row and its previous row, plus the first and last row for a pass.

**Detail:** at most 20 breaks in `detail.breaks`; `breaks_count` is the true count and `breaks_truncated` says whether the list was capped.

**Not a finding:** a trail whose first row cannot be checked against an opening balance. R1 starts at the second row; R3 handles the opening-balance question.

### 8.3 R2 — Price plausibility

**Purpose:** the implied unit price of each transaction must be near the market price on the filing date.

```
if transactions.length === 0 -> not_applicable(reason: no_transactions)
rows = transactions where signed_delta != 0
if rows.length === 0 -> not_applicable(reason: no_nonzero_net_changes)

evaluated = 0; unevaluable = []
breaches = []
for each row:
  price = prices[utcDate(row.date_unix)]?.usd
  if price is null or price <= 0 -> unevaluable.push(row); continue
  if row.transaction_value_usd is null or <= 0 -> unevaluable.push(row); continue
  implied = row.transaction_value_usd / abs(row.signed_delta)
  deviation = abs(implied - price) / price
  evaluated += 1
  if deviation > r2_price_band:
    breaches.push({ row: row.seq, implied_usd: round2(implied), market_usd: round2(price), deviation: round4(deviation) })

if breaches.length > 0 -> fire(reason: price_band_exceeded, detail: { breaches, breaches_count, breaches_truncated, rows_unevaluable: unevaluable.length })
if unevaluable.length > 0 -> unavailable(reason: price_or_value_missing, detail: { rows_evaluated: evaluated, rows_unevaluable: unevaluable.length })
else -> pass(detail: { rows_evaluated: evaluated })
```

- **Price source:** `GET /coins/solana/history?date=dd-mm-yyyy&localization=false`, path `market_data.current_price.usd`, for the UTC date of `date_unix`. This is Coingecko's daily historical reference price, not a volume-weighted or intraday price.
- **Band:** `r2_price_band`, default `0.25` (25% relative deviation). Wide enough to absorb filing price timing and rounding; narrow enough to catch a unit or decimal error.
- **Zero or null values:** `transaction_value_usd` null or `<= 0` makes the row unevaluable, not a fire. An acquisition with no cash value is not a price claim.
- **Missing prices:** if any non-zero row lacks a price or value, the rule is `unavailable`, even if other rows passed. It never returns `pass` with unchecked rows.
- **Detail:** at most 20 breaches; the count is true, the list is capped.

### 8.4 R3 — Cost basis

**Purpose:** recompute the weighted-average entry value from the disclosed transactions and compare it with the claimed `average_entry_value_usd`.

**Applicability:** only when the trail opens at a known zero opening balance:

```
opening = transactions[0].holding_balance - transactions[0].signed_delta
applicable = transactions[0].holding_balance != null && abs(opening) <= r1_balance_tolerance
```

If not applicable, return `not_applicable(reason: unknown_opening_balance)`. With history starting in August 2020, this is the common case and must not degrade the verdict.

**Recomputation:**

```
units = 0
cost = 0
cost_known = true
rows_compared = 0
breaches = []

for each row in ascending order:
  if row.signed_delta > 0:
    if row.transaction_value_usd is null or <= 0:
      cost_known = false
    else:
      units += row.signed_delta
      cost += row.transaction_value_usd
  else if row.signed_delta < 0:
    if units + row.signed_delta < 0:
      cost_known = false
    else:
      avg = units > 0 ? cost / units : 0
      units += row.signed_delta
      cost -= avg * abs(row.signed_delta)
      if units == 0: cost = 0        // position closed; average entry is undefined
  recomputed = units > 0 ? cost / units : 0

  // Compare only while a position exists. An average entry is undefined at zero units.
  if cost_known and units > 0 and row.average_entry_value_usd != null:
    claimed = row.average_entry_value_usd
    diff = abs(recomputed - claimed)
    allowed = max(r3_cost_basis_tolerance * abs(claimed), r3_cost_basis_floor_usd)
    rows_compared += 1
    if diff > allowed:
      breaches.push({ row: row.seq, claimed_usd: round2(claimed), recomputed_usd: round2(recomputed), difference_usd: round2(diff), relative: round4(diff / max(abs(claimed), 0.01)) })

if no row has average_entry_value_usd -> not_applicable(reason: no_claimed_average_entry)
if breaches.length > 0 -> fire(reason: cost_basis_mismatch, detail: { breaches, breaches_count, breaches_truncated })
if !cost_known -> unavailable(reason: cost_input_missing)
else -> pass(detail: { rows_compared, max_deviation_usd, max_deviation_ratio })
```

**Zero positions:** when a sell closes the position, the average entry is undefined and is not compared on that row. This avoids a false finding against a claimed average that the dataset retains after a full exit. A later buy reopens the position and cost basis starts fresh from its disclosed value.

- **Method:** weighted-average cost. Buys add units and disclosed transaction value to cost. Sells reduce units and remove `average * units sold` from cost, leaving the average unchanged.
- **Tolerance:** `r3_cost_basis_tolerance` relative, default `0.01` (1%), with an absolute floor `r3_cost_basis_floor_usd`, default `0.01`.
- **Missing buy value:** if a buy lacks a usable `transaction_value_usd` before any comparison can be completed, R3 is `unavailable`, not a pass. A sell does not need a value for the average.
- **Sells exceeding units:** inconsistent state; return `unavailable(reason: sell_exceeds_units)`, not a fire.
- **No claimed values:** `not_applicable`, because there is nothing to compare.

### 8.5 R4 — Coverage

**Purpose:** an entity that appears in the holdings endpoint with a disclosed balance but publishes no transaction history cannot be reconciled.

```
if history_status == "error" -> unavailable(reason: history_fetch_failed)
if transactions.length === 0 -> fire(reason: no_transaction_history)
else -> pass(detail: { transactions: n })
```

- R4's `fire` is a **coverage finding**, not an anomaly. The verdict precedence puts zero transactions first, so the verdict is `unverifiable`, never `anomalous`. The report's "why unverifiable" breakdown labels it "no disclosure trail."
- A 404 from the history endpoint is mapped to `empty` only if the probe confirms that is the documented no-history response; otherwise it is an error and `unavailable`. Probe this before building.
- R4 applies always. It is the rule that makes the unverifiable case explicit.

### 8.6 R5 — Chain agreement

**Purpose:** for an entity with a publicly disclosed treasury address, compare the disclosed holding with what the chain holds.

**Scope, deliberately thin:**

- Read the native SOL balance at the allowlisted address.
- Read each *named* stake account in the allowlist and include it only if its owner is the Stake Program and its withdraw authority is the allowlisted address.
- Do not run `getProgramAccounts`. Do not discover accounts. Do not inspect token accounts, DeFi positions, or wrapped SOL.
- Commitment: `finalized`.

```
if chain.status == "no_address" -> unavailable(reason: no_published_address)
if chain.status == "error"     -> unavailable(reason: chain_read_failed)
if holdings is null            -> unavailable(reason: no_disclosed_holding)

latest = last transaction with date_unix <= captured_at_unix
if none -> not_applicable(reason: no_disclosure_before_capture)
if latest.holding_balance is null -> unavailable(reason: holding_balance_missing)

disclosed_lamports = decimalToLamports(latest.holding_balance)
onchain_lamports   = BigInt(chain.total_lamports)
difference         = onchain_lamports - disclosed_lamports
tolerance          = BigInt(round(r5_chain_tolerance_sol * 1e9))

if abs(difference) > tolerance -> fire(reason: chain_disagreement)
else -> pass(detail: { address, disclosure_row, disclosed_sol, onchain_sol, difference_sol, tolerance_sol, slot })
```

- **Latest row:** select the newest transaction at or before capture, regardless of whether its balance is present. If that row's `holding_balance` is null, R5 is `unavailable`; do not silently compare an older row.

- **Comparison basis:** the most recent disclosed `holding_balance` at or before `captured_at`, converted to lamports with `BigInt`. Balances are never compared as floating-point SOL.
- **Tolerance:** `r5_chain_tolerance_sol`, default `1.0` SOL. Rationale: disclosures are commonly rounded to whole SOL and stake accounts carry rent-exempt reserves. Per-entity override is allowed in config; the effective value is frozen into the snapshot and printed in `/health`.
- **Fail closed:** if any configured address or named stake account cannot be read, parsed, or authority-verified, R5 is `unavailable` and the verdict degrades to `unverifiable`. Never sum a partial set and call it a match.
- **No address:** `unavailable(reason: no_published_address)`, non-degrading. This is a coverage finding; the report prints "Z of N publish a treasury address."
- **Address source:** the allowlist entry includes the public disclosure URL that establishes the address. The report links it. Do not invent or infer addresses.
- **Stake parsing:** parse the stake account state layout directly from the account data (state enum, meta, authorized staker/withdrawer). Verify the owner is `Stake11111111111111111111111111111111111111`. Test the parser against a recorded account fixture from the allowlist; if the layout cannot be verified, fail closed.

### 8.7 Thresholds and configuration

All rule thresholds live in `config/footing.config.json`, are validated by zod at startup, and are frozen into each snapshot. Changing a threshold affects only new snapshots. `/health` prints the effective values.

| Key | Default | Unit | Rule | Rationale |
|---|---|---|---|---|
| `r1_balance_tolerance` | `0.5` | SOL units | R1 | Absorbs integer rounding in published balances; a real break is normally much larger |
| `r2_price_band` | `0.25` | relative ratio | R2 | Filing timing and rounding fit inside 25%; unit/decimal errors exceed it |
| `r3_cost_basis_tolerance` | `0.01` | relative ratio | R3 | Claimed averages are rounded; 1% is a conservative comparison band |
| `r3_cost_basis_floor_usd` | `0.01` | USD | R3 | Prevents a near-zero claimed average from producing a divide-by-zero comparison |
| `r5_chain_tolerance_sol` | `1.0` | SOL | R5 | Whole-SOL disclosure rounding plus rent-exempt reserves; per-entity override supported |
| `freshness_days` | `120` | days | verdict | Quarterly disclosure cadence plus a grace period; measured against `captured_at` |

Operational limits, also printed where relevant:

| Key | Default | Meaning |
|---|---|---|
| `ingest.per_page` | `250` | Maximum Coingecko page size |
| `ingest.max_pages` | `10` | Per-entity history page cap; exceeding it sets `truncated` |
| `ingest.max_price_lookups_per_run` | `250` | Budget for uncached price dates; exhaustion makes affected R2 rows unavailable |
| `coingecko.min_interval_ms` | `250` | Minimum spacing between API calls |
| `coingecko.max_attempts` | `5` | Retry attempts for 429, 5xx, network errors |
| `watcher.interval_hours` | `6` | Documented schedule; systemd owns the actual timer |
| `chain.commitment` | `finalized` | Solana read commitment |

**Threshold discipline:** choose conservative defaults, record the values, and print them. Never tune a threshold to manufacture an `anomalous` result or to suppress one. If live data forces a change, record the reason in the commit message and the report methodology; old snapshots keep their frozen values.

### 8.8 Watcher

Separate entrypoint: `footing watch --once`, called by a systemd timer. Off by default in tests and during `npm test`.

**Pass sequence:**

1. Insert a `runs` row with `status = running`, `started_at`, and the enumeration intent.
2. Enumerate listings and resolve entity IDs. If enumeration fails, mark the run `failed`; do not fabricate a universe.
3. Upsert entities, active flags, and resolution status.
4. For each tracked entity:
   - Fetch holdings and all history pages with retry/backoff.
   - Determine `truncated` from missing pages, HTTP failures, or the page cap.
   - Fetch/refresh prices for distinct dates, respecting the per-run budget.
   - Read the chain if an address is configured.
   - Set `captured_at` to the UTC time immediately after the last successful fetch, seconds precision.
   - Build the snapshot, compute its hash, upsert if absent, run the rules, store the verdict.
   - On any required fetch failure, still write a snapshot with `truncated: true` and the fetch errors; the verdict is `unverifiable`. A price failure for a date that no nonzero-delta row needs is recorded in `fetch.errors` but does not set `truncated`.
5. Update the run with counts and `status`: `ok`, `partial`, or `failed`.
6. Log a structured summary: run id, entities total/ok/partial, API calls, price cache hits, duration, redacted endpoint hosts.

**Retry and rate limits:**

- Retry on 429, 5xx, 408, and network errors. Do not retry 4xx except 408.
- Respect `Retry-After` when present; otherwise exponential backoff with jitter, capped at 30 seconds, max 5 attempts.
- Sequential requests with `min_interval_ms`; no unbounded concurrency.
- 15-second per-request timeout via `AbortSignal`.
- On repeated failure, record the run as partial and degrade the affected verdicts to `unverifiable`.
- The price cache prevents repeated calls for the same `(coin, date)`. A date within the current UTC day may be refreshed on a later run; historical dates are stable and cached permanently.

**Idempotency:** same snapshot hash = no duplicate snapshot or verdict. `runs` always records the pass. A crash mid-entity leaves the run `running`; the next pass re-fetches and upserts. Add a startup check that marks runs older than two intervals as `failed` with `stale_run`.

### 8.9 HTTP surfaces

Details in §11. Summary:

| Route | Purpose |
|---|---|
| `GET /entities` | Tracked universe with latest verdict summary |
| `GET /verdict/{entity}` | Latest stored verdict for an entity |
| `GET /verdict/{hash}` | Recompute from stored snapshot; byte-identical replay |
| `GET /report` | Server-rendered HTML report |
| `GET /health` | Thresholds, denominators, last run, engine version |
| `POST /mcp` | MCP streamable HTTP endpoint |

The server never calls external APIs. Routes are read-only. `/verdict/{hash}` is the only route that recomputes, and it does so from SQLite only.

### 8.10 CLI

| Command | Behavior |
|---|---|
| `footing entities [--json]` | List active tracked entities with latest verdict, snapshot hash, capture time. Table by default. |
| `footing verdict <entity>` | Latest stored verdict for the entity, canonical JSON. |
| `footing replay <hash>` | Recompute from the stored snapshot and print canonical JSON. Byte-equal to the HTTP replay body. |
| `footing report` | Print the headline denominators, verdict counts, and entity table as text. |
| `footing watch --once` | Run one watcher pass. Operator command; requires the API key. |
| `footing health` | Print the same JSON as `GET /health`. |

- CLI opens the SQLite file directly; it does not require the HTTP server.
- `--json` is available for `footing entities` and `footing report`; `verdict` and `replay` always emit canonical JSON.
- Exit codes: `0` success, `2` usage/validation error, `3` entity/hash not found, `4` data or replay mismatch.
- Errors go to stderr; JSON output goes to stdout and is canonical.
- The CLI never prints the API key or the full RPC URL.

### 8.11 MCP

One tool, **`check_treasury`**, shipped over streamable HTTP at `/mcp`. stdio is available via `npm run mcp:stdio` for local use but is not the judged path.

**Tool contract:**

```json
{
  "name": "check_treasury",
  "description": "Return the deterministic reconciliation verdict for a tracked Solana treasury entity. Verdicts cite the filing rows behind them and replay byte-identically. 'unverifiable' means the published trail cannot support a reconciliation; it is never a clean result.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "entity": {
        "type": "string",
        "description": "Entity ID from GET /entities, e.g. 'defi-development-corp'."
      }
    },
    "required": ["entity"],
    "additionalProperties": false
  }
}
```

- Output: the same verdict object as `GET /verdict/{entity}`, as text content plus `structuredContent`.
- Unknown or malformed entity: a tool result with `isError: true` and a short text message. Do not throw a transport error.
- The MCP server is read-only, stateless per request, and requires no authentication. It calls the local verdict service, not Coingecko.
- `initialize`, `tools/list`, and `tools/call` must work over a plain HTTP POST from a remote machine; add an integration test using the MCP client SDK against a local server.

### 8.12 Report page

Server-rendered HTML from SQLite. No client-side JavaScript, no external assets, no charts. It should read like a filing, not a trading terminal.

**Structure, in order:**

1. **Masthead:** FOOTING; "A reconciliation ledger for Solana corporate treasuries"; latest capture time; links to the repo and JSON API; a print stylesheet.
2. **Headline, both denominators:**
   - "X of Y tracked Solana treasury entities are unverifiable, where Y is N of M entities listed by Coingecko."
   - "Z of N publish a treasury address that can be checked onchain." If Z is zero: "0 of N publish a treasury address; the chain check is recorded unavailable for every entity."
   - If enumeration is incomplete, a warning that M is a lower bound.
3. **Verdict counts:** reconciled, anomalous, stale, unverifiable, not yet checked. Each count links to its rows.
4. **Why unverifiable:** breakdown by reason: no disclosure trail, partial fetch, cannot chain (fewer than two transactions), missing price/value, chain read failed.
5. **Entity table:** name, type, newest disclosure date, verdict badge, fired rules, chain status, snapshot hash, evidence link. Sorted by verdict severity (anomalous, unverifiable, stale, reconciled, no verdict), then name.
6. **Per-entity detail** in native `<details>` blocks: the deterministic sentence, rule-by-rule table with thresholds, evidence table (row, date, type, net change, balance, value, average entry, implied price, filing link), chain read (address, explorer link, native + stake balances, tolerance, slot), snapshot hash and capture time.
7. **Method and thresholds:** R1–R5 in plain language, the effective threshold table, the freshness rule, the chain scope, and what is deliberately not checked.
8. **Disclaimer:** the required non-accusation and non-affiliation text from §6.4.
9. **Footer:** engine version, last run status, data attribution.

**Styling:** black on white, system serif for body, monospace for numbers, one restrained accent for `anomalous` and one for `unverifiable`. No dark mode, no gradients, no cards, no charts. Tables and footnotes.

**Safety:** every interpolation is HTML-escaped (Hono's `html` tagged template). CSP header: `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`. Entity names from the API are treated as untrusted input. A test seeds an entity name containing `<script>` and asserts it is escaped.

### 8.13 Fixture recorder and catalogue

**Recorder:** `npm run fixtures:record -- --plan fixtures/record-plan.json`, run once by the operator with the Analyst key. It writes raw response bodies and a manifest; it never generates or mutates data.

- Records: `/entities/list` (paged with `per_page=250` until a short page, `coin_ids` never sent), both holdings endpoints, every history page for every selected entity, and the SOL price for every distinct transaction date.
- Manifest per recording: URL (no key), HTTP status, response content type, response body SHA-256, recorded_at, and the recording tool version.
- Redacts all headers except content type and rate-limit metadata; never writes the API key.
- Resumable and idempotent: skips existing files unless `--force`; a partial run can be continued.
- Refuses to run if the probe gate is not recorded as passing.

**Catalogue:** `npm run fixtures:catalog` runs the rule engine over recordings and prints a matrix of entity × rule outcomes. The operator uses it to select the demo entities and confirm the required scenario coverage.

**Scenario files** are executable specs: a full snapshot (derived from a recording, with a fixed `captured_at` and frozen `rule_config`) plus an `expect` block for the verdict and each rule result. The seed script writes them to SQLite and fails if the engine does not match `expect`.

**No invented fixtures:** required scenarios must come from recordings. `fixtures/synthetic/` is allowed only for unit-test edge cases (e.g. exact tolerance boundaries) and must be labeled; acceptance probes never use it. If a required scenario is absent from the recordings, the builder stops and reports to the operator. It does not fabricate a broken chain to make the demo work.

**Truncation scenario:** derive it from a real multi-page recording by setting the recorder's page cap to 1 for that recording, or from a recorded response whose pagination reports more rows than the cap. The snapshot records `truncated: true` and the fetch metadata; no transaction rows are invented.

---

## 9. Technology Stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Node.js 24.x | Host mode; no Docker, no Rust. `engines.node: ">=24"` |
| Language | TypeScript 5.x, strict | ESM (`"type": "module"`); `strict`, `noUncheckedIndexedAccess`; build with `tsc` |
| HTTP | Hono 4.x + `@hono/node-server` | Fetch-style app; clean fit for JSON, server-rendered HTML, and MCP web-standard transport |
| Validation | zod 4.x | Config, query params, CLI args, MCP input |
| Persistence | `node:sqlite` (`DatabaseSync`) | Built into Node 24; no native module, no ORM. `PRAGMA journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000` |
| Coingecko client | `fetch` against `https://pro-api.coingecko.com/api/v3` | `x-cg-pro-api-key` header; no SDK needed; retry/backoff and redaction are ours |
| Solana client | `@solana/web3.js` 1.x | Read-only: `getBalance`, `getAccountInfo`; no wallet, no signing, no `getProgramAccounts` |
| MCP | `@modelcontextprotocol/sdk` 1.x | Streamable HTTP transport plus stdio; one tool |
| Testing | Vitest | Unit, integration, replay; fixture transport; network guard |
| Lint/format | ESLint flat config + typescript-eslint; Prettier | CI runs typecheck and lint |
| Dev runner | `tsx` | Watch mode only; production runs compiled `dist/` |
| CI | GitHub Actions | Node 24; `npm ci`, typecheck, lint, test, build, acceptance probes; no secrets |
| Deployment | systemd + Caddy | Static host; SQLite on disk; TLS reverse proxy |

**Dependency discipline:** commit `package-lock.json`; pin exact versions at scaffold time; no AI/LLM SDK, no ORM, no UI framework, no chart library, no Docker. If `node:sqlite` is unavailable in the target runtime, stop and report rather than swapping in a native build dependency.

**Package scripts:**

```json
{
  "dev": "tsx watch src/index.ts",
  "build": "tsc -p tsconfig.build.json",
  "start": "node dist/index.js",
  "typecheck": "tsc --noEmit",
  "lint": "eslint .",
  "test": "vitest run",
  "test:watch": "vitest",
  "probe": "bash scripts/acceptance.sh",
  "fixtures:record": "tsx scripts/record-fixtures.ts",
  "fixtures:catalog": "tsx scripts/catalog-fixtures.ts",
  "seed:fixtures": "tsx scripts/seed-fixture-db.ts",
  "watch:once": "tsx src/watcher.ts --once"
}
```

The published CLI binary is `footing` → `dist/cli.js`.

---

## 10. Security & Configuration

### 10.1 Trust model

- Public, read-only service. No user accounts, no authentication, no writes.
- Untrusted inputs: URL path parameters, query strings, entity names and filing URLs from Coingecko, chain account data, and fixture files. Validate and escape all of them.
- Secrets: `COINGECKO_API_KEY` and `SOLANA_RPC_URL`. They exist only in the service environment, never in the repo, fixtures, logs, responses, or report.
- The RPC URL may embed an API key in its path or query. Log only the host, never the full URL. Redact before any error message.
- The Coingecko key travels in a request header, not a URL. Never log request headers.
- The Solana client exposes read methods only. No wallet, no keypair, no transaction construction.
- SQLite is local and never served as a file.

### 10.2 Configuration

`config/footing.config.json` (committed, no secrets):

```json
{
  "coin": "solana",
  "entities": {
    "include": [],
    "exclude": []
  },
  "rules": {
    "r1_balance_tolerance": 0.5,
    "r2_price_band": 0.25,
    "r3_cost_basis_tolerance": 0.01,
    "r3_cost_basis_floor_usd": 0.01,
    "r5_chain_tolerance_sol": 1.0,
    "freshness_days": 120
  },
  "ingest": {
    "per_page": 250,
    "max_pages": 10,
    "max_price_lookups_per_run": 250
  },
  "coingecko": {
    "min_interval_ms": 250,
    "max_attempts": 5
  },
  "watcher": {
    "interval_hours": 6
  },
  "chain": {
    "commitment": "finalized",
    "allowlist": "config/treasury-addresses.json"
  }
}
```

`entities.include` is a list of entity IDs; if non-empty, only those are tracked. `entities.exclude` is a list of objects `{ "id": "...", "reason": "..." }`; a bare string is invalid. Every exclusion reason appears in the report methodology and `/health`.

`config/treasury-addresses.json` (committed, public data only):

```json
{
  "defi-development-corp": {
    "address": "11111111111111111111111111111111",
    "stake_accounts": [],
    "source_url": "https://example.com/public-disclosure-of-treasury-address",
    "note": "Address as published in the linked filing; no inference."
  }
}
```

Validation at startup: base58 pubkeys, 32-byte decode, non-empty `source_url`, no duplicate address across entities, no stake account listed under two entities. An invalid config fails fast; the service does not start with a guessed address.

### 10.3 Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `COINGECKO_API_KEY` | For watcher/recorder | — | Pro API key; never logged |
| `SOLANA_RPC_URL` | For chain reads | — | Read-only RPC endpoint; redact in logs |
| `FOOTING_DB_PATH` | No | `./data/footing.sqlite` | SQLite file |
| `FOOTING_CONFIG_PATH` | No | `./config/footing.config.json` | Config file |
| `PORT` | No | `3000` | HTTP listen port |
| `HOST` | No | `127.0.0.1` | Bind address; Caddy proxies |
| `PUBLIC_BASE_URL` | No | `http://localhost:3000` | Links in report/docs |
| `LOG_LEVEL` | No | `info` | Structured log level |
| `NODE_ENV` | No | `production` | Test guards and logging |

`.env.example` contains placeholders only. `.gitignore` includes `.env`, `data/`, `dist/`, `node_modules/`, and coverage output.

### 10.4 Deployment

- **Service:** `deploy/footing.service` runs `node dist/index.js` as a dedicated `footing` user, with `EnvironmentFile=/etc/footing/footing.env` (mode 0600), `Restart=always`, and a writable `/var/lib/footing`.
- **Watcher:** `deploy/footing-watch.service` is `Type=oneshot`; `deploy/footing-watch.timer` runs every 6 hours with `Persistent=true`. systemd prevents overlapping passes.
- **Proxy:** Caddy terminates TLS and reverse-proxies to `127.0.0.1:3000`; `deploy/Caddyfile.example` is provided. The operator supplies DNS.
- **Logs:** JSON to stdout/journald. Include run id, entity count, status, duration, and redacted hosts. Never include keys.
- **Backup:** the SQLite file can be copied while the watcher is idle, or backed up with `sqlite3 .backup` if the CLI is available. Not required for the hackathon.
- **Health:** an external uptime check on `/health` is recommended. The report and `/health` are public; the database is not.

---

## 11. API Specification

### 11.1 Conventions

- JSON is canonical: object keys sorted, no insignificant whitespace, UTF-8, `Content-Type: application/json; charset=utf-8`.
- All response fields use `snake_case`, matching the verdict contract.
- No response contains a wall-clock timestamp except where the contract explicitly includes `captured_at` (from a snapshot) or a stored run timestamp in `/health`.
- No response contains stack traces, secrets, full RPC URLs, or SQL.
- `Cache-Control: no-store` for `/verdict/{entity}`, `/entities`, `/health`, and `/report`; `/verdict/{hash}` may use `public, max-age=31536000, immutable` because its bytes are stable.
- Compression is disabled to keep replay comparisons simple and literal.

### 11.2 Common error shape

```json
{
  "error": {
    "code": "unknown_entity",
    "message": "No verdict exists for entity 'example'."
  }
}
```

| Status | Codes |
|---|---|
| 400 | `invalid_entity_id`, `invalid_hash`, `invalid_query` |
| 404 | `unknown_entity`, `unknown_hash`, `no_verdict` |
| 500 | `internal_error`, `replay_mismatch` |
| 503 | `database_unavailable` |

Entity ID validation: 1–64 characters, lowercase ASCII letters, digits, and hyphens; must start and end with an alphanumeric; no slashes, percent escapes, dots, or whitespace. Regex: `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`. A real Coingecko ID that violates this is a probe finding; adjust the adapter and document it, but keep rejecting path traversal and control characters.

Hash validation: `^sha256:[0-9a-f]{64}$`. A hash-like string with the `sha256:` prefix but invalid hex returns 400, not an entity lookup.

### 11.3 `GET /entities`

Returns the active tracked universe, sorted by name, with the latest stored verdict summary.

```json
{
  "coin": "solana",
  "denominators": {
    "tracked": 11,
    "listed": 14,
    "with_treasury_address": 4,
    "enumeration_complete": true
  },
  "entities": [
    {
      "id": "defi-development-corp",
      "name": "DeFi Development Corp",
      "type": "company",
      "symbol": "DFDV",
      "country": "US",
      "latest_verdict": "reconciled",
      "snapshot": {
        "hash": "sha256:ab12...64hex",
        "captured_at": "2026-12-09T14:22:05Z"
      }
    }
  ]
}
```

Entities with no verdict have `latest_verdict: null` and `snapshot: null`. Unresolved listings are not returned here; they appear in the report's data-quality note and in `/health` counts.

### 11.4 `GET /verdict/{entity}`

Returns the latest stored verdict for the entity. This is a read of the published verdict, not a recomputation. 404 `unknown_entity` if the ID is valid but not tracked; 404 `no_verdict` if tracked but no successful snapshot exists.

### 11.5 `GET /verdict/{hash}`

Recomputes the verdict from the stored snapshot and returns canonical JSON. It must be byte-identical on repeated calls. It compares its result with the stored `verdict_json`; on mismatch it returns 500 `replay_mismatch` and logs the hash, never the differing content to the client.

**Verdict contract, exact top-level keys:**

```json
{
  "entity": {
    "id": "example-entity",
    "name": "Example Entity",
    "coin": "solana",
    "type": "company"
  },
  "verdict": "anomalous",
  "rules": [
    { "id": "R1", "result": "pass", "detail": { "rows_checked": 33 } },
    {
      "id": "R2",
      "result": "fire",
      "reason": "price_band_exceeded",
      "detail": {
        "breaches": [
          {
            "row": 4,
            "implied_usd": 80.04,
            "market_usd": 187.4,
            "deviation": 0.5729
          }
        ],
        "breaches_count": 1,
        "breaches_truncated": false
      }
    },
    { "id": "R3", "result": "not_applicable", "reason": "unknown_opening_balance" },
    { "id": "R4", "result": "pass", "detail": { "transactions": 34 } },
    { "id": "R5", "result": "unavailable", "reason": "no_published_address" }
  ],
  "evidence": [
    {
      "row": 4,
      "date": 1778457600000,
      "type": "buy",
      "holding_net_change": 535,
      "holding_balance": 818869,
      "transaction_value_usd": 42819,
      "average_entry_value_usd": 187.4,
      "source_url": "https://example.com/form-8-k.pdf"
    }
  ],
  "counts": {
    "transactions": 34,
    "coins": 1,
    "truncated": false
  },
  "snapshot": {
    "hash": "sha256:ab12...64hex",
    "captured_at": "2026-12-09T14:22:05Z"
  }
}
```

Rules are always present in R1–R5 order. `reason` is a stable snake_case code; the report maps codes to sentences. `detail` is omitted where the rule has nothing to add. Evidence rows are deduplicated, sorted by `(date, row)`, and include every row cited by a fired rule plus boundary rows for applicable passes. `row` is the 0-based index of the transaction in the canonical ascending array (equal to the snapshot's `seq`), so a rule detail's `row` resolves directly to an evidence row.

### 11.6 `GET /report`

Returns `text/html; charset=utf-8` with the structure in §8.12. No JSON variant at this route. The CLI `footing report` provides the text summary.

### 11.7 `GET /health`

```json
{
  "status": "ok",
  "engine_version": "1.0.0",
  "database": {
    "path": "/var/lib/footing/footing.sqlite",
    "writable": true
  },
  "denominators": {
    "tracked": 11,
    "listed": 14,
    "with_treasury_address": 4,
    "enumeration_complete": true
  },
  "thresholds": {
    "r1_balance_tolerance": 0.5,
    "r2_price_band": 0.25,
    "r3_cost_basis_tolerance": 0.01,
    "r3_cost_basis_floor_usd": 0.01,
    "r5_chain_tolerance_sol": 1.0,
    "freshness_days": 120
  },
  "ingest": {
    "per_page": 250,
    "max_pages": 10,
    "max_price_lookups_per_run": 250
  },
  "last_run": {
    "id": 42,
    "started_at": "2026-12-09T14:20:00Z",
    "finished_at": "2026-12-09T14:23:11Z",
    "status": "ok",
    "entities_total": 11,
    "entities_ok": 11,
    "entities_partial": 0
  },
  "warnings": []
}
```

- `status`: `ok` when the last run is `ok` and the DB is writable; `degraded` when the last run is `partial`, enumeration is incomplete, or no run has occurred within two intervals; `error` when the DB is unavailable.
- `warnings` includes unresolved listing counts, excluded entities with reasons, and stale-run detection. Never includes secrets.
- Thresholds are the effective values used for the next snapshot, not a historical value.

### 11.8 MCP endpoint

`POST /mcp` speaks the MCP streamable HTTP transport. Behavior and tool schema are in §8.11. The endpoint is stateless per request, returns JSON responses (no long-lived SSE requirement), and requires no authentication. Add `GET /mcp` returning 405 with a short message if the transport does not support server-initiated streams in stateless mode; the judged path is `POST`.

---

## 12. Success Criteria

### 12.1 Definition of done

From the brief, restated as testable conditions:

- [ ] `GET /verdict/{entity}` returns a verdict built from a committed fixture, with every rule outcome and every evidence row cited.
- [ ] `GET /verdict/{hash}` replays byte-identically, proven by an automated probe comparing two responses and the CLI replay.
- [ ] The report page leads with both denominators and shows the configured thresholds.
- [ ] The watcher has run unattended for at least 48 hours against the live API, and `runs` shows it.
- [ ] `check_treasury` answers over streamable HTTP from a machine that is not the server.
- [ ] The 90-second video exists, and every number in it came from the running service.
- [ ] `npm ci && npm run build && npm test` passes on a clean checkout.
- [ ] No test touches the live Coingecko API or Solana RPC.
- [ ] The README contains the pattern-reuse disclosure and the non-accusation disclaimer.

### 12.2 Acceptance probes

The factory holdout must include these. `scripts/acceptance.sh` runs them against a locally started server with a seeded fixture database and no network.

| Probe | Setup | Expected |
|---|---|---|
| P01 Health thresholds | Seed clean fixture DB; start server | 200; every configured threshold appears in `thresholds`; no secret substring |
| P02 Entities | Seeded universe | 200; deterministic name order; denominators match seed |
| P03 Clean entity | Clean-chain scenario | 200; `verdict: "reconciled"`; R1 `pass`; evidence rows have `source_url` |
| P04 Broken chain | Broken-chain scenario | 200; `verdict: "anomalous"`; R1 `fire`; cited rows match seed; filing URL present |
| P05 Zero history | Zero-history scenario | 200; `verdict: "unverifiable"`; R4 `fire`; never `reconciled` |
| P06 Truncated trail | Truncated scenario | 200; `verdict: "unverifiable"`; `counts.truncated: true` |
| P07 Replay bytes | Fetch a hash twice | Identical body bytes; identical SHA-256; equals canonical recompute |
| P08 Replay is real | Tamper `verdicts.verdict_json`, then fetch hash | 500 `replay_mismatch`; not the tampered content |
| P09 Validation | Malformed entity, unknown entity, malformed hash, unknown hash | 400, 404, 400, 404 respectively; JSON error shape |
| P10 Report | Seed 14 listed / 11 tracked / 3 unverifiable | 200 HTML containing "3 of 11" and "11 of 14"; thresholds; disclaimer; escaped `<script>` entity name |
| P11 MCP | POST initialize, tools/list, tools/call | Tool listed; known entity returns verdict; unknown returns `isError: true` |
| P12 CLI | Seeded DB | `entities`, `verdict`, `replay`, `report` exit 0; replay bytes equal HTTP bytes |
| P13 Idempotency | Frozen clock + fixture transport; run watcher twice | Two `runs` rows; no duplicate snapshots/verdicts for the same hash |
| P14 R5 fail-closed | No address; configured address + RPC error; matching balance; mismatch | `unavailable` (non-degrading); `unverifiable`; `pass`; `fire` |
| P15 Guards | Run test suite with network disabled; inspect dependencies | No live call attempted; no LLM/ORM/UI dependency |

### 12.3 Quality indicators

- **Determinism:** same snapshot, same config, same engine version, same bytes across process restarts and repeated calls.
- **Coverage honesty:** no `reconciled` verdict when any applicable required input is missing.
- **Evidence completeness:** every `fire` has at least one evidence row; every evidence row has a non-empty `source_url`.
- **Copy safety:** no forbidden language in static copy, report templates, MCP descriptions, or README.
- **Operational clarity:** `/health` answers "what is the bar, how many entities, when did it last run, what failed" without reading logs.
- **No network in tests:** enforced, not aspirational.
- **No LLM in runtime:** enforced by dependency inspection.
- **No unsourced headline:** every count in the report has its denominator in the same sentence or adjacent table row.

### 12.4 README and artifact requirements

The README is a judging artifact, not a formality. It must contain:

- [ ] A one-paragraph statement of what FOOTING does and why refusal is the product.
- [ ] Both denominators, with live numbers and definitions of X, Y, N, M, and Z.
- [ ] How to run against committed fixtures with no API key: `npm ci`, `npm run seed:fixtures`, `npm start`, open `/report`.
- [ ] How to run the watcher with an Analyst key and how to deploy the timer.
- [ ] Examples for the HTTP endpoints, CLI commands, and the MCP tool.
- [ ] What is deliberately out of scope: other coins/chains, equity data, PDF parsing, token/DeFi positions, onchain writes, alerts, accounts.
- [ ] The non-accusation disclaimer and Coingecko attribution; state that the project is not affiliated with Coingecko.
- [ ] The pattern-reuse disclosure: patterns informed by `chaperone`, `kintsugi`, and `gatekeep`; no code reused.
- [ ] Links to the live report, the repo, and the 90-second video.

**Video beat sheet (90 seconds, no music, no intro):**

1. **0–10s:** what FOOTING does, the live URL on screen.
2. **10–40s:** one entity that reconciles; show the verdict, a cited row, its filing link, and the chain match.
3. **40–70s:** one entity whose balances do not chain; show the break row and the filing on screen. Use "balances do not chain", never an accusation.
4. **70–90s:** the report headline with both denominators, the unverifiable count, and a replay by hash. Every number must match a live snapshot.

### 12.5 User experience goals

- A judge can find the headline finding and one citation in under 30 seconds.
- A judge can verify one row against its filing in under two minutes.
- A judge can replay a verdict in one request or one CLI command.
- An analyst can read `/entities` and `footing verdict` without reading source code.
- The report is printable and readable without JavaScript, and does not look like a trading dashboard.

---

## 13. Implementation Phases

Dates assume the brief's 1–15 December window and today as 6 December. The operator's Phase 0 gate is real: do not build fixture-dependent tests on invented data.

### 13.1 Phase 0 — Probe gate and fixtures (6–7 Dec, hard gate)

**Goal:** establish entitlement, response shapes, the tracked universe, and committed fixtures before downstream implementation.

**Ownership:** this is the operator's gate, not a factory slice. The builder implements the probe, recorder, and catalogue scripts and consumes the committed artifacts; it does not hold the Analyst key and must not invent data. If an artifact is missing, the builder stops and reports.

Deliverables:
- [ ] `scripts/probe-api.ts` calls each required endpoint once and writes `docs/api-probe.md` with status, shape, date units, signedness, pagination metadata, 404 behavior, rate-limit headers, and entitlement errors. Key redacted. (Builder implements; operator runs.)
- [ ] Probe confirms or denies Analyst coverage for `entities/list`, both holdings endpoints, `transaction_history` page 1 and page 2, and `/coins/solana/history`. (Operator.)
- [ ] `scripts/record-fixtures.ts` records all Solana entities, their histories, and SOL prices; manifest and raw bodies committed. (Builder implements; operator runs.)
- [ ] `scripts/catalog-fixtures.ts` reports the scenario matrix; the operator confirms the eight required scenarios or records a blocker. (Builder implements; operator confirms.)
- [ ] `config/treasury-addresses.json` populated from public disclosures, or explicitly confirmed empty. (Operator.)
- [ ] `fixtures/record-plan.json` and `fixtures/manifest.json` committed. (Operator with builder support.)

**Stop-and-report conditions:** any required endpoint not covered by Analyst; page 2 entitlement denied; no real recording can satisfy a required scenario; entity IDs cannot be resolved without guessing; no public address list and the operator wants R5 removed (R5 stays; it records `unavailable`).

**Validation:** `docs/api-probe.md` exists and is specific; `npm run fixtures:catalog` exits 0 with all scenarios or an explicit missing list; no live secret is committed.

### 13.2 Phase 1 — Skeleton and pure domain (6–8 Dec)

**Goal:** the deterministic core, testable without network.

Deliverables:
- [ ] Repo scaffold, TypeScript strict ESM, lint, Vitest, CI, package scripts, `.env.example`.
- [ ] Config schema and validation; fail-fast behavior; threshold loading.
- [ ] Domain types; canonical JSON; SHA-256 hashing; engine version constant.
- [ ] Rule functions R1–R5 with unit tests for pass/fire/not_applicable/unavailable and tolerance boundaries.
- [ ] Verdict assembly, precedence, degradation, evidence collection, rounding rules.
- [ ] Static determinism tests: no clock/random in rule path; no external imports.

**Validation:** unit tests pass offline; fixture-independent rule math is correct; a golden canonical-hash test is stable.

### 13.3 Phase 2 — Persistence, ingest, watcher (8–9 Dec)

**Goal:** a runnable watcher that writes immutable snapshots and verdicts.

Deliverables:
- [ ] SQLite schema and repository; WAL; idempotent upserts; runs lifecycle.
- [ ] Coingecko client with retry, timeout, pacing, redaction; enumeration; history pagination; price cache.
- [ ] Snapshot builder and truncation detection; signed-delta normalization; date normalization.
- [ ] Watcher entrypoint and partial-run handling; structured logs.
- [ ] Replay service and stored-verdict service.
- [ ] Fixture transport and seed script; idempotency test with a frozen clock.

**Validation:** a fixture pass seeds the DB; a second identical pass creates no duplicate snapshots; a truncated recording yields `truncated: true` and `unverifiable`; no test calls the network.

### 13.4 Phase 3 — Solana chain check (9 Dec)

**Goal:** R5 with a deliberately thin, fail-closed read.

Deliverables:
- [ ] Address allowlist validation and source links.
- [ ] `getBalance` and named stake `getAccountInfo` reads at finalized commitment.
- [ ] Stake account parser with a recorded fixture test; owner and withdraw-authority verification.
- [ ] R5 pass/fire/unavailable paths and BigInt lamport comparison.
- [ ] Chain failure injection tests: RPC error, wrong authority, missing account, unparsable state.

**Validation:** no address → `unavailable` non-degrading; configured read failure → `unverifiable`; match → `pass`; mismatch → `fire`; no `getProgramAccounts` call anywhere.

### 13.5 Phase 4 — Surfaces (9–10 Dec)

**Goal:** HTTP, CLI, MCP, and the report page.

Deliverables:
- [ ] Hono app, validation, error shape, cache headers.
- [ ] `/entities`, both verdict routes, `/health`.
- [ ] CLI commands and exit codes.
- [ ] MCP server and `/mcp` streamable HTTP; stdio entrypoint; integration test.
- [ ] Report page with denominators, entity table, per-entity evidence, thresholds, disclaimer, escaping, CSP.
- [ ] Copy templates and forbidden-language test.

**Validation:** all P01–P12 probes pass against seeded fixtures; report math is computed; MCP works over a remote-shaped POST.

### 13.6 Phase 5 — Freeze the engine, deploy, and start the watcher (9–10 Dec)

**Goal:** freeze verdict semantics, then start the live ledger as early as possible. The watcher must be live by the end of 9 December; the report and MCP surfaces may be finished on 10 December while it runs. The R5 code ships in the first live snapshot even if the allowlist is empty; adding addresses later is a config change, not an engine change. The brief's example date is 9 December; do not start earlier with an unfrozen engine, because every early snapshot would have to replay under code that no longer exists.

Deliverables:
- [ ] Full fixture suite and replay tests pass; the rule engine is frozen.
- [ ] Replay every committed scenario snapshot before first production use; no byte differences.
- [ ] systemd units and timer; Caddy config; environment file; data directory.
- [ ] Deploy to the VPS; TLS; DNS; public URL.
- [ ] Run the watcher once manually, verify `/health`, then enable the timer. First production snapshot by end of 9 Dec.
- [ ] Uptime/health check; log inspection; backup note.
- [ ] README draft with run instructions and disclosures.

**Validation:** public URL serves the report (or a minimal health response while surfaces finish); `/health` shows a completed live run; the second run appears six hours later without intervention; the watcher survives a service restart. Any post-freeze rule change replays every stored snapshot byte-identically or is not deployed.

### 13.7 Phase 6 — Accumulate, record, submit (10–15 Dec)

**Goal:** meet the evidence and artifact requirements.

Deliverables:
- [ ] At least 48 hours of unattended runs (start by 9 Dec; verify by 11 Dec; hard floor 48 hours before submission).
- [ ] README finalized: what it does, both denominators, fixture-only run path, API/CLI/MCP usage, out of scope, pattern-reuse disclosure, disclaimer.
- [ ] 90-second video: reconciled entity, non-chaining entity with the filing on screen, unverifiable count; no music, no intro; every number from the live service.
- [ ] Submission confirms multi-track eligibility with the operator.
- [ ] Final probe sweep against the live URL from a non-server machine.

**Validation:** Definition of done in §12.1 is fully checked; video numbers match live hashes; repo public before submissions close.

### 13.8 Factory slice backlog

Slices are ordered; each is independently testable. "Depends" refers to slices, not phases. A slice may start while the operator finishes Phase 0 if it does not require fixtures.

| ID | Slice | Depends | Acceptance |
|---|---|---|---|
| S00 | Scaffold: repo, TS strict ESM, Hono, Vitest, lint, CI, scripts | — | `npm ci && npm run typecheck && npm test && npm run build` passes |
| S01 | Config + zod + version + clock port | S00 | Invalid config fails fast; thresholds load; no secret read in tests |
| S02 | Domain types + canonical JSON + hash | S01 | Key-order invariance, -0, non-finite rejection, known SHA-256 vector |
| S03 | R1 + R2 pure functions | S02 | Pass/fire/n/a/unavailable tests; tolerance boundary tests |
| S04 | R3 + R4 pure functions | S03 | Zero-opening applicability; missing buy value; zero history fire |
| S05 | Verdict assembly + precedence + evidence | S04 | All precedence branches; fired rules cite rows; evidence sorted/deduped |
| S06 | SQLite schema + repository + replay service | S05 | Snapshot immutability; idempotent insert; replay mismatch detected |
| S07 | Probe + recorder + catalogue tools | S00 | Tools implemented and tested with fixture transport; the operator-run probe/fixtures are the gate, not the slice |
| S08 | Coingecko client + enumeration + price cache | S06, S07, Phase 0 recordings | Fixture transport serves recorded pages; 429/backoff path; redaction |
| S09 | Snapshot builder + watcher + idempotency | S08 | Two frozen-clock passes do not duplicate; truncation sets unverifiable |
| S10 | Solana chain reader + R5 | S09, allowlist | Fail-closed tests; BigInt comparison; no discovery scans |
| S11 | HTTP routes + CLI | S10 | P01–P09, P12 pass |
| S12 | MCP streamable HTTP + stdio | S11 | P11 passes from a remote-shaped request |
| S13 | Report page + copy lint | S11 | P10 passes; denominators computed; escaping and disclaimer verified |
| S14 | Acceptance suite + network/LLM guards + CI job | S11–S13 | P01–P15 pass; clean checkout is green |
| S15 | Deploy artifacts + runbook + README | S14 | Artifacts validated locally; operator deploy is the gate; live URL, timer, `/health`, 48-hour run target |

**Lap rule:** a factory lap may claim a slice only when its acceptance command passes and the change does not weaken a higher invariant. If a slice is blocked by Phase 0, it reports the missing artifact instead of substituting invented data. Slices S08 and later that consume recordings are blocked by the operator gate; the factory does not fabricate a recording to unblock itself.

---

## 14. Future Considerations

Post-MVP, in rough order of value:

- **All coins and governments.** Generalize the snapshot and rules beyond Solana; keep the chain leg asset-specific. The `coin` field and per-coin clients are already in the model.
- **More chains.** Add readers for entities with published addresses on other chains, using the same fail-closed pattern.
- **Broader chain coverage.** Token accounts, staked derivatives, DeFi positions, and custodian attestations, with explicit inclusion rules and tolerances. Do not add these without a per-position evidence model.
- **Historical verdict timeline.** Show how an entity's verdict changed across snapshots; the immutable snapshot store already supports it.
- **Signed snapshots and a transparency log.** Hash-chain or Merkle-anchor snapshots so a third party can prove a verdict existed at a time without trusting the server.
- **Alerts and webhooks.** Notify when a new snapshot changes a verdict; never alert on missing data as if it were a finding.
- **Public API keys and quotas.** Only if the service attracts traffic; today it is public read-only with no auth.
- **Entity self-registration of treasury addresses.** Would require verification and would expand the trust surface; out of scope for the hackathon.
- **LLM-written prose after the verdict.** Permitted by the brief but deliberately absent from the MVP; it would wrap, never alter, a deterministic verdict.
- **Equity and market-cap context.** Needs equity prices Coingecko does not carry; a separate data source and a separate claim discipline.

---

## 15. Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Analyst plan does not cover an endpoint or page 2 | Medium | Blocks the core trail | Phase 0 probe is a hard gate; stop and report; do not scrape or reduce scope silently |
| Response shape differs from the brief (unsigned net change, missing `entity_id`, date units, 404 semantics) | Medium | Wrong rules or broken tracking | Probe records actual shapes; normalize at ingest with explicit snapshot fields; adapter tests from recordings |
| No recorded entity exhibits a required scenario (broken chain, price-band miss, etc.) | Medium | Fixture gate blocks or demo lacks the beat | Catalogue all recordings early; choose demo entities from real outcomes; if absent, operator decides, never invent |
| Solana RPC rate limits or disabled methods | Medium | R5 fails or degrades | Only `getBalance` and named `getAccountInfo`; no `getProgramAccounts`; finalized commitment; provider with adequate limits; fail closed |
| Most entities publish no treasury address | High | R5 is unavailable everywhere | This is a finding, not a failure; report "Z of N publish an address"; keep R5 and record the coverage honestly |
| Replay drift from code or config changes | Medium | Breaks the core claim | Freeze rule config in the snapshot; include engine version in the hash; recompute-and-compare on replay; golden test; freeze verdict-affecting code before the first live snapshot; replay every stored snapshot before any post-freeze change |
| Partial fetch or rate limit creates false `anomalous` counts | Medium | Violates the anti-goals | Missing input never fires; truncation forces `unverifiable`; precedence tests; report breaks down why |
| Scope creep (more coins, UI, LLM, alerts) | High | Misses the 15 Dec window | Explicit non-goals; slice order; deploy and start the watcher early; future section |
| The report reads as an accusation | Medium | Legal/reputational risk and judge rejection | Copy lint, required disclaimer, "arithmetic difference" language, video script review |
| Time lost to a native dependency or toolchain | Low | Burned laps | `node:sqlite`, no ORM, no Docker, no Rust; stop and report if the runtime lacks Node 24 features |
| Fixture recording takes too long or hits rate limits | Medium | Delays all tests | Record all entities once, resumable recorder, price cache, sequential pacing, run overnight if needed |
| Coingecko cache frequency is unknown | High | Stale data presented as current | Never assume freshness; record `captured_at`; freshness rule; report shows last capture; `/health` warns |

---

## 16. Appendix

### A. Fixture catalogue

Required scenarios. Each is derived from an operator recording and has an `expect` block. `fixtures/synthetic/` may supplement unit tests but never acceptance probes.

| Scenario | Source | Expected verdict | Rule expectations |
|---|---|---|---|
| Clean chain | Real entity whose trail chains and passes all computable rules | `reconciled` | R1 pass, R2 pass or n/a, R3 pass or n/a, R4 pass, R5 pass or unavailable(no address) |
| Broken chain | Real trail with at least one balance-chain break | `anomalous` | R1 fire with cited rows |
| Price band miss | Real row whose implied price is outside the band | `anomalous` | R2 fire with cited rows |
| Cost basis miss | Real trail opening at zero with a claimed average that does not recompute | `anomalous` | R3 fire |
| Zero history | Entity listed in holdings with no transaction history | `unverifiable` | R4 fire; counts.transactions = 0 |
| Chain unavailable | Allowlisted entity with RPC failure; and an entity with no address | `unverifiable` for the configured failure; other rules as applicable for no address | R5 unavailable with distinct reasons |
| Truncated trail | Real multi-page recording fetched with a one-page cap or a missing page | `unverifiable` | counts.truncated true; fired rules may appear but do not classify |
| Stale | Real trail whose last disclosure is older than the configured window at capture | `stale` | No fire; no required input missing |

Additional integration cases: malformed entity ID, unknown entity, unknown hash, tampered stored verdict, enumeration incomplete, entity name containing HTML.

### B. Threshold defaults and rationale

| Key | Default | Why this value | How to change |
|---|---|---|---|
| `r1_balance_tolerance` | 0.5 SOL | Published balances are often whole units; 0.5 absorbs integer rounding without hiding a material break | Config change creates new snapshots; old snapshots keep their frozen value |
| `r2_price_band` | 25% | Filing prices may be intraday or rounded; a unit/decimal error is far larger | Same; record the reason |
| `r3_cost_basis_tolerance` | 1% | Claimed averages are rounded; weighted-average method differences are small | Same |
| `r3_cost_basis_floor_usd` | $0.01 | Avoids a near-zero denominator | Same |
| `r5_chain_tolerance_sol` | 1.0 SOL | Whole-SOL disclosure rounding plus rent-exempt reserves | Per-entity override allowed; effective value shown in `/health` |
| `freshness_days` | 120 | Quarterly cadence plus grace; conservative enough not to label every entity stale | Same |

### C. Reason codes

| Rule | Reason code | Meaning |
|---|---|---|
| R1 | `fewer_than_two_transactions` | Nothing to chain |
| R1 | `balance_input_missing` | A consecutive pair lacks a required balance or delta |
| R1 | `balance_chain_break` | Recomputation disagrees |
| R2 | `no_transactions` | Empty trail |
| R2 | `no_nonzero_net_changes` | Nothing to price |
| R2 | `price_or_value_missing` | Missing external/input value |
| R2 | `price_band_exceeded` | Recomputation disagrees |
| R3 | `unknown_opening_balance` | Trail does not open at a known zero |
| R3 | `no_claimed_average_entry` | No claimed values to compare |
| R3 | `cost_input_missing` | Buy value or unit state prevents recomputation |
| R3 | `sell_exceeds_units` | Inconsistent trail; cannot compute |
| R3 | `cost_basis_mismatch` | Recomputation disagrees |
| R4 | `history_fetch_failed` | History endpoint failed |
| R4 | `no_transaction_history` | Listed with holdings, no trail |
| R5 | `no_published_address` | No allowlisted address; non-degrading |
| R5 | `chain_read_failed` | RPC or account verification failed |
| R5 | `no_disclosed_holding` | No usable holdings row |
| R5 | `holding_balance_missing` | Newest disclosure at or before capture lacks a balance |
| R5 | `no_disclosure_before_capture` | No row at or before capture |
| R5 | `chain_disagreement` | Onchain sum differs beyond tolerance |

### D. Copy rules

**Required on report and README:**

> FOOTING compares arithmetic in public filings with Coingecko's published transaction history and, where a public address is disclosed, public Solana account balances. It reports differences. It does not allege wrongdoing and is not investment advice. FOOTING is an independent hackathon project and is not affiliated with Coingecko.

**Reporting examples:**

- Reconciled: "All computable checks agree. 34 transactions recompute within the configured tolerances; the newest disclosure is 12 days old at capture."
- Anomalous: "Balances do not chain at row 12: the previous disclosed balance plus the net change does not equal the next disclosed balance. The filing for row 12 is linked."
- Unverifiable: "No transaction history is published for this entity, so the disclosed holding cannot be recomputed. FOOTING does not call this clean."
- Stale: "No rule fired, but the newest disclosure is 187 days old, outside the 120-day window."
- No address: "No treasury address is published, so the chain check could not be performed."

**Forbidden:** the list in §6.4. The test scans static copy constants for these terms; manual review covers the README and video script.

### E. Environmental and operational checklist

Operator-owned; not backlog items:

1. Register for Long Tail and claim the Analyst API key.
2. Run the probe; confirm entitlement and rate limit; record results.
3. Record fixtures and commit them. Nothing downstream starts until this exists.
4. Decide the tracked entity set and build the treasury-address allowlist from public disclosures, or confirm it is empty.
5. Deploy: VPS, systemd timer, DNS, TLS, secrets in the service environment only.
6. Confirm whether multi-track entry is permitted.
7. Record the video and submit; confirm the repo is public before submissions close.

### F. Assumptions register

| ID | Assumption | Status |
|---|---|---|
| A1 | Analyst covers all four treasury endpoints and SOL history, including page 2 | **Unverified — Phase 0 probe** |
| A2 | `holding_net_change` is signed, or can be normalized with `type` | **Unverified — probe; normalize at ingest if needed** |
| A3 | Holdings rows include `entity_id`, or `entities/list` resolves them uniquely | **Unverified — probe; unresolved listings are reported, never guessed** |
| A4 | Transaction `date` units are seconds or milliseconds | **Unverified — probe; store raw and normalized** |
| A5 | A 404 from transaction history means "no history" (mapping to R4 fire) rather than an error | **Unverified — probe; otherwise `unavailable`** |
| A6 | SOL daily history exists for every transaction date from August 2020 | Likely; missing dates make R2 `unavailable` |
| A7 | Some Solana treasury entities publish treasury addresses | **Unverified — operator allowlist; zero is an acceptable finding** |
| A8 | Default thresholds in §8.7 are conservative enough for live data | To be reviewed after the first live runs; never tuned to force a verdict |
| A9 | Node 24's built-in `node:sqlite` is available in the deployment runtime | Checked locally; verify on the VPS |
| A10 | Stateless streamable HTTP MCP is acceptable to the judge | Judged path is a plain remote POST; verified by P11 |
| A11 | The tracked universe is all resolvable Solana entities, companies and governments | Confirmed by the operator; exclusions require reasons |
| A12 | Required anomaly scenarios can be sourced from real recordings | **Gate — if absent, stop and report; never invent** |

### G. Glossary

| Term | Meaning |
|---|---|
| **Claim** | One row in Coingecko's transaction history: a disclosed transaction with a filing URL. |
| **Snapshot** | The immutable, canonical input record for one entity at one capture time. |
| **Rule** | A pure function over a snapshot returning pass, fire, not_applicable, or unavailable. |
| **Verdict** | The deterministic classification: reconciled, anomalous, stale, or unverifiable. |
| **Truncated** | A required fetch was incomplete; the verdict cannot reconcile. |
| **Replay** | Recomputing a verdict from its stored snapshot and returning identical bytes. |
| **Unverifiable** | The published trail cannot support a reconciliation, or a required check could not run. Never "clean". |
| **Allowlist** | Operator-maintained mapping of entity IDs to publicly disclosed Solana addresses and named stake accounts. |
| **Denominator** | M (listed), N (tracked), X (unverifiable), Z (with an address). Always stated together. |

### H. References

- `footing-brief.md` — source brief for this PRD.
- Coingecko Pro API reference: `https://docs.coingecko.com/reference/` (entities list, public treasury, transaction history, coin history).
- Long-form design (second-brain vault): `docs/superpowers/specs/2026-12-06-solana-treasury-reconciliation-design.md` — not present in this workspace; the brief is authoritative here.
- Prior projects named for pattern-only disclosure in the README: `chaperone`, `kintsugi`, `gatekeep`. No code reuse.
- Coingecko Long Tail hackathon on Superteam Earn; submission rules and track eligibility confirmed by the operator.

---

## PRD validation checklist

- [x] Executive summary states the product, the refusal thesis, and the MVP goal.
- [x] Mission and principles cover determinism, missing input, evidence, fail-closed, and denominators.
- [x] Target users include the judge, analyst, agent developer, and operator.
- [x] MVP scope is explicit, including anti-goals and prior-work disclosure.
- [x] Eight user stories have concrete examples and acceptance.
- [x] Architecture, data flow, directory structure, invariants, snapshot, hash, and replay are specified.
- [x] R1–R5 have algorithms, applicability, tolerances, evidence rules, and failure semantics.
- [x] Verdict precedence and degradation are normative and testable.
- [x] Thresholds are configurable, frozen into snapshots, and visible in `/health`.
- [x] Fixture recording, scenario coverage, and the no-invention gate are specified.
- [x] HTTP, CLI, MCP, and report contracts are defined.
- [x] Security, secrets, configuration, deployment, and operations are covered.
- [x] Success criteria and acceptance probes are measurable.
- [x] Phases and factory slices have dependencies and validation.
- [x] Risks and mitigations are specific to this build.
- [x] Assumptions and Phase 0 unknowns are recorded rather than guessed.
