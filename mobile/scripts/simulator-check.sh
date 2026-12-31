#!/usr/bin/env bash
# Opens the app on an iPhone simulator and fails if it does not stay open. Leaves screenshots in shots/. Runs on GitHub.
set -euo pipefail
app=xyz.usestakesync.klyro
mkdir -p shots
id=$(xcrun simctl list devices available -j | python3 -c "import json,sys;print([d['udid'] for v in json.load(sys.stdin)['devices'].values() for d in v if d['name'].startswith('iPhone')][-1])")
xcrun simctl boot "$id" || true
xcrun simctl bootstatus "$id" -b
xcrun simctl install "$id" "$1"
xcrun simctl launch "$id" "$app"
for i in 1 2 3 4; do xcrun simctl io "$id" screenshot "shots/open-$i.png"; done
sleep 12
xcrun simctl io "$id" screenshot shots/welcome.png
xcrun simctl spawn "$id" launchctl list | grep "$app" || { echo "::error::The app closed"; find ~/Library/Logs/DiagnosticReports -name 'Klyro*' -exec head -c 6000 {} \;; exit 1; }
