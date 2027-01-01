#!/bin/bash
# Run the app on an iPhone simulator: the screens with sample recordings, and an export.
# Needs a Mac with Xcode, and maestro.
#   scripts/check_iphone.sh Limitful.app pictures/
set -euo pipefail
app=$(cd "$1" && pwd)
mkdir -p "$2"; out=$(cd "$2" && pwd)
flows=$(cd "$(dirname "$0")/../.maestro" && pwd)
id=ai.limitful.app
export MAESTRO_DRIVER_STARTUP_TIMEOUT=600000 # the first start on GitHub's machines takes minutes

phone=$(xcrun simctl list devices available -j | python3 -c "
import json, sys
found = [d for each in json.load(sys.stdin)['devices'].values() for d in each if d['name'].startswith('iPhone')]
print(sorted(found, key=lambda d: 'Pro Max' not in d['name'])[0]['udid'])")
# On GitHub's machine, not yours: Spotlight indexes the whole simulator while it starts.
[ -z "${GITHUB_ACTIONS:-}" ] || sudo mdutil -a -i off > /dev/null
date +%T
xcrun simctl boot "$phone"
xcrun simctl bootstatus "$phone" | tail -1
# The app needs neither of these, and they keep the simulator busiest: push messages, and widgets.
for service in apsd chronod; do
  xcrun simctl spawn "$phone" launchctl bootout system/com.apple.$service || echo "$service was not stopped"
done
xcrun simctl install "$phone" "$app"

# A simulator that has just started for the first time keeps the whole machine busy for a while,
# and taps time out. Begin once some of the machine is free, or after two minutes.
for _ in $(seq 12); do
  now=$(top -l 2 -s 8 -n 6 -o cpu -stats cpu,command | awk '/^Processes/ {n++} n == 2')
  idle=$(echo "$now" | sed -nE 's/.* ([0-9]+)\.[0-9]+% idle.*/\1/p')
  echo "$(date +%T) $(echo "$now" | grep "^CPU usage"), $(echo "$now" | grep -oE "^Processes: [0-9]+"), busiest: $(echo "$now" | tail -6 | tr -s ' \n' ' ')"
  [ "${idle:-0}" -ge 15 ] && break
done

cd "$out"
maestro --device "$phone" test --debug-output debug "$flows/walk.yaml" || {
  xcrun simctl io "$phone" screenshot failed.png
  maestro --device "$phone" hierarchy | grep -oE '"(text|accessibilityText)" *: *"[^"]+"'
  exit 1
}
python3 "$flows/../scripts/check_export.py" "$(xcrun simctl get_app_container "$phone" $id data)"/Library/Caches/share/*.zip
