#!/bin/sh
# Encrypts the newest nightly database dumps and copies them off the server, then checks the copy.
# Run after backup-db.sh (the nightly timer). Needs `age` and `rclone` on the server and /opt/apps/env/offsite.env:
#
#   OFFSITE_REMOTE=b2:klyro-backups/db        # any rclone remote:path (S3, Backblaze B2, R2, a second VPS over SFTP)
#   OFFSITE_AGE_RECIPIENT=age1...             # PUBLIC key. Keep the private key OFF this server (password manager + a printed copy).
#   OFFSITE_KEEP_DAYS=30                      # how long copies stay in the remote
#   OFFSITE_ALERT_URL=                        # optional: a URL that is called with a short message when something fails
#
# The server can write backups but cannot read them back: only the holder of the private key can decrypt.
set -eu
umask 077
ENV_FILE=${OFFSITE_ENV:-/opt/apps/env/offsite.env}
BACKUPS=${BACKUPS_DIR:-/opt/apps/backups}
[ -r "$ENV_FILE" ] || { echo "missing $ENV_FILE" >&2; exit 2; }
# shellcheck disable=SC1090
. "$ENV_FILE"
: "${OFFSITE_REMOTE:?set OFFSITE_REMOTE}" "${OFFSITE_AGE_RECIPIENT:?set OFFSITE_AGE_RECIPIENT}"
KEEP=${OFFSITE_KEEP_DAYS:-30}

alert() {
  echo "offsite backup FAILED: $1" >&2
  if [ -n "${OFFSITE_ALERT_URL:-}" ]; then curl -fsS -m 20 --data-urlencode "text=offsite backup failed on $(hostname): $1" "$OFFSITE_ALERT_URL" >/dev/null 2>&1 || true; fi
  exit 1
}
command -v age >/dev/null || alert "age is not installed"
command -v rclone >/dev/null || alert "rclone is not installed"

work=$(mktemp -d)
[ -n "$work" ] && [ -d "$work" ] || alert "could not make a temporary folder"
trap 'rm -rf "${work:?}"' EXIT
sent=0
for db in klyro stakesync; do
  # The newest dump of each database, and only if it is recent: a stale one means the nightly dump itself has stopped.
  f=$(ls -1t "$BACKUPS/$db"-*.dump 2>/dev/null | head -n 1 || true)
  [ -n "$f" ] || alert "no $db dump found in $BACKUPS"
  [ -n "$(find "$f" -mmin -1560)" ] || alert "newest $db dump is older than 26 hours ($f)"
  name=$(basename "$f").age
  age -r "$OFFSITE_AGE_RECIPIENT" -o "$work/$name" "$f" || alert "encrypting $db failed"
  rclone copyto "$work/$name" "$OFFSITE_REMOTE/$name" --retries 3 || alert "upload of $name failed"
  # The remote's copy must match what was sent (size and hash where the remote has them).
  rclone check "$work" "$OFFSITE_REMOTE" --one-way --include "$name" >/dev/null 2>&1 || alert "$name on the remote does not match the local file"
  rm -f "${work:?}/${name:?}"
  sent=$((sent + 1))
done
# Old copies leave the remote after OFFSITE_KEEP_DAYS.
rclone delete "$OFFSITE_REMOTE" --min-age "${KEEP}d" --include "*.dump.age" >/dev/null 2>&1 || true
echo "offsite backup ok: $sent database(s) copied to $OFFSITE_REMOTE"
