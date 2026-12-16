# Off-site database backup

The nightly dump (`backup-db.sh`) keeps 14 days on the same server. If the server is lost, so are the backups. This adds an
encrypted copy somewhere else, plus a way to prove it restores.

## One-time setup (needs you)
1. Pick a place: Backblaze B2, Cloudflare R2 or any S3 bucket, or a second VPS over SFTP. Create a bucket and an access key that can write it.
2. On your own computer: `age-keygen -o klyro-backup.key`. Put the file in your password manager and keep a printed copy. Never put it on the server. Note the public key line (`age1…`).
3. On the server: install `age` and `rclone` (`apt install age rclone`), run `rclone config` once for the remote, then create `/opt/apps/env/offsite.env` (chmod 600) as described at the top of `offsite-backup.sh`.
4. Copy `offsite-backup.sh` to `/opt/apps/` (chmod 700). Run it once by hand and check the remote.
5. Schedule it after the nightly dump: a systemd timer at 03:10 UTC next to `db-backup.timer`, or add `&& /opt/apps/offsite-backup.sh` to the end of the dump service.

## Prove it works (do this once, then every few months)
On your own computer: `./restore-check.sh <remote:path/klyro-….dump.age> klyro-backup.key`. It restores into a throwaway database and prints row counts. A backup nobody has restored is only a hope.

## What the script refuses to do quietly
It fails loudly (and calls `OFFSITE_ALERT_URL` if set) when: a tool is missing, no dump exists, the newest dump is more than 26 hours old (the nightly job has stopped), the upload fails, or the remote copy does not match.
