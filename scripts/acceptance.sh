#!/usr/bin/env bash
# FOOTING hermetic acceptance probes P01-P15.
#
# Builds the server, seeds a throwaway SQLite DB from the committed
# recordings via the existing offline seed path (loadRecordedSnapshots ->
# storeSnapshotAndVerdict, never invented), adds four clearly-labeled
# synthetic probes (acceptance-clean / acceptance-empty /
# acceptance-truncated / acceptance-xss) for transport checks only, starts
# the compiled server on an ephemeral 127.0.0.1 port, and asserts status
# codes, exact strings, byte-identity, and idempotency with curl + node +
# node:sqlite. Exits 0 only if all 15 probes print PASS.
#
# Hermetic: needs no network and no keys. COINGECKO_API_KEY /
# SOLANA_RPC_URL are unset on entry, FOOTING_SKIP_DOTENV=1 ignores .env,
# and every fixture comes from fixtures/recorded/ + fixtures/manifest.json.
# Scenario files are redirected to a temp dir so a run never dirties the
# checkout.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

unset COINGECKO_API_KEY COINGECKO_BASE_URL SOLANA_RPC_URL || true
export FOOTING_SKIP_DOTENV=1

TSX_CLI="node_modules/tsx/dist/cli.mjs"
DB="$(mktemp /tmp/footing-acceptance-XXXXXX.sqlite)"
SCEN_DIR="$(mktemp -d /tmp/footing-acceptance-scen-XXXXXX)"
WORK="$(mktemp -d /tmp/footing-acceptance-work-XXXXXX)"
SRV_PID=""
PORT="$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{process.stdout.write(String(s.address().port));s.close();})')"
BASE="http://127.0.0.1:${PORT}"
HTTP_CODE=""

cleanup() {
  if [ -n "${SRV_PID}" ]; then
    kill "${SRV_PID}" 2>/dev/null || true
  fi
  rm -f "${DB}"
  rm -rf "${SCEN_DIR}" "${WORK}"
}
trap cleanup EXIT

pass() {
  printf 'P%02d %s PASS\n' "$1" "$2"
}

fail() {
  printf 'P%02d %s FAIL: %s\n' "$1" "$2" "$3" >&2
  exit 1
}

# http_get_to <path> <outfile> [headersfile]: GET into a file, set HTTP_CODE.
http_get_to() {
  local path="$1" out="$2" hdr="${3:-/dev/null}"
  HTTP_CODE="$(curl -sS -D "${hdr}" -o "${out}" -w '%{http_code}' "${BASE}${path}")"
}

# jassert <jsonfile> <node-expr>: exit nonzero unless `v` (parsed JSON) satisfies expr.
jassert() {
  node -e 'const fs=require("fs");const v=JSON.parse(fs.readFileSync(process.argv[1],"utf-8"));const f=new Function("v","return ("+process.argv[2]+")");if(!f(v)){console.error("assertion failed: "+process.argv[2]);process.exit(1);}' "$1" "$2"
}

# db_exec <node-script>: run node with DB_PATH env against the acceptance DB.
db_exec() {
  DB_PATH="${DB}" node --input-type=module -e "$1" "${2:-}" "${3:-}"
}

db_count() {
  DB_PATH="${DB}" node --input-type=module -e '
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.env.DB_PATH);
try {
  const q = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  process.stdout.write(JSON.stringify({ snapshots: q("snapshots"), verdicts: q("verdicts"), runs: q("runs") }));
} finally {
  db.close();
}'
}

# ---- setup: build, seed, synthetics, frozen-clock watcher history ----

npm run build >"${WORK}/build.log" 2>&1 || { cat "${WORK}/build.log" >&2; echo "acceptance: setup build failed" >&2; exit 1; }
npm run seed:fixtures -- --db "${DB}" --scenarios "${SCEN_DIR}" >"${WORK}/seed.log" 2>&1 || { cat "${WORK}/seed.log" >&2; echo "acceptance: setup seed failed" >&2; exit 1; }

CLOCK="$(node -e 'process.stdout.write(require("./fixtures/manifest.json")["companies-solana"].recorded_at)')"
[ -n "${CLOCK}" ] || { echo "acceptance: no recorded_at in fixtures/manifest.json" >&2; exit 1; }

# Four ephemeral synthetic probes. Transport checks only: they live in the
# temp DB, are never written to fixtures/scenarios/, and their ids carry
# the acceptance- prefix so no report reader can mistake them for live data.
cat >"${WORK}/synth.ts" <<EOF
import { DatabaseSync } from "node:sqlite";
import { storeSnapshotAndVerdict } from "${ROOT}/src/services/verdict-service.ts";
import { fixtureSnapshotClean } from "${ROOT}/tests/fixtures.ts";
import type { Snapshot } from "${ROOT}/src/domain/types.ts";

const dbPath = process.argv[2] as string;
const db = new DatabaseSync(dbPath);
try {
  const base = fixtureSnapshotClean();
  const withEntity = (snap: Snapshot, id: string, name: string): Snapshot => ({
    ...snap,
    entity: { id, name, coin: "solana", type: "company" },
  });
  const out: Record<string, string> = {};
  out["clean"] = storeSnapshotAndVerdict(
    db,
    withEntity(base, "acceptance-clean", "Acceptance Clean"),
  ).hash;
  out["empty"] = storeSnapshotAndVerdict(
    db,
    withEntity(
      { ...base, transactions: [], prices: {} },
      "acceptance-empty",
      "Acceptance Empty",
    ),
  ).hash;
  out["truncated"] = storeSnapshotAndVerdict(
    db,
    withEntity(
      { ...base, truncated: true },
      "acceptance-truncated",
      "Acceptance Truncated",
    ),
  ).hash;
  out["xss"] = storeSnapshotAndVerdict(
    db,
    withEntity(base, "acceptance-xss", "<script>alert('x')</script>"),
  ).hash;
  process.stdout.write(JSON.stringify(out));
} finally {
  db.close();
}
EOF
SYNTH_JSON="$(node "${TSX_CLI}" "${WORK}/synth.ts" "${DB}")"
CLEAN_HASH="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).clean)' "${SYNTH_JSON}")"
EMPTY_HASH="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).empty)' "${SYNTH_JSON}")"
TRUNC_HASH="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).truncated)' "${SYNTH_JSON}")"

# Frozen-clock watcher history before the server starts, so denominators
# already count the 16 unresolved listings (listed = tracked + 16) and the
# P13 idempotency probe can assert zero new rows on repeat passes.
node dist/cli.js watch --once --fixture-dir fixtures/recorded --clock "${CLOCK}" --db "${DB}" >"${WORK}/watch1.log" 2>&1 || { cat "${WORK}/watch1.log" >&2; echo "acceptance: setup watch 1 failed" >&2; exit 1; }
node dist/cli.js watch --once --fixture-dir fixtures/recorded --clock "${CLOCK}" --db "${DB}" >"${WORK}/watch2.log" 2>&1 || { cat "${WORK}/watch2.log" >&2; echo "acceptance: setup watch 2 failed" >&2; exit 1; }

HOST=127.0.0.1 PORT="${PORT}" FOOTING_DB_PATH="${DB}" node dist/index.js >/dev/null 2>&1 &
SRV_PID="$!"
READY=0
for _ in $(seq 1 100); do
  if curl -sf -o /dev/null "${BASE}/health" 2>/dev/null; then
    READY=1
    break
  fi
  sleep 0.2
done
if [ "${READY}" != "1" ]; then
  echo "acceptance: server never returned /health 200 within 20s" >&2
  exit 1
fi

# ---- P01 health: thresholds present, no secrets ----

http_get_to "/health" "${WORK}/health.json"
[ "${HTTP_CODE}" = "200" ] || fail 1 "health thresholds without secrets" "status ${HTTP_CODE}"
for key in r1_balance_tolerance r2_price_band r3_cost_basis_tolerance r3_cost_basis_floor_usd r5_chain_tolerance_sol freshness_days; do
  jassert "${WORK}/health.json" "v.thresholds && typeof v.thresholds['${key}'] === 'number'" \
    || fail 1 "health thresholds without secrets" "missing threshold ${key}"
done
jassert "${WORK}/health.json" "v.status === 'ok'" || fail 1 "health thresholds without secrets" "status is not ok"
jassert "${WORK}/health.json" "Array.isArray(v.warnings) && v.warnings.some((w) => w === 'unresolved_listings:16')" || fail 1 "health thresholds without secrets" "missing unresolved_listings warning"
if grep -q "x-cg-pro-api-key" "${WORK}/health.json"; then
  fail 1 "health thresholds without secrets" "health body leaks x-cg-pro-api-key"
fi
if grep -q "api_key" "${WORK}/health.json"; then
  fail 1 "health thresholds without secrets" "health body leaks api_key"
fi
pass 1 "health thresholds without secrets"

# ---- P02 entities matrix: sorted names, honest denominators ----
# 8 recorded entities + 4 acceptance-* synthetics = 12 tracked;
# 16 unresolved listings from the frozen watch runs => 28 listed.

http_get_to "/entities" "${WORK}/entities.json"
[ "${HTTP_CODE}" = "200" ] || fail 2 "entities matrix with denominators" "status ${HTTP_CODE}"
jassert "${WORK}/entities.json" "v.coin === 'solana'" || fail 2 "entities matrix with denominators" "coin is not solana"
jassert "${WORK}/entities.json" "v.denominators && v.denominators.tracked === 12" || fail 2 "entities matrix with denominators" "tracked != 12"
jassert "${WORK}/entities.json" "v.denominators && v.denominators.listed === 28" || fail 2 "entities matrix with denominators" "listed != 28"
jassert "${WORK}/entities.json" "v.denominators && v.denominators.with_treasury_address === 0" || fail 2 "entities matrix with denominators" "with_treasury_address != 0"
jassert "${WORK}/entities.json" "v.denominators && v.denominators.enumeration_complete === true" || fail 2 "entities matrix with denominators" "enumeration_complete should be true"
jassert "${WORK}/entities.json" "Array.isArray(v.entities) && v.entities.length === 12" || fail 2 "entities matrix with denominators" "entities length != 12"
jassert "${WORK}/entities.json" "v.entities.map((e) => e.name).join('\u0000') === [...v.entities.map((e) => e.name)].sort().join('\u0000')" \
  || fail 2 "entities matrix with denominators" "names not sorted"
pass 2 "entities matrix with denominators"

# ---- P03 clean synthetic: reconciled, R1 pass, https evidence ----

http_get_to "/verdict/acceptance-clean" "${WORK}/clean.json"
[ "${HTTP_CODE}" = "200" ] || fail 3 "clean verdict reconciled" "status ${HTTP_CODE}"
jassert "${WORK}/clean.json" "v.verdict === 'reconciled'" || fail 3 "clean verdict reconciled" "verdict != reconciled"
jassert "${WORK}/clean.json" "v.rules.some((r) => r.id === 'R1' && r.result === 'pass')" || fail 3 "clean verdict reconciled" "R1 did not pass"
jassert "${WORK}/clean.json" "Array.isArray(v.evidence) && v.evidence.every((e) => typeof e.source_url === 'string' && e.source_url.length > 0 && e.source_url.startsWith('https://'))" \
  || fail 3 "clean verdict reconciled" "evidence source_url not all non-empty https"
pass 3 "clean verdict reconciled"

# ---- P04 recorded witness: forward-industries anomalous, R1 fire ----

http_get_to "/verdict/forward-industries" "${WORK}/forward.json"
[ "${HTTP_CODE}" = "200" ] || fail 4 "recorded witness anomalous" "status ${HTTP_CODE}"
jassert "${WORK}/forward.json" "v.verdict === 'anomalous'" || fail 4 "recorded witness anomalous" "verdict != anomalous"
jassert "${WORK}/forward.json" "v.rules.some((r) => r.id === 'R1' && r.result === 'fire')" || fail 4 "recorded witness anomalous" "R1 did not fire"
jassert "${WORK}/forward.json" "Array.isArray(v.evidence) && v.evidence.length > 0 && v.evidence.every((e) => typeof e.source_url === 'string' && e.source_url.length > 0 && e.source_url.startsWith('https://'))" \
  || fail 4 "recorded witness anomalous" "evidence source_url not all non-empty https"
RECORDED_HASH="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf-8")).snapshot.hash)' "${WORK}/forward.json")"
pass 4 "recorded witness anomalous"

# ---- P05 empty trail: unverifiable, never reconciled, R4 fire ----

http_get_to "/verdict/acceptance-empty" "${WORK}/empty.json"
[ "${HTTP_CODE}" = "200" ] || fail 5 "empty trail unverifiable" "status ${HTTP_CODE}"
jassert "${WORK}/empty.json" "v.verdict === 'unverifiable'" || fail 5 "empty trail unverifiable" "verdict != unverifiable"
jassert "${WORK}/empty.json" "v.rules.some((r) => r.id === 'R4' && r.result === 'fire')" || fail 5 "empty trail unverifiable" "R4 did not fire"
pass 5 "empty trail unverifiable"

# ---- P06 truncated trail: unverifiable with counts.truncated ----

http_get_to "/verdict/acceptance-truncated" "${WORK}/trunc.json"
[ "${HTTP_CODE}" = "200" ] || fail 6 "truncated trail unverifiable" "status ${HTTP_CODE}"
jassert "${WORK}/trunc.json" "v.verdict === 'unverifiable'" || fail 6 "truncated trail unverifiable" "verdict != unverifiable"
jassert "${WORK}/trunc.json" "v.counts && v.counts.truncated === true" || fail 6 "truncated trail unverifiable" "counts.truncated != true"
pass 6 "truncated trail unverifiable"

# ---- P07 replay: one recorded hash, byte-identical bodies, equal sha256 ----

http_get_to "/verdict/${RECORDED_HASH}" "${WORK}/replay1.json" "${WORK}/replay1.hdr"
[ "${HTTP_CODE}" = "200" ] || fail 7 "replay byte-identical" "first status ${HTTP_CODE}"
http_get_to "/verdict/${RECORDED_HASH}" "${WORK}/replay2.json"
[ "${HTTP_CODE}" = "200" ] || fail 7 "replay byte-identical" "second status ${HTTP_CODE}"
cmp -s "${WORK}/replay1.json" "${WORK}/replay2.json" || fail 7 "replay byte-identical" "bodies differ"
SHA1="$(node -e 'const c=require("crypto");const fs=require("fs");process.stdout.write("sha256:"+c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "${WORK}/replay1.json")"
SHA2="$(node -e 'const c=require("crypto");const fs=require("fs");process.stdout.write("sha256:"+c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "${WORK}/replay2.json")"
[ "${SHA1}" = "${SHA2}" ] || fail 7 "replay byte-identical" "sha256 differs"
grep -qi "immutable" "${WORK}/replay1.hdr" || fail 7 "replay byte-identical" "missing immutable cache header"
pass 7 "replay byte-identical"

# ---- P08 tamper: 500 replay_mismatch without the tampered bytes, then restore ----

TAMPER_ORIG="$(db_exec 'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(process.env.DB_PATH); try { const row = db.prepare("SELECT verdict_json AS j FROM verdicts WHERE hash = ?").get(process.argv[1]); process.stdout.write(row.j); } finally { db.close(); }' "${EMPTY_HASH}")"
db_exec 'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(process.env.DB_PATH); try { db.exec(`UPDATE verdicts SET verdict_json = \x27{"tampered":true}\x27 WHERE hash = \x27${process.argv[1]}\x27`); } finally { db.close(); }' "${EMPTY_HASH}"
http_get_to "/verdict/${EMPTY_HASH}" "${WORK}/tamper.json"
[ "${HTTP_CODE}" = "500" ] || fail 8 "replay_mismatch on tamper" "status ${HTTP_CODE}, want 500"
jassert "${WORK}/tamper.json" "v.error && v.error.code === 'replay_mismatch'" || fail 8 "replay_mismatch on tamper" "code != replay_mismatch"
if grep -q "tampered" "${WORK}/tamper.json"; then
  fail 8 "replay_mismatch on tamper" "tampered bytes leaked in 500 body"
fi
printf '%s' "${TAMPER_ORIG}" >"${WORK}/tamper_orig.json"
db_exec 'import { DatabaseSync } from "node:sqlite"; import fs from "node:fs"; const db = new DatabaseSync(process.env.DB_PATH); try { const orig = fs.readFileSync(process.argv[2], "utf-8"); db.prepare("UPDATE verdicts SET verdict_json = ? WHERE hash = ?").run(orig, process.argv[1]); } finally { db.close(); }' "${EMPTY_HASH}" "${WORK}/tamper_orig.json"
http_get_to "/verdict/${EMPTY_HASH}" "${WORK}/tamper_restored.json"
[ "${HTTP_CODE}" = "200" ] || fail 8 "replay_mismatch on tamper" "restore check status ${HTTP_CODE}"
pass 8 "replay_mismatch on tamper"

# ---- P09 validation: 400/404 shapes for entities and hashes ----

http_get_to "/verdict/BAD_ID!!" "${WORK}/bad_entity.json"
[ "${HTTP_CODE}" = "400" ] || fail 9 "validation error shapes" "BAD_ID status ${HTTP_CODE}"
jassert "${WORK}/bad_entity.json" "v.error && v.error.code === 'invalid_entity_id'" || fail 9 "validation error shapes" "code != invalid_entity_id"
http_get_to "/verdict/no-such-entity-xyz" "${WORK}/unknown_entity.json"
[ "${HTTP_CODE}" = "404" ] || fail 9 "validation error shapes" "unknown entity status ${HTTP_CODE}"
jassert "${WORK}/unknown_entity.json" "v.error && v.error.code === 'unknown_entity'" || fail 9 "validation error shapes" "code != unknown_entity"
http_get_to "/verdict/sha256:zzzz" "${WORK}/bad_hash.json"
[ "${HTTP_CODE}" = "400" ] || fail 9 "validation error shapes" "bad hash status ${HTTP_CODE}"
jassert "${WORK}/bad_hash.json" "v.error && v.error.code === 'invalid_hash'" || fail 9 "validation error shapes" "code != invalid_hash"
http_get_to "/verdict/sha256:0000000000000000000000000000000000000000000000000000000000000000" "${WORK}/unknown_hash.json"
[ "${HTTP_CODE}" = "404" ] || fail 9 "validation error shapes" "unknown hash status ${HTTP_CODE}"
jassert "${WORK}/unknown_hash.json" "v.error && v.error.code === 'unknown_hash'" || fail 9 "validation error shapes" "code != unknown_hash"
pass 9 "validation error shapes"

# ---- P10 report: denominators, thresholds, disclaimer, escaped XSS ----

http_get_to "/report" "${WORK}/report.html" "${WORK}/report.hdr"
[ "${HTTP_CODE}" = "200" ] || fail 10 "report denominators and disclaimer" "status ${HTTP_CODE}"
grep -q "text/html" "${WORK}/report.hdr" || fail 10 "report denominators and disclaimer" "content-type is not text/html"
grep -q "12 of 28" "${WORK}/report.html" || fail 10 "report denominators and disclaimer" "missing 12 of 28 denominators"
grep -q "16 of 28" "${WORK}/report.html" || fail 10 "report denominators and disclaimer" "missing 16 of 28 unresolved note"
grep -q "0 of 12" "${WORK}/report.html" || fail 10 "report denominators and disclaimer" "missing 0 of 12 tracked treasury-address denominator"
if grep -q "lower bound" "${WORK}/report.html"; then
  fail 10 "report denominators and disclaimer" "false lower-bound warning on a complete enumeration"
fi
for key in r1_balance_tolerance r2_price_band r3_cost_basis_tolerance r3_cost_basis_floor_usd r5_chain_tolerance_sol freshness_days; do
  grep -q "${key}" "${WORK}/report.html" || fail 10 "report denominators and disclaimer" "missing threshold ${key}"
done
grep -q "FOOTING compares arithmetic" "${WORK}/report.html" || fail 10 "report denominators and disclaimer" "missing disclaimer sentence"
grep -q "not affiliated with Coingecko" "${WORK}/report.html" || fail 10 "report denominators and disclaimer" "missing non-affiliation"
grep -q "&lt;script&gt;" "${WORK}/report.html" || fail 10 "report denominators and disclaimer" "missing escaped script tag"
if grep -q "<script>alert" "${WORK}/report.html"; then
  fail 10 "report denominators and disclaimer" "raw script tag leaked into report"
fi
pass 10 "report denominators and disclaimer"

# ---- P11 MCP: initialize, tools/list, tools/call known + unknown ----

MCP() {
  curl -sS -o "$2" -w '%{http_code}' -X POST "${BASE}/mcp" -H 'content-type: application/json' -d "$1" >"$3"
}
MCP '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}' "${WORK}/mcp_init.json" "${WORK}/mcp_init.code" >/dev/null
[ "$(cat "${WORK}/mcp_init.code")" = "200" ] || fail 11 "mcp check_treasury" "initialize status $(cat "${WORK}/mcp_init.code")"
jassert "${WORK}/mcp_init.json" "typeof v.result.protocolVersion === 'string'" || fail 11 "mcp check_treasury" "missing protocolVersion"
jassert "${WORK}/mcp_init.json" "v.result.serverInfo && v.result.serverInfo.name === 'footing'" || fail 11 "mcp check_treasury" "serverInfo.name != footing"
MCP '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' "${WORK}/mcp_list.json" "${WORK}/mcp_list.code" >/dev/null
[ "$(cat "${WORK}/mcp_list.code")" = "200" ] || fail 11 "mcp check_treasury" "tools/list status $(cat "${WORK}/mcp_list.code")"
grep -q "check_treasury" "${WORK}/mcp_list.json" || fail 11 "mcp check_treasury" "tools/list missing check_treasury"
MCP '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"check_treasury","arguments":{"entity":"acceptance-clean"}}}' "${WORK}/mcp_call.json" "${WORK}/mcp_call.code" >/dev/null
[ "$(cat "${WORK}/mcp_call.code")" = "200" ] || fail 11 "mcp check_treasury" "tools/call status $(cat "${WORK}/mcp_call.code")"
jassert "${WORK}/mcp_call.json" "v.result && v.result.isError === false" || fail 11 "mcp check_treasury" "known entity isError != false"
jassert "${WORK}/mcp_call.json" "v.result && v.result.structuredContent && v.result.structuredContent.verdict === 'reconciled'" \
  || fail 11 "mcp check_treasury" "known entity verdict != reconciled"
MCP '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"check_treasury","arguments":{"entity":"no-such-entity-xyz"}}}' "${WORK}/mcp_unknown.json" "${WORK}/mcp_unknown.code" >/dev/null
[ "$(cat "${WORK}/mcp_unknown.code")" = "200" ] || fail 11 "mcp check_treasury" "unknown entity status $(cat "${WORK}/mcp_unknown.code")"
jassert "${WORK}/mcp_unknown.json" "v.result && v.result.isError === true" || fail 11 "mcp check_treasury" "unknown entity isError != true"
pass 11 "mcp check_treasury"

# ---- P12 CLI parity: entities/verdict/replay/report exits, byte parity, exit codes ----

node dist/cli.js entities --db "${DB}" >/dev/null || fail 12 "cli parity and exit codes" "entities exit $?"
node dist/cli.js verdict acceptance-clean --db "${DB}" >/dev/null || fail 12 "cli parity and exit codes" "verdict exit $?"
http_get_to "/verdict/${CLEAN_HASH}" "${WORK}/cli_http.json"
[ "${HTTP_CODE}" = "200" ] || fail 12 "cli parity and exit codes" "http replay status ${HTTP_CODE}"
node dist/cli.js replay "${CLEAN_HASH}" --db "${DB}" >"${WORK}/cli_replay.txt" || fail 12 "cli parity and exit codes" "replay exit $?"
[ "$(cat "${WORK}/cli_replay.txt")" = "$(cat "${WORK}/cli_http.json")" ] || fail 12 "cli parity and exit codes" "cli replay bytes differ from http"
node dist/cli.js report --db "${DB}" >/dev/null || fail 12 "cli parity and exit codes" "report exit $?"
CODE=0; node dist/cli.js verdict BAD_ID!! --db "${DB}" >/dev/null 2>&1 || CODE=$?
[ "${CODE}" = "2" ] || fail 12 "cli parity and exit codes" "malformed entity exit ${CODE}, want 2"
CODE=0; node dist/cli.js replay sha256:zzzz --db "${DB}" >/dev/null 2>&1 || CODE=$?
[ "${CODE}" = "2" ] || fail 12 "cli parity and exit codes" "malformed hash exit ${CODE}, want 2"
CODE=0; node dist/cli.js verdict no-such-entity-xyz --db "${DB}" >/dev/null 2>&1 || CODE=$?
[ "${CODE}" = "3" ] || fail 12 "cli parity and exit codes" "unknown entity exit ${CODE}, want 3"
CLI_TAMPER_ORIG="$(db_exec 'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(process.env.DB_PATH); try { const row = db.prepare("SELECT verdict_json AS j FROM verdicts WHERE hash = ?").get(process.argv[1]); process.stdout.write(row.j); } finally { db.close(); }' "${TRUNC_HASH}")"
db_exec 'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(process.env.DB_PATH); try { db.exec(`UPDATE verdicts SET verdict_json = \x27{"tampered":true}\x27 WHERE hash = \x27${process.argv[1]}\x27`); } finally { db.close(); }' "${TRUNC_HASH}"
CODE=0; node dist/cli.js replay "${TRUNC_HASH}" --db "${DB}" >/dev/null 2>&1 || CODE=$?
[ "${CODE}" = "4" ] || fail 12 "cli parity and exit codes" "tampered replay exit ${CODE}, want 4"
printf '%s' "${CLI_TAMPER_ORIG}" >"${WORK}/cli_tamper_orig.json"
db_exec 'import { DatabaseSync } from "node:sqlite"; import fs from "node:fs"; const db = new DatabaseSync(process.env.DB_PATH); try { const orig = fs.readFileSync(process.argv[2], "utf-8"); db.prepare("UPDATE verdicts SET verdict_json = ? WHERE hash = ?").run(orig, process.argv[1]); } finally { db.close(); }' "${TRUNC_HASH}" "${WORK}/cli_tamper_orig.json"
node dist/cli.js replay "${TRUNC_HASH}" --db "${DB}" >/dev/null || fail 12 "cli parity and exit codes" "restore check replay failed"
pass 12 "cli parity and exit codes"

# ---- P13 idempotency: frozen-clock watch adds runs, never snapshots/verdicts ----

BEFORE="$(db_count)"
node dist/cli.js watch --once --fixture-dir fixtures/recorded --clock "${CLOCK}" --db "${DB}" >/dev/null \
  || fail 13 "watch idempotency frozen clock" "first watch exit $?"
node dist/cli.js watch --once --fixture-dir fixtures/recorded --clock "${CLOCK}" --db "${DB}" >/dev/null \
  || fail 13 "watch idempotency frozen clock" "second watch exit $?"
AFTER="$(db_count)"
node -e '
const before = JSON.parse(process.argv[1]);
const after = JSON.parse(process.argv[2]);
if (after.snapshots !== before.snapshots) { console.error(`snapshots ${before.snapshots} -> ${after.snapshots}`); process.exit(1); }
if (after.verdicts !== before.verdicts) { console.error(`verdicts ${before.verdicts} -> ${after.verdicts}`); process.exit(1); }
if (after.runs !== before.runs + 2) { console.error(`runs ${before.runs} -> ${after.runs}, want +2`); process.exit(1); }' \
  "${BEFORE}" "${AFTER}" || fail 13 "watch idempotency frozen clock" "row counts moved (see stderr)"
pass 13 "watch idempotency frozen clock"

# ---- P14 R5 fail-closed: seeded exodus unavailable + crafted matrix ----

http_get_to "/verdict/exodus-movement" "${WORK}/exodus.json"
[ "${HTTP_CODE}" = "200" ] || fail 14 "r5 fail-closed matrix" "status ${HTTP_CODE}"
jassert "${WORK}/exodus.json" "v.rules.some((r) => r.id === 'R5' && r.result === 'unavailable')" \
  || fail 14 "r5 fail-closed matrix" "seeded exodus R5 is not unavailable"
cat >"${WORK}/r5matrix.ts" <<EOF
import { evaluateAllRules } from "${ROOT}/src/rules/index.ts";
import { classify } from "${ROOT}/src/domain/verdict.ts";
import { fixtureSnapshotClean } from "${ROOT}/tests/fixtures.ts";

const base = fixtureSnapshotClean();
const r5 = (s: typeof base): string =>
  (evaluateAllRules(s).find((r) => r.id === "R5") as { result: string }).result;
const addr = "11111111111111111111111111111111";
// 1. no published address -> unavailable, never degrading on its own.
const noAddr = r5(base);
// 2. address present but the chain read errored -> fail closed to unverifiable.
const errSnap = {
  ...base,
  chain: { status: "error" as const, address: addr, total_lamports: null, slot: null },
};
const errVerdict = classify(errSnap, evaluateAllRules(errSnap));
// 3. onchain total within tolerance -> R5 pass.
const matchSnap = {
  ...base,
  chain: { status: "ok" as const, address: addr, total_lamports: "20000000000", slot: 1 },
};
const match = r5(matchSnap);
// 4. onchain total beyond tolerance -> R5 fire.
const mismatchSnap = {
  ...base,
  chain: { status: "ok" as const, address: addr, total_lamports: "1000000000", slot: 1 },
};
const mismatch = r5(mismatchSnap);
process.stdout.write(JSON.stringify({ noAddr, errVerdict, match, mismatch }));
EOF
R5_JSON="$(node "${TSX_CLI}" "${WORK}/r5matrix.ts")"
[ "$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).noAddr)' "${R5_JSON}")" = "unavailable" ] \
  || fail 14 "r5 fail-closed matrix" "no-address R5 != unavailable"
[ "$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).errVerdict)' "${R5_JSON}")" = "unverifiable" ] \
  || fail 14 "r5 fail-closed matrix" "chain-error verdict != unverifiable"
[ "$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).match)' "${R5_JSON}")" = "pass" ] \
  || fail 14 "r5 fail-closed matrix" "matching onchain R5 != pass"
[ "$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).mismatch)' "${R5_JSON}")" = "fire" ] \
  || fail 14 "r5 fail-closed matrix" "mismatched onchain R5 != fire"
pass 14 "r5 fail-closed matrix"

# ---- P15 guards: offline suite, forbidden deps, header-only key ----

if (npm ls --omit=dev 2>/dev/null; cat package.json) | grep -Ei "openai|anthropic|typeorm|prisma|react|vue|chart" >/dev/null; then
  fail 15 "offline guards and key hygiene" "forbidden dependency present"
fi
grep -q "x-cg-pro-api-key" src/clients/coingecko.ts || fail 15 "offline guards and key hygiene" "missing x-cg-pro-api-key header usage"
grep -q "redactUrl(" src/clients/coingecko.ts || fail 15 "offline guards and key hygiene" "missing redactUrl usage"
if grep -q "searchParams.set([^)]*[Kk]ey" src/clients/coingecko.ts; then
  fail 15 "offline guards and key hygiene" "key travels in query string"
fi
# NOTE: the suite itself must run WITHOUT FOOTING_SKIP_DOTENV (tests/unit/env.test.ts
# exercises dotenv loading explicitly), but still without operator keys.
if unshare -n true 2>/dev/null; then
  if ! env -u FOOTING_SKIP_DOTENV unshare -n npm test >"${WORK}/vitest.log" 2>&1; then
    tail -40 "${WORK}/vitest.log" >&2
    fail 15 "offline guards and key hygiene" "vitest run failed under unshare -n"
  fi
else
  if ! env -u FOOTING_SKIP_DOTENV -u COINGECKO_API_KEY -u SOLANA_RPC_URL npm test >"${WORK}/vitest.log" 2>&1; then
    tail -40 "${WORK}/vitest.log" >&2
    fail 15 "offline guards and key hygiene" "vitest run failed without keys"
  fi
fi
pass 15 "offline guards and key hygiene"

printf 'acceptance: 15/15 PASS\n'
