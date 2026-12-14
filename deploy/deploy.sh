#!/bin/bash
# Forced command for the CI deploy key (see authorized_keys). GitHub Actions runs:
#   echo "$GITHUB_TOKEN" | ssh root@vps <target>
# The token arrives on stdin, is used once to pull from GHCR, and is never written to disk.
set -euo pipefail
cd /opt/apps
case "${SSH_ORIGINAL_COMMAND:-}" in
  klyro)           services="klyro-api klyro-web klyro-admin" ;;
  stakesync-api)   services="stakesync-api" ;;
  stakesync-web)   services="stakesync-web stakesync-og" ;;
  stakesync-admin) services="stakesync-admin" ;;
  *) echo "unknown deploy target" >&2; exit 2 ;;
esac
export DOCKER_CONFIG; DOCKER_CONFIG=$(mktemp -d)
trap 'rm -rf "$DOCKER_CONFIG"' EXIT
IFS= read -r token
printf '%s' "$token" | docker login ghcr.io -u ci --password-stdin >/dev/null
docker compose pull -q $services
docker logout ghcr.io >/dev/null 2>&1 || true
# Klyro, once bootstrapped: canary release with automatic rollback (canary.py). A failure here fails
# the workflow, which GitHub emails about, and the old release keeps serving.
if [ "${SSH_ORIGINAL_COMMAND}" = klyro ] && [ -f state.json ]; then
  python3 canary.py deploy
  docker image prune -f >/dev/null
  exit 0
fi
if [ "${SSH_ORIGINAL_COMMAND}" = klyro ]; then
  docker compose run --rm --no-deps -T klyro-api migrate.mjs
fi
docker compose up -d --no-deps $services
docker compose up -d caddy
docker image prune -f >/dev/null
echo "deployed: $services"
docker compose ps $services --format '{{.Service}} {{.Status}}'
