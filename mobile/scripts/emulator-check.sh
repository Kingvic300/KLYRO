#!/usr/bin/env bash
# Opens the APK on an Android emulator and fails if it does not stay open. Leaves screenshots in shots/. Runs on GitHub.
set -euo pipefail
apk=$1
app=xyz.usestakesync.klyro
image='system-images;android-34;google_apis;x86_64'
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
sudo chmod 666 /dev/kvm
yes | sdkmanager --install "$image" emulator platform-tools > /dev/null
echo no | avdmanager create avd -n klyro -k "$image" -d pixel_6 --force
mkdir -p shots
emulator -avd klyro -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 4096 > shots/emulator.txt 2>&1 &
timeout 300 adb wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 2; done'
adb shell settings put system screen_off_timeout 1800000
adb install "$apk"
adb logcat -c
adb shell am start -W -n "$app/.MainActivity"
for i in 1 2 3 4 5 6; do adb exec-out screencap -p > "shots/open-$i.png"; sleep 1; done
sleep 8
adb exec-out screencap -p > shots/welcome.png
adb logcat -d > shots/log.txt
adb shell pidof "$app" || { echo "::error::The app closed"; grep -A40 "FATAL EXCEPTION" shots/log.txt | head -60; exit 1; }
if grep -E "ReactNativeJS.*(Error|Exception)|FATAL EXCEPTION" shots/log.txt; then echo "::error::The app logged an error"; exit 1; fi
adb shell uiautomator dump /sdcard/ui.xml > /dev/null && adb shell cat /sdcard/ui.xml > shots/ui.xml
grep -q "Create an account" shots/ui.xml || { echo "::error::The welcome page did not show"; exit 1; }
