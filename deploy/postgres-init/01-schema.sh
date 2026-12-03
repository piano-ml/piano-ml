#!/bin/sh
# Runs once, when ./data/postgres is empty. Liquibase migrates into the pianoml schema
# (spring.liquibase.default-schema) but does not create it.
# pg_stat_statements: query statistics (loaded by postgresql.conf).
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -c "CREATE SCHEMA IF NOT EXISTS pianoml AUTHORIZATION \"$POSTGRES_USER\";" \
  -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements SCHEMA public;"
