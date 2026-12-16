#!/bin/sh
# Nightly dump of every product database to /opt/apps/backups (root only), keeping 14 days.
set -eu
cd /opt/apps
umask 077
mkdir -p backups
stamp=$(date -u +%Y%m%dT%H%M%SZ)
for db in klyro stakesync; do
  docker compose exec -T postgres pg_dump -U postgres --format=custom "$db" > "backups/$db-$stamp.dump.tmp"
  mv "backups/$db-$stamp.dump.tmp" "backups/$db-$stamp.dump"
done
find backups -name '*.dump' -mtime +14 -delete
