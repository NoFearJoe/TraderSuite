---
name: screenshots
description: Generate App Store screenshots for TraderSuite in RU + EN across iPhone and iPad. Use when the user asks to create, regenerate, or update App Store / marketing screenshots, or after UI changes that should be reflected in the store listing.
---

# Generate App Store screenshots

TraderSuite captures App Store screenshots with a UI-test target driven by a
shell script — fully offline and deterministic. RU screenshots show MOEX data,
EN screenshots show CME data. No fastlane/Ruby is involved.

## How it works (so you can debug it)

- `ios/scripts/screenshots.sh` is the entry point. It creates throwaway simulators,
  sets a clean 9:41 status bar, runs the UI test once per language
  (`xcodebuild -testLanguage/-testRegion`), and exports the screenshots from the
  `.xcresult` into `ios/Screenshots/<lang>/<device>/NN_name.png`.
- The app boots into a seeded demo state when launched with `-UITestScreenshots`
  (see `ios/TraderSuiteKit/Sources/Features/ScreenshotSupport.swift`): fixed
  deposits, watchlist, and pre-filled calculator inputs. `-UITestProUnlocked`
  forces PRO so the paywall/limits stay out of frame.
- The shot list lives in `ios/UITests/ScreenshotUITests.swift`. To add or reorder
  screens, edit that test and the seed data; keep the `NN_name` attachment
  naming (the script only exports attachments matching `^\d\d_`).

## Running it

Default (all devices × both languages → 16 PNGs):

```bash
ios/scripts/screenshots.sh
```

Scope it down while iterating:

```bash
ios/scripts/screenshots.sh --devices iphone           # iPhone only
ios/scripts/screenshots.sh --langs ru                 # Russian only
ios/scripts/screenshots.sh --devices iphone --langs en
```

Devices: `iphone` (6.9″, iPhone 16 Pro Max, 1320×2868) and `ipad`
(13″, iPad Pro M4, 2064×2752) — both valid App Store sizes. A full run takes a
few minutes. Requires Xcode and an installed iOS ≥ 26 simulator runtime.

## What to do

1. Run the script (scope per the user's request; default to all).
2. If it fails, surface the real error — most failures are a missing iOS 26+
   simulator runtime or a UI-test selector that drifted after a UI change
   (`watchlistRow.calc`, `watchlistRow.averaging`, `home.settings`).
3. When it succeeds, report the output paths and counts. Spot-check a couple of
   PNGs by reading them, and confirm the calculator screens show a non-zero
   result (if they show 0, the demo numbers in `ScreenshotSupport.swift` need
   re-tuning for the deposit/risk used).
4. Outputs land in `ios/Screenshots/<lang>/<device>/` ready to upload to App Store
   Connect. They are git-ignored (regenerate, don't commit).

## Notes

- A faint corner curl on iPad shots is the iPadOS Quick Note hot-corner
  affordance (a simulator artifact, not app UI); it's in the safe-to-crop corner.
- macOS screenshots are not wired yet. To add them, give `TraderSuiteUITests` a
  macOS destination in `project.yml` and run the test on "My Mac"; the export
  step is platform-agnostic.
