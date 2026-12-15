# FOOTING operator runbook

How to deploy, schedule, back up, and watch the FOOTING service. Builder
work ends at the repo; everything here needs the human with the VPS, the
domain, and the API key.

The current deployment is Docker Compose on the techa.pro VPS behind the
shared Caddy gateway. The app never publishes a host port: Caddy reaches it
over the external `web_gateway` network at `footing:3000`.

## 1. Install

On the VPS, from the repo checkout (e.g. `/home/ubuntu/footing`):

```sh
mkdir -p data
cp .env.example .env && chmod 600 .env   # then fill in the secrets, section 2
docker compose -f compose.yaml -f compose.prod.yaml build
```

Seed the ledger from the committed recordings (offline, idempotent) so the
report has data before the first live watcher pass:

```sh
docker compose --profile tools run --rm seed \
  npm run seed:fixtures -- --scenarios /var/lib/footing/scenarios
```

Start the stack:

```sh
docker compose -f compose.yaml -f compose.prod.yaml up -d
docker compose -f compose.yaml -f compose.prod.yaml ps
```

`app` serves the API/report/MCP; `watcher` runs one pass every 6 hours.
Both share `./data` (the SQLite file) and read `./config` read-only.

## 2. Secrets and env file

`.env` in the repo root holds the only secrets. It is gitignored and must be
mode `0600`:

```sh
cat >.env <<'EOF'
COINGECKO_API_KEY=<analyst key>
SOLANA_RPC_URL=<https rpc endpoint>
COINGECKO_BASE_URL=https://pro-api.coingecko.com/api/v3
EOF
chmod 600 .env
docker compose -f compose.yaml -f compose.prod.yaml up -d
```

`SOLANA_RPC_URL` is only used when `config/treasury-addresses.json` is
non-empty; the chain check records `no_address` otherwise. The API key is
sent header-only (`x-cg-pro-api-key`, never in a query string) and never
appears in `GET /health`, `/report`, logs, or fixtures:

```sh
curl -s https://footing.techa.pro/health | grep -c "api_key"   # expect 0
docker compose logs app watcher | grep -ci "api_key" || true
```

## 3. 6-hour watcher

The `watcher` service loops `node dist/cli.js watch --once` then sleeps
21600 seconds; the config key `watcher.interval_hours` (6) documents the
same cadence. Check it with:

```sh
docker compose -f compose.yaml -f compose.prod.yaml logs --tail 50 watcher
curl -s https://footing.techa.pro/health | python3 -m json.tool
```

Manual smoke pass:

```sh
docker compose -f compose.yaml -f compose.prod.yaml run --rm watcher \
  node dist/cli.js watch --once
```

A partial Coingecko fetch still writes a truncated snapshot whose verdict is
`unverifiable`; it never reconciles.

## 4. Caddy reverse proxy

The gateway config is `~/caddy-gateway/Caddyfile`. FOOTING's block:

```caddyfile
# FOOTING: Solana treasury reconciliation ledger (public, read-only).
# Stack ~/footing (compose.yaml + compose.prod.yaml), alias footing:3000.
footing.techa.pro {
	redir / /report 302
	encode gzip zstd
	reverse_proxy footing:3000
}
```

After editing, verify Caddy can resolve the app, then format, validate, and
reload:

```sh
docker exec caddy-gateway-caddy-1 getent hosts footing
docker exec caddy-gateway-caddy-1 wget -qO- --timeout=3 http://footing:3000/health
docker exec caddy-gateway-caddy-1 caddy fmt --overwrite /etc/caddy/Caddyfile
docker exec caddy-gateway-caddy-1 caddy validate --config /etc/caddy/Caddyfile
docker exec caddy-gateway-caddy-1 caddy reload --config /etc/caddy/Caddyfile
curl -I https://footing.techa.pro
```

If a reload reports the config unchanged after a real edit, the single-file
bind mount detached: push the content through the container view
(`docker exec -i caddy-gateway-caddy-1 sh -c 'cat > /etc/caddy/Caddyfile' < ~/caddy-gateway/Caddyfile`)
or restart the Caddy container.

## 5. Backup and restore

The ledger is one SQLite file: `data/footing.sqlite` (plus WAL/SHM while
running). Stop the writers or use SQLite's backup command:

```sh
mkdir -p backup
docker compose -f compose.yaml -f compose.prod.yaml stop watcher app
cp data/footing.sqlite "backup/footing-$(date +%F).sqlite"
docker compose -f compose.yaml -f compose.prod.yaml start app watcher
# or, with sqlite3 installed:
# sqlite3 data/footing.sqlite ".backup 'backup/footing-$(date +%F).sqlite'"
```

Restore by stopping the stack, swapping the file back, and starting it.
Verify with the replay check (`GET /verdict/<hash>` twice, `diff` empty) and
one `bash scripts/acceptance.sh` run against a copy.

## 6. Watching `/health`

```sh
curl -s https://footing.techa.pro/health
```

- `status: degraded` with `warnings: ["enumeration_incomplete"]` is the
  normal Phase-0 state (16 of 24 listings unresolvable).
- `status: ok` requires the last run to be `ok` *and* every listed entity
  resolved. Do not chase `ok` by editing the allowlist or inventing
  fixtures.
- `thresholds` shows the six applied bars; `denominators` shows
  tracked/listed/with_treasury_address; `last_run` shows the latest watcher
  pass. Alert if `last_run.finished_at` is older than 12 hours or
  `last_run.status` is `failed`.

## 7. Updating

```sh
git pull
docker compose -f compose.yaml -f compose.prod.yaml build
docker compose --profile tools run --rm --user root seed npm test
docker compose -f compose.yaml -f compose.prod.yaml up -d
```

Never edit rule thresholds to make a verdict flip; thresholds live in
`config/footing.config.json` and are printed by `/health` so judges can see
the applied bar.

## 8. Legacy: systemd deployment

`deploy/footing.service`, `deploy/footing-watch.service`, and
`deploy/footing-watch.timer` remain for a bare-metal install. They require
Node 24 on the host and run as the `footing` user with
`/etc/footing/footing.env`. The Compose deployment above is what runs on the
techa.pro VPS; do not enable both against the same database.
