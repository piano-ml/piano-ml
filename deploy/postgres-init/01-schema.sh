#!/bin/sh
# Runs once, when ./data/postgres is empty. Liquibase migrates into the pianoml schema
# (spring.liquibase.default-schema) but does not create it.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -c "CREATE SCHEMA IF NOT EXISTS pianoml AUTHORIZATION \"$POSTGRES_USER\";"
