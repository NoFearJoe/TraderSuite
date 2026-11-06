#!/usr/bin/env bash
#
# Generate Google Play screenshots for TraderSuite in every configured language and
# device size, fully offline and deterministic: the Android twin of ios/scripts/screenshots.sh,
# with the same nine shots.
#
# How it works:
#   1. Builds the Google Play debug app and its instrumented test (src/androidTest/ScreenshotTest.kt).
#   2. Starts a headless emulator per device class, creating its AVD on first use. Sizes are
#      Play-friendly portrait: phone 1080x1920, 7" tablet 1200x1920 (a 600dp-wide Nexus 7 class
#      screen), 10" tablet 1600x2560.
#   3. Puts the status bar into demo mode (09:41, full battery and signal, no notifications),
#      switches to gesture navigation, a light theme and no animations.
#   4. Per language, sets the app's own locale and runs the test, which launches the app with
#      seeded demo data (features/ScreenshotSupport.kt) and saves one PNG per screen. Each
#      language showcases its region's exchanges: RU = MOEX everywhere; DE/FR/IT = EUREX futures +
#      German federal bonds, US options; EN = CME futures, US Treasuries, US options.
#   5. Pulls the PNGs into Screenshots/<lang>/<device>/NN_name.png, ready for the Play Console.
#
# Requires: the Android SDK with an installed android-37.0 Google Play arm64 system image, and a
# JDK (Android Studio's bundled one is used when `java` is not on the PATH).
#
# Usage (from anywhere):
#   scripts/screenshots.sh                         # all devices, all languages
#   scripts/screenshots.sh --devices phone         # one device class (phone, tablet7, tablet)
#   scripts/screenshots.sh --langs ru              # one language
#   scripts/screenshots.sh --devices phone --langs en,de
#   scripts/screenshots.sh --skip-build            # reuse the APKs of the previous run
#
set -euo pipefail

cd "$(dirname "$0")/.."

PACKAGE="com.mesterra.tradersuite"
TEST_RUNNER="$PACKAGE.test/androidx.test.runner.AndroidJUnitRunner"
TEST_CLASS="$PACKAGE.ScreenshotTest"
APP_APK="app/build/outputs/apk/play/debug/app-play-debug.apk"
TEST_APK="app/build/outputs/apk/androidTest/play/debug/app-play-debug-androidTest.apk"
OUT="Screenshots"
AVD_PREFIX="TraderSuiteShots"
SYSTEM_IMAGE="system-images/android-37.0/google_apis_playstore/arm64-v8a/"

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
ADB="$SDK/platform-tools/adb"
EMULATOR="$SDK/emulator/emulator"
AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"

if ! java -version >/dev/null 2>&1; then
  export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
fi

# Mappings via functions (portable to macOS's stock bash 3.2: no `declare -A`).
# device key -> "label|width|height|density|emulator port"
device_spec() {
  case "$1" in
    phone)  echo "phone|1080|1920|420|5580" ;;
    tablet7) echo "tablet-7|1200|1920|320|5584" ;;
    tablet) echo "tablet-10|1600|2560|320|5582" ;;
    *)      echo "" ;;
  esac
}
# language key -> BCP 47 locale (the region decides MOEX availability, as on a real device)
lang_spec() {
  case "$1" in
    en) echo "en-US" ;;
    ru) echo "ru-RU" ;;
    de) echo "de-DE" ;;
    fr) echo "fr-FR" ;;
    it) echo "it-IT" ;;
    *)  echo "" ;;
  esac
}

WANT_DEVICES=(phone tablet7 tablet)
WANT_LANGS=(en ru de fr it)
BUILD=1

# ---- args --------------------------------------------------------------------
while [[ $# -gt 0 ]]; do
  case "$1" in
    --devices)    IFS=',' read -ra WANT_DEVICES <<< "$2"; shift 2 ;;
    --langs)      IFS=',' read -ra WANT_LANGS   <<< "$2"; shift 2 ;;
    --skip-build) BUILD=0; shift ;;
    -h|--help)    grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

[[ -d "$SDK/$SYSTEM_IMAGE" ]] || { echo "Missing system image: $SDK/$SYSTEM_IMAGE (install it in Android Studio's SDK Manager)" >&2; exit 1; }

# ---- build -------------------------------------------------------------------
if [[ $BUILD == 1 ]]; then
  echo "▶ Building the app and the screenshot test…"
  ./gradlew -q :app:assemblePlayDebug :app:assemblePlayDebugAndroidTest
fi
[[ -f "$APP_APK" && -f "$TEST_APK" ]] || { echo "APKs not found; run without --skip-build" >&2; exit 1; }

# ---- helpers -----------------------------------------------------------------
started_serials=()
cleanup() {
  for serial in "${started_serials[@]:-}"; do
    [[ -z "$serial" ]] && continue
    "$ADB" -s "$serial" emu kill >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT

# Create the AVD by hand (cmdline-tools' avdmanager is often not installed): a config.ini plus
# its pointer file. The emulator builds the data partition on first boot.
ensure_avd() {
  local name="$1" width="$2" height="$3" density="$4"
  local dir="$AVD_HOME/$name.avd"
  [[ -f "$dir/config.ini" ]] && return
  echo "  • creating AVD $name (${width}x${height}, ${density} dpi)"
  mkdir -p "$dir"
  cat > "$AVD_HOME/$name.ini" <<EOF
avd.ini.encoding=UTF-8
path=$dir
path.rel=avd/$name.avd
target=android-37.0
EOF
  cat > "$dir/config.ini" <<EOF
AvdId=$name
avd.ini.displayname=$name
avd.ini.encoding=UTF-8
PlayStore.enabled=true
abi.type=arm64-v8a
disk.dataPartition.size=6G
hw.cpu.arch=arm64
hw.cpu.ncore=4
hw.ramSize=4096
hw.gpu.enabled=yes
hw.gpu.mode=auto
hw.keyboard=yes
hw.mainKeys=no
hw.initialOrientation=portrait
hw.lcd.width=$width
hw.lcd.height=$height
hw.lcd.density=$density
image.sysdir.1=$SYSTEM_IMAGE
showDeviceFrame=no
skin.dynamic=no
skin.name=${width}x${height}
skin.path=_no_skin
tag.id=google_apis_playstore
tag.ids=google_apis_playstore
tag.display=Google Play
tag.displaynames=Google Play
target=android-37.0
EOF
}

wait_for_boot() {
  local serial="$1"
  "$ADB" -s "$serial" wait-for-device
  local tries=0
  until [[ "$("$ADB" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == "1" ]]; do
    tries=$((tries + 1))
    [[ $tries -gt 180 ]] && { echo "Emulator $serial did not boot" >&2; exit 1; }
    sleep 2
  done
  # The package manager answers a little after boot_completed.
  until "$ADB" -s "$serial" shell pm path android >/dev/null 2>&1; do sleep 2; done
}

# A clean, store-friendly system chrome.
prepare_device() {
  local serial="$1"
  local sh=("$ADB" -s "$serial" shell)
  "${sh[@]}" input keyevent KEYCODE_WAKEUP
  "${sh[@]}" wm dismiss-keyguard
  "${sh[@]}" settings put system screen_off_timeout 1800000
  for key in window_animation_scale transition_animation_scale animator_duration_scale; do
    "${sh[@]}" settings put global "$key" 0
  done
  "${sh[@]}" cmd uimode night no >/dev/null
  "${sh[@]}" settings put system font_scale 1.0
  "${sh[@]}" cmd overlay enable com.android.internal.systemui.navbar.gestural >/dev/null 2>&1 || true
  "${sh[@]}" settings put global sysui_demo_allowed 1
}

# SystemUI demo mode: 09:41, full battery, one Wi-Fi icon, no notifications. On an AVD's first boot
# SystemUI comes up after boot_completed and drops the broadcasts it gets earlier, so wait for it and
# re-apply before every language.
status_bar_demo() {
  local serial="$1"
  local sh=("$ADB" -s "$serial" shell)
  until [[ -n "$("${sh[@]}" pidof com.android.systemui 2>/dev/null | tr -d '\r')" ]]; do sleep 1; done
  demo() { "${sh[@]}" am broadcast -a com.android.systemui.demo -e command "$@" >/dev/null; }
  demo enter
  demo clock -e hhmm 0941
  demo battery -e level 100 -e plugged false -e powersave false
  demo network -e wifi show -e level 4 -e fully true
  demo network -e mobile hide
  # The emulator's other links show as a second Wi-Fi-like icon otherwise.
  demo network -e satellite hide
  demo network -e ethernet hide
  demo notifications -e visible false
}

run_language() {
  local serial="$1" locale="$2" dest="$3"
  # The app's own locale: the system UI stays as it is, the app (and its demo data) follows this.
  "$ADB" -s "$serial" shell cmd locale set-app-locales "$PACKAGE" --locales "$locale"
  "$ADB" -s "$serial" shell am force-stop "$PACKAGE"
  status_bar_demo "$serial"
  local log
  log="$("$ADB" -s "$serial" shell am instrument -w -e class "$TEST_CLASS" "$TEST_RUNNER" 2>&1 | tr -d '\r')"
  if ! grep -q "^OK (1 test)" <<< "$log"; then
    echo "$log" >&2
    echo "Screenshot test failed for $locale on $serial" >&2
    exit 1
  fi
  rm -rf "$dest"
  mkdir -p "$dest"
  local count=0
  for file in $("$ADB" -s "$serial" shell run-as "$PACKAGE" ls files/screenshots | tr -d '\r'); do
    "$ADB" -s "$serial" exec-out run-as "$PACKAGE" cat "files/screenshots/$file" > "$dest/$file"
    count=$((count + 1))
  done
  echo "    exported $count screenshot(s) -> $dest"
}

# ---- main matrix -------------------------------------------------------------
for dkey in "${WANT_DEVICES[@]}"; do
  spec="$(device_spec "$dkey")"
  [[ -z "$spec" ]] && { echo "Unknown device: $dkey" >&2; exit 2; }
  IFS='|' read -r dlabel width height density port <<< "$spec"
  avd="$AVD_PREFIX-$dkey"
  serial="emulator-$port"

  mkdir -p build
  ensure_avd "$avd" "$width" "$height" "$density"
  if ! "$ADB" devices | grep -q "^$serial"; then
    echo "▶ [$dlabel] booting ${avd}…"
    "$EMULATOR" -avd "$avd" -port "$port" -no-window -no-audio -no-boot-anim -no-snapshot \
      >"build/$avd-emulator.log" 2>&1 &
    started_serials+=("$serial")
  fi
  wait_for_boot "$serial"
  prepare_device "$serial"

  "$ADB" -s "$serial" install -r -t "$APP_APK" >/dev/null
  "$ADB" -s "$serial" install -r -t "$TEST_APK" >/dev/null

  for lkey in "${WANT_LANGS[@]}"; do
    locale="$(lang_spec "$lkey")"
    [[ -z "$locale" ]] && { echo "Unknown language: $lkey" >&2; exit 2; }
    echo "  • [$dlabel/$lkey] running the screenshot test…"
    run_language "$serial" "$locale" "$OUT/$lkey/$dlabel"
  done

  "$ADB" -s "$serial" shell cmd locale set-app-locales "$PACKAGE" --locales "" >/dev/null 2>&1 || true
  "$ADB" -s "$serial" shell am broadcast -a com.android.systemui.demo -e command exit >/dev/null 2>&1 || true
done

echo "✅ Done. Screenshots in: android/$OUT/<lang>/<device>/"
