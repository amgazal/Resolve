#!/bin/sh
# Relay gets its own user and database, and can't read Resolve's.
set -eu
psql -v ON_ERROR_STOP=1 -v password="$RELAY_DB_PASSWORD" -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
create role relay login password :'password';
create database relay owner relay;
revoke connect on database resolve from public;
SQL
