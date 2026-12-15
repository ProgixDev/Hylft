#!/usr/bin/env bash
# Runs the offline-mode SQL tests against a throwaway local Postgres
# (needs postgres/initdb/psql on PATH, e.g. `brew install postgresql@16`).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
tmp="$(mktemp -d)"
port="${PGTEST_PORT:-54329}"
trap 'pg_ctl -D "$tmp/data" stop -m fast >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT

initdb -D "$tmp/data" -U postgres -A trust >/dev/null
pg_ctl -D "$tmp/data" -o "-p $port -k '' -c listen_addresses=127.0.0.1" -l "$tmp/log" -w start >/dev/null

run() { psql -h 127.0.0.1 -p "$port" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
run -f "$here/offline_fixture.sql"
run -f "$root/supabase/migrations/20261215090000_offline_idempotent_writes.sql"
run -f "$root/supabase/migrations/20261215090000_offline_idempotent_writes.sql" 2>/dev/null # re-runnable
run -f "$here/offline_idempotent_writes.test.sql"
