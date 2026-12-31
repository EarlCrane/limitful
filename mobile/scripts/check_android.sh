#!/bin/bash
# Run the app on a connected emulator: the screens with sample recordings, then whether it
# keeps working off screen. There is no pendant here, so only the service and the timers are
# checked, not a transfer. Needs maestro, sqlite3 and an emulator that allows `adb root`.
#   scripts/check_android.sh app-release.apk pictures/
# Off screen the app syncs at most every five minutes. JUMP_CLOCK=1 moves the emulator's clock
# ahead instead of waiting those out.
set -euxo pipefail
apk=$1
mkdir -p "$2"; out=$(cd "$2" && pwd)
flows=$(cd "$(dirname "$0")/../.maestro" && pwd)
app=ai.limitful.app

# When something fails, say in the log what was on the screen and what went wrong in the app.
explain() {
  local failed=$?
  [ $failed = 0 ] && return
  set +e
  adb exec-out screencap -p > "$out/failed.png"
  adb shell uiautomator dump /sdcard/screen.xml && adb shell cat /sdcard/screen.xml | grep -oE '(text|content-desc|package)="[^"]+"' | uniq
  find "$out/debug" -name maestro.log -exec cat {} + | grep -E "ERROR|Exception|Unable|Caused" | cut -c1-400 | tail -15
  adb logcat -d | grep -E "FATAL|ANR in|ReactNativeJS|AndroidRuntime|lowmemorykiller.*limitful" | tail -250
  exit $failed
}
trap explain EXIT

# The connection drops when "adb root" restarts it, and now and then by itself just after the
# emulator starts. Ask again until it has been root, without a break, for ten seconds.
steady=0
for _ in $(seq 90); do
  if [ "$(adb shell id -u 2>&1 | tr -d '\r')" = 0 ]; then steady=$((steady + 1)); else steady=0; adb root || true; fi
  [ $steady -ge 10 ] && break
  sleep 1
done
[ $steady -ge 10 ]
# The emulator's own home screen freezes at times while it starts, and Android's question about
# that covers the app. Android reads this setting again when the appearance changes. It then closes
# whatever freezes, Limitful too, which the walk-through would notice.
adb shell settings put global hide_error_dialogs 1
adb shell cmd uimode night yes
adb shell cmd uimode night no
adb shell dumpsys activity | grep -i "showdialogs" || true
adb install -r "$apk"
timeout 120 adb shell am wait-for-broadcast-idle # just started, it is still busy, and with the new app too
cd "$out"
walk() { maestro test --debug-output "$out/debug" "$flows/walk.yaml"; }
# The emulator now and then drops its connection for a second, soon after starting. That says
# nothing about the app, so start over, once. Any other failure stands.
if ! walk; then
  grep -rqs --include=maestro.log "device offline" "$out/debug"
  echo "::warning::The emulator dropped its connection, so the walk-through starts over."
  timeout 60 adb wait-for-device
  walk
fi
adb pull /data/data/$app/cache/share "$out/share"
python3 "$flows/../scripts/check_export.py" "$out"/share/*.zip
rm -r "$out/share"
adb shell pm clear $app
for permission in BLUETOOTH_SCAN BLUETOOTH_CONNECT POST_NOTIFICATIONS; do
  adb shell pm grant $app android.permission.$permission
done
maestro test --debug-output "$out/debug" "$flows/real.yaml"

adb shell am start-foreground-service -n $app/ai.limitful.background.SyncService --es title "'Limitful is syncing your pendant'"
sleep 3
adb shell dumpsys activity services $app | grep "isForeground=true"
adb shell input keyevent KEYCODE_HOME
adb shell input keyevent KEYCODE_SLEEP
before=$(adb shell date +%s | tr -d '\r')
if [ -n "${JUMP_CLOCK:-}" ]; then
  adb shell settings put global auto_time 0
  adb shell date "@$((before + 301))"
fi
ran=0
for _ in $(seq 40); do
  sleep 10
  for file in pages.db pages.db-wal; do adb pull /data/data/$app/files/SQLite/$file "$out/"; done
  # Copied while the app may be writing, so a copy that does not open is tried again.
  ran=$(sqlite3 "$out/pages.db" "SELECT count(*) FROM notes WHERE at_ms > ${before}000 AND what LIKE 'Sync (timer, in the background)%'") || ran=0
  [ "$ran" -ge 1 ] && break
done
sqlite3 "$out/pages.db" "SELECT datetime(at_ms/1000,'unixepoch'), what FROM notes"
rm -f "$out"/pages.db*
adb logcat -d | grep -E "FATAL EXCEPTION|ReactNativeJS.*Error" && exit 1
test "$ran" -ge 1
