#!/bin/sh
# Proves a backup can actually be restored: decrypts one off-site copy on a machine that holds the private key, restores it
# into a throwaway Postgres container and prints row counts. Run this on your own computer, not on the server.
#
#   ./restore-check.sh <remote:path/klyro-20261210T023000Z.dump.age> <path to age private key file>
#
# Needs age, rclone (already set up for the remote) and docker. Nothing is written to the real database.
set -eu
[ $# -eq 2 ] || { echo "usage: $0 <remote:file.dump.age> <age-key-file>" >&2; exit 2; }
work=$(mktemp -d)
[ -n "$work" ] && [ -d "$work" ] || { echo "could not make a temporary folder" >&2; exit 1; }
cid=""
cleanup() { if [ -n "$cid" ]; then docker rm -f "$cid" >/dev/null 2>&1 || true; fi; rm -rf "${work:?}"; }
trap cleanup EXIT
rclone copyto "$1" "$work/backup.dump.age"
age -d -i "$2" -o "$work/backup.dump" "$work/backup.dump.age"
cid=$(docker run -d --rm -e POSTGRES_PASSWORD=restore -e POSTGRES_HOST_AUTH_METHOD=trust postgres:18-alpine)
i=0; until docker exec "$cid" pg_isready -U postgres >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 60 ] || { echo "postgres did not start" >&2; exit 1; }; sleep 1; done
docker exec "$cid" createdb -U postgres restored
docker exec -i "$cid" pg_restore -U postgres -d restored --no-owner --exit-on-error < "$work/backup.dump"
echo "restored. rows in the biggest tables:"
docker exec "$cid" psql -U postgres -d restored -At -c "select relname, n_live_tup from pg_stat_user_tables order by n_live_tup desc limit 8"
docker exec "$cid" psql -U postgres -d restored -At -c "select 'migrations applied: ' || count(*) from schema_migrations" 2>/dev/null || true
echo "RESTORE OK"
