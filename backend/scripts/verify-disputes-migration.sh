#!/usr/bin/env bash
# Verifies migrations/009_disputes_remediation.sql on real Postgres:
#   1. it applies (twice) on top of the previous schema holding legacy rows,
#   2. tests/sql/009_disputes_remediation.sql passes there,
#   3. the result is identical to a fresh install of migrations/001_schema.sql.
# Creates and drops two scratch databases; touches nothing else.
#
# Usage: PGHOST=127.0.0.1 PGPORT=54322 PGUSER=postgres PGPASSWORD=test \
#          bash backend/scripts/verify-disputes-migration.sh [base-git-ref]
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE_REF="${1:-b2f39f3c0f128b058771390d7e8d5d05af9341b7}"   # main before this change
UP=kith_verify_009_upgrade
FRESH=kith_verify_009_fresh
TMP="$(mktemp -d)"
cleanup() { dropdb --if-exists "$UP" >/dev/null 2>&1 || true; dropdb --if-exists "$FRESH" >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT
q() { psql -v ON_ERROR_STOP=1 -q -d "$1" "${@:2}"; }

git show "$BASE_REF:migrations/001_schema.sql" > "$TMP/base.sql"
dropdb --if-exists "$UP"; dropdb --if-exists "$FRESH"; createdb "$UP"; createdb "$FRESH"

q "$UP" -f "$TMP/base.sql"
q "$UP" -f backend/tests/sql/009_disputes_legacy_seed.sql
q "$UP" -f migrations/009_disputes_remediation.sql
q "$UP" -f migrations/009_disputes_remediation.sql
echo "ok: applied twice over legacy data"
q "$UP" -f backend/tests/sql/009_disputes_remediation.sql
q "$UP" -c 'DROP TABLE _legacy_009_snapshot'

q "$FRESH" -f migrations/001_schema.sql
# Compare structure. Column order, comments and blank lines are irrelevant;
# function bodies are compared as stored in the catalog.
dump() { pg_dump --schema-only --no-owner -d "$1" | grep -vE '^(--|\\(un)?restrict|$)'; }
dump "$UP" > "$TMP/upgrade.sql"; dump "$FRESH" > "$TMP/fresh.sql"
if diff -u "$TMP/upgrade.sql" "$TMP/fresh.sql"; then
  echo "ok: upgraded schema is identical to a fresh install"
else
  echo "FAIL: upgraded and fresh schemas differ" >&2; exit 1
fi
