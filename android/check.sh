#!/bin/bash
# Installs the app on an Android 12 emulator, feeds its virtual magnetometer, records, and fails if the app crashes.
mkdir -p check
adb install Variometer.apk || exit 1
adb shell pm grant app.variometer android.permission.RECORD_AUDIO
adb emu sensor set magnetic-field 8.2:-4.6:-20.1
adb logcat -c
adb shell am start -W -n app.variometer/.MainActivity
sleep 20; adb exec-out screencap -p > check/1-live.png
adb emu sensor set magnetic-field 12.2:-4.6:-18.1; sleep 2; adb emu sensor set magnetic-field 8.2:-4.6:-20.1; sleep 3
size=$(adb shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -1); w=${size%x*}; h=${size#*x}
adb shell input tap $((w * 84 / 100)) $((h * 93 / 100)); sleep 12
adb exec-out screencap -p > check/2-recording.png
adb shell input tap $((w * 84 / 100)) $((h * 93 / 100)); sleep 3
adb exec-out screencap -p > check/3-stopped.png
adb logcat -d > check/log.txt
grep -E "chromium.*(ERROR|Uncaught)" check/log.txt
if grep -A20 "FATAL EXCEPTION" check/log.txt | grep -q variometer; then grep -A25 "FATAL EXCEPTION" check/log.txt; exit 1; fi
adb shell pidof app.variometer || { echo "The app is no longer running"; exit 1; }
