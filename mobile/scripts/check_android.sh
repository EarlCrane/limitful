#!/bin/bash
# Run the app on a connected emulator: the screens with sample recordings, then whether it
# keeps working off screen. There is no pendant here, so only the service and the timers are
# checked, not a transfer. Needs maestro, sqlite3 and an emulator that allows `adb root`.
#   scripts/check_android.sh app-release.apk pictures/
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
  adb logcat -d | grep -E "FATAL|ANR in|ReactNativeJS|AndroidRuntime|lowmemorykiller.*limitful" | tail -40
  exit $failed
}
trap explain EXIT

adb root; adb wait-for-device
adb install -r "$apk"
cd "$out"
maestro test --debug-output "$out/debug" "$flows/samples.yaml"
maestro test --debug-output "$out/debug" "$flows/export.yaml"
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
before=$(date +%s)000
sleep 400 # off screen it syncs at most every five minutes
for file in pages.db pages.db-wal; do adb pull /data/data/$app/files/SQLite/$file "$out/"; done
sqlite3 "$out/pages.db" "SELECT datetime(at_ms/1000,'unixepoch'), what FROM notes"
ran=$(sqlite3 "$out/pages.db" "SELECT count(*) FROM notes WHERE at_ms > $before AND what LIKE 'Sync (timer, in the background)%'")
rm -f "$out"/pages.db*
adb logcat -d | grep -E "FATAL EXCEPTION|ReactNativeJS.*Error" && exit 1
test "$ran" -ge 1
