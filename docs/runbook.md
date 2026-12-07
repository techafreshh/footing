# FOOTING operator runbook

How to deploy, schedule, back up, and watch the FOOTING service. Builder
work ends at the repo; everything here needs the human with the VPS, the
domain, and the API key.

## 1. Install

On the VPS (as root), with the repo checked out at `/opt/footing`:

```sh
useradd --system --home /var/lib/footing --create-home footing
mkdir -p /etc/footing
cp deploy/footing.service deploy/footing-watch.service deploy/footing-watch.timer \
  /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now footing.service
systemctl enable --now footing-watch.timer
```

Build once before first start (or on every update):

```sh
cd /opt/footing
npm ci && npm run build
npm run seed:fixtures   # seeds from committed recordings; offline, idempotent
systemctl restart footing.service
```

## 2. Secrets and env file

`/etc/footing/footing.env` holds the only secrets. It is read by both units
via `EnvironmentFile=` and must never be committed:

```sh
cat >/etc/footing/footing.env <<'EOF'
COINGECKO_API_KEY=<analyst key>
SOLANA_RPC_URL=<https rpc endpoint>
PORT=3000
EOF
chown footing:footing /etc/footing/footing.env
chmod 0600 /etc/footing/footing.env
systemctl restart footing.service footing-watch.service
```

Verify the key travels header-only (`x-cg-pro-api-key`, never in a query
string) and never appears in `GET /health`, `/report`, logs, or fixtures:

```sh
curl -s http://127.0.0.1:3000/health | grep -c "api_key"   # expect 0
journalctl -u footing.service --since "10 min ago" | grep -ci "key" || true
```

## 3. 6-hour watcher timer

The timer owns the schedule (`OnCalendar=*-*-* 00/6:00:00`, `Persistent=true`
so a missed run fires at boot). Check it with:

```sh
systemctl list-timers footing-watch.timer
journalctl -u footing-watch.service --since "24 hours ago"
```

The config value `watcher.interval_hours: 6` in
`config/footing.config.json` documents the same cadence; systemd is the
authority. First smoke test after install:

```sh
systemctl start footing-watch.service
journalctl -u footing-watch.service --since "5 min ago"   # expect status=ok
```

Live history (48h+ of unattended runs), public DNS/TLS, and the 90-second
video remain operator gates and are not builder work.

## 4. Caddy reverse proxy

```sh
cp deploy/Caddyfile.example /etc/caddy/Caddyfile   # then set the real hostname
caddy reload
curl -s https://<hostname>/health | head -c 200
```

Caddy terminates TLS and proxies to `127.0.0.1:3000`. The API never listens
on a public interface (`HOST` defaults to `127.0.0.1`).

## 5. Backup and restore

The ledger is one SQLite file (default `./data/footing.sqlite`, override
with `FOOTING_DB_PATH`). Snapshots and verdicts are insert-only, so a file
copy is a consistent backup:

```sh
sqlite3 /var/lib/footing/footing.sqlite ".backup '/backup/footing-$(date +%F).sqlite'"
```

Restore by stopping the service, swapping the file back, and restarting.
Verify with the replay check (`GET /verdict/<hash>` twice, diff empty) and
one `bash scripts/acceptance.sh` run against a copy.

## 6. Watching `/health`

```sh
curl -s http://127.0.0.1:3000/health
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
cd /opt/footing && git pull
npm ci && npm run build && npm test
bash scripts/acceptance.sh   # 15/15 PASS before restart
systemctl restart footing.service
```

Never edit rule thresholds to make a verdict flip; thresholds live in
`config/footing.config.json` and are printed by `/health` so judges can see
the applied bar.
