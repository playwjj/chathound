#!/bin/sh
# Back up a docker compose install: database dump + stored files (attachments).
# Usage (in the directory with docker-compose.yml and .env):
#   ./backup.sh [target-dir]        default ./backups
# Restore:
#   gunzip -c db-*.sql.gz | docker compose exec -T db sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" chathound'
#   docker compose run --rm -v "$PWD/backups:/b" api tar -xzf /b/files-*.tar.gz -C /data
set -eu
DIR="${1:-./backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$DIR"
docker compose exec -T db sh -c 'mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" --single-transaction --routines chathound' | gzip > "$DIR/db-$STAMP.sql.gz"
docker compose exec -T api tar -czf - -C /data files > "$DIR/files-$STAMP.tar.gz"
echo "Backup written to $DIR (db-$STAMP.sql.gz, files-$STAMP.tar.gz)"
echo "Keep .env too: SECRET_KEY is needed to read stored model keys and store credentials."
