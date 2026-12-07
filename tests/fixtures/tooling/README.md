# Synthetic catalogue set (tests/fixtures/tooling/)

These files are **synthetic** test inputs for `npm run fixtures:catalog` and
carry `"synthetic": true` plus a human `label`. They are not CoinGecko
recordings and must never be mistaken for live data.

Catalogue input contract: each `*.json` file must be Snapshot-shaped — a JSON
object with a `transactions` array (evaluated with `evaluateAllRules` +
`classify`). Extra keys (`synthetic`, `label`, …) are tolerated; files without
a `transactions` array are skipped silently.

- `clean.json` — two chained rows, balances consistent (R1 pass).
- `broken-chain.json` — second row holding balance off by 535 (R1 fire,
  `balance_chain_break`); mirrors `fixtureSnapshotBrokenChain`.
- `no-history.json` — zero transactions (R4 fire, `no_transaction_history`).
