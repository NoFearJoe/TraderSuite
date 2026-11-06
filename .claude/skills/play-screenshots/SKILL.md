---
name: play-screenshots
description: Generate Google Play screenshots for the TraderSuite Android app in RU, EN, DE, FR and IT on a phone, a 7-inch and a 10-inch tablet, the same shots as the App Store set. Use when the user asks to create, regenerate or update Google Play / Android store screenshots, or after Android UI changes that should be reflected in the listing.
---

# Generate Google Play screenshots

`android/scripts/screenshots.sh` captures the Google Play set offline and deterministically, mirroring
`ios/scripts/screenshots.sh`: nine shots per language and device (watchlist, lot calc, averaging,
journal, bond portfolio, payment calendar, gold option chain, gold call card, option strategy). RU shows
MOEX; DE/FR/IT EUREX + Bunds + US options; EN CME + Treasuries + US options.

## How it works (so you can debug it)

- The script builds the `play` debug app and its instrumented test, boots a headless emulator per device
  (AVDs `TraderSuiteShots-phone` 1080x1920, `TraderSuiteShots-tablet7` 1200x1920 and
  `TraderSuiteShots-tablet` 1600x2560, created on first use
  from the installed android-37.0 Google Play image), puts the status bar into demo mode (09:41) and runs
  `app/src/androidTest/.../ScreenshotTest.kt` once per language after setting the app's own locale.
- The app boots a seeded in-memory demo when launched with the `screenshots` intent extra
  (`features/.../ScreenshotSupport.kt`, debug builds only). Dates are relative to today.
- The test taps by `testTag` and saves PNGs (opaque RGB) in the app's files dir; the script pulls them into
  `android/Screenshots/<lang>/<device>/NN_name.png` (git-ignored).

## Running it

```bash
android/scripts/screenshots.sh                          # everything (3 devices × 5 languages)
android/scripts/screenshots.sh --devices phone --langs ru   # devices: phone, tablet7, tablet
android/scripts/screenshots.sh --skip-build             # reuse the last APKs
```

## What to do

1. Run the script, scoped to the request (default: all).
2. On failure surface the real error: the test output is printed. A timeout naming a tag means a
   `testTag` drifted after a UI change; a missing system image means installing android-37.0 Google Play
   arm64 in Android Studio's SDK Manager.
3. On success report the paths and counts, and read a few PNGs: the calculators must show non-zero
   results, the option card its valuation section, the strategy its payoff chart, and the status bar a
   single Wi-Fi icon.
