# Canary deploys for Klyro

One server, Docker Compose, Caddy. `canary.py` releases into the idle slot (blue or green), checks it,
moves API traffic over in steps (5, 10, 25, 50, 75, 100%), switches the web apps, watches, then updates
the one worker. Any failure sends all traffic back to the stable slot by itself.

## Install (once)

Nothing here is live until this runs. Until then `/opt/apps/deploy.sh` deploys as before.

    scp -r deploy root@<server>:/root/klyro-deploy
    ssh root@<server> /root/klyro-deploy/install.sh

It backs up `Caddyfile` and `deploy.sh`, starts the blue slot beside the running containers, routes to
it, then stops the old ones. It needs free memory for a second API (512 MB limit) during a deploy, and
for the worker. To undo: restore the two backups, `docker compose up -d klyro-api klyro-web klyro-admin caddy`,
reload Caddy, and remove `state.json`.

## Use (on the server, in /opt/apps)

    python3 canary.py status      # versions, traffic, stage, history
    python3 canary.py rollback    # back to the previous release
    python3 canary.py recover     # after an interrupted deploy; also runs at boot and before each deploy

Each check and traffic change is one JSON line in the workflow log. A failed deploy fails the GitHub
workflow, keeps the logs in `/opt/apps/failed/`, and posts to `notify_url` (or `NOTIFY_URL`) if set.
Stages, windows and thresholds are in `canary.json`.

## Migrations

They run before the candidate starts, while the old release serves, so they must only add (expand).
Drop or rename in a later release, marked `-- contract: <why>`. The safety workflow enforces this.
A rollback never undoes a migration.

## Test

    cd deploy && python3 -m unittest test_canary   # logic, no Docker
    python3 deploy/demo/run.py                     # real containers and Caddy, broken releases on purpose

## Limits

- A proxy reload can drop a connection that is just arriving: the demo saw 1 such request in some runs,
  out of about 30,000. Others had none.
- A candidate that only fails on real traffic serves its share until the checks trip (seconds).
- Migrations, Postgres, Redis and Caddy are single and shared; this does not protect against their failure.
- Database checks are the readiness endpoint (database and Redis). Smoke tests are read-only; no payment is sent.
