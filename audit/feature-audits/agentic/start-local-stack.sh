#!/usr/bin/env bash
# Local, throwaway services for the audit suite. Never points at anything remote.
#   Postgres 16 on 127.0.0.1:54322, Redis on 63790,
#   PostgREST on 3002 behind the repo's /rest/v1 proxy on 3001.
# Usage: POSTGREST_BIN=/path/to/postgrest ./start-local-stack.sh [max-rows]
# Pass 1000 to mirror the row cap a default Supabase project applies.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
WORK="${KITH_AUDIT_WORK:-/tmp/kithpg}"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/16/bin}"
POSTGREST_BIN="${POSTGREST_BIN:-postgrest}"
MAX_ROWS="${1:-}"

mkdir -p "$WORK"
run_pg() { if [ "$(id -u)" = 0 ]; then chown -R postgres "$WORK"; su postgres -c "$*"; else bash -c "$*"; fi; }

if [ ! -d "$WORK/data" ]; then
  run_pg "$PG_BIN/initdb -D $WORK/data -U postgres --auth=trust >/dev/null"
  FRESH=1
fi
pg_isready -q -h 127.0.0.1 -p 54322 || run_pg "$PG_BIN/pg_ctl -D $WORK/data -o '-p 54322 -c listen_addresses=127.0.0.1 -k $WORK' -l $WORK/pg.log start >/dev/null"
until pg_isready -q -h 127.0.0.1 -p 54322; do sleep 0.3; done
if [ "${FRESH:-0}" = 1 ]; then
  psql -q -h 127.0.0.1 -p 54322 -U postgres -c "alter user postgres password 'test'" -c "create database kith_test"
  psql -q -h 127.0.0.1 -p 54322 -U postgres -d kith_test -v ON_ERROR_STOP=1 -f "$REPO/migrations/001_schema.sql" >/dev/null
fi

redis-cli -p 63790 ping >/dev/null 2>&1 || redis-server --port 63790 --daemonize yes --save '' --appendonly no >/dev/null

cat > "$WORK/postgrest.conf" <<EOF
db-uri = "postgres://postgres:test@127.0.0.1:54322/kith_test"
db-schemas = "public"
db-anon-role = "postgres"
jwt-secret = "test-jwt-secret-at-least-32-characters-long"
server-port = 3002
server-host = "127.0.0.1"
EOF
[ -n "$MAX_ROWS" ] && echo "db-max-rows = $MAX_ROWS" >> "$WORK/postgrest.conf"

# Restart only the two processes this script itself started before.
for name in postgrest proxy; do
  [ -f "$WORK/$name.pid" ] && kill "$(cat "$WORK/$name.pid")" 2>/dev/null || true
done
sleep 1
nohup "$POSTGREST_BIN" "$WORK/postgrest.conf" > "$WORK/postgrest.log" 2>&1 & echo $! > "$WORK/postgrest.pid"
nohup node "$REPO/backend/scripts/local-test-stack/pgrst-proxy.js" > "$WORK/proxy.log" 2>&1 & echo $! > "$WORK/proxy.pid"
until curl -sf -o /dev/null "http://127.0.0.1:3001/rest/v1/workspaces?limit=1"; do sleep 0.3; done
echo "stack up (max-rows: ${MAX_ROWS:-unlimited})"
