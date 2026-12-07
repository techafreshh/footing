-- footing immutable ledger: content-addressed snapshots and verdicts.
-- Applied idempotently on every startup; writes are INSERT OR IGNORE only.
CREATE TABLE IF NOT EXISTS entities (
  entity_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  coin TEXT NOT NULL,
  type TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS snapshots (
  hash TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  inputs_json TEXT NOT NULL,
  rule_config_json TEXT NOT NULL,
  FOREIGN KEY (entity_id) REFERENCES entities(entity_id)
);

CREATE TABLE IF NOT EXISTS verdicts (
  hash TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL,
  verdict TEXT NOT NULL,
  verdict_json TEXT NOT NULL,
  FOREIGN KEY (entity_id) REFERENCES entities(entity_id)
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT,
  finished_at TEXT,
  status TEXT,
  stats_json TEXT
);

CREATE TABLE IF NOT EXISTS prices (
  coin_id TEXT NOT NULL,
  day TEXT NOT NULL,
  price_usd REAL NOT NULL,
  PRIMARY KEY (coin_id, day)
);

CREATE INDEX IF NOT EXISTS idx_snapshots_entity_id ON snapshots(entity_id);
CREATE INDEX IF NOT EXISTS idx_verdicts_entity_id ON verdicts(entity_id);
