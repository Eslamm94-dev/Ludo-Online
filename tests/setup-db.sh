#!/usr/bin/env bash
# Creates a throwaway local Postgres database that imitates the parts of Supabase schema.sql relies on.
# Usage: DB=postgres://postgres@localhost:5432/postgres bash setup-db.sh
set -euo pipefail
cd "$(dirname "$0")"
DB="${DB:-postgres://postgres@localhost:5432/postgres}"
psql "$DB" -q -v ON_ERROR_STOP=1 -c 'drop database if exists ludo' -c 'create database ludo'
L="${DB%/*}/ludo"
psql "$L" -q -v ON_ERROR_STOP=1 -f supabase-stub.sql
psql "$L" -q -v ON_ERROR_STOP=1 -f ../supabase/schema.sql
psql "$L" -q -v ON_ERROR_STOP=1 -f ../supabase/schema.sql   # must be safe to run twice
psql "$L" -q -v ON_ERROR_STOP=1 -f test-triggers.sql
echo "database ready"
