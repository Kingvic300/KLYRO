#!/bin/bash
# One-time install on the server, from a copy of this folder:  sudo ./install.sh
# Moves Klyro onto the blue slot without stopping it. StakeSync is not touched.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd /opt/apps
stamp=$(date +%Y%m%d-%H%M%S)
cp Caddyfile "Caddyfile.before-canary-$stamp"
cp deploy.sh "deploy.sh.before-canary-$stamp"
install -m 644 "$here/compose.klyro.yml" "$here/canary.json" "$here/Caddyfile.tpl" .
install -m 755 "$here/canary.py" .
# The template must be the live Caddyfile minus Klyro's sites: show what else differs before using it.
diff <(sed '/# ---------- Klyro/,/# ---------- StakeSync/d' "Caddyfile.before-canary-$stamp") <(sed '/# ---------- Klyro/,/# ---------- StakeSync/d;/grace_period/d' Caddyfile.tpl) \
  || { echo "the server's Caddyfile differs from Caddyfile.tpl outside Klyro's sites; merge it first" >&2; exit 1; }
python3 canary.py bootstrap
install -m 755 "$here/deploy.sh" .
install -m 644 "$here/klyro-recover.service" /etc/systemd/system/
systemctl daemon-reload && systemctl enable klyro-recover
python3 canary.py status
