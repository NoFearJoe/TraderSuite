# TraderSuite Android — guidance for Claude Code

Native Android app (Kotlin, Jetpack Compose). Domain rules, product rules, the roadmap and the verified
exchange API mappings are shared — see `../CLAUDE.md`. The iOS app (`../ios/`) is
the reference implementation: read `../ios/CLAUDE.md` before porting a feature.

ALL PATHS BELOW ARE RELATIVE TO `android/` unless stated otherwise.

## Status

- Scaffold: DONE — Gradle project with `:core` and `:app`; `:app` launches on the
  emulator (API 37) and shows a placeholder.
- `:core`: DONE — full port of iOS `Core` with all its tests plus Android-specific
  ones (`DecimalMathTest`, `ErfcTest`).
- `:exchange`: DONE — all adapters (MOEX, CME + Treasuries + Cboe, Eurex + German bonds,
  SGX), clients and parsing, with the iOS tests plus coverage of paging, retries, the
  board cache and request shapes. Checked against the live APIs on the JVM; not yet run
  on a device, `:app` doesn't depend on it yet (it will need the INTERNET permission).
- `:persistence`: DONE — Room database, all 11 entities and 10 stores with the iOS tests on
  the JVM (Robolectric) plus a smoke test on a device.
- `:features`: futures tab DONE — watchlist (search, reorder, swipe to delete, auto-rollover),
  instrument card, lot and averaging calculators, deposits, journal with statistics, in all five
  languages, driven end to end on an emulator against live MOEX.
- `:features`: bonds tab DONE — portfolios (manual and strategy-created), favorites with prices,
  market search, the bond card, the payment calendar, ladder and bullet/barbell/income strategies.
  Driven on an emulator against live MOEX, TreasuryDirect and FIRDS + Bundesbank.
- `:features`: options tab DONE — board -> chain -> card, strategies with the exact payoff, what-if
  and sizing against options deposits. Driven on an emulator against live MOEX and Cboe.
- `:features`: settings, onboarding, the paywall, the P&L chart and expiration reminders DONE. Every
  screen of the iOS app has its counterpart.
- Distribution DONE up to the stores themselves: `play` and `rustore` flavors, R8 release builds
  driven on an emulator. See `../RELEASE_TODO.md` for what only the owner can do. A real purchase has
  never run: it needs the product in Play Console.
- Analytics DONE: AppMetrica in both flavors, every iOS event and screen (product owner, 2026-11-06).
- Not ported on purpose: the terms-of-use row (iOS links Apple's EULA, which doesn't apply here), instrument artwork from
  the exchange (no feed sends any).
- Differs from iOS in the bonds tab: the ladder's maturity staircase is plain bars until Vico
  comes in with the P&L chart.
- Charts (payoff, P&L, ladder) are a Canvas: one line each, so no chart library.
- Next: the store release itself (see "Store release").

## Build & test

Android Studio is the only install; it bundles the JDK, SDK, emulator and `adb`.
Gradle and Kotlin come through the checked-in wrapper. Open `android/` as the project
in Android Studio. Command-line builds need these (e.g. in `~/.zshrc`), and
`local.properties` (git-ignored, Android Studio writes it) with `sdk.dir`:

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
```

```bash
cd android
./gradlew test                  # every module (Robolectric where Room is used): no device, no network
./gradlew :persistence:connectedDebugAndroidTest   # on a running emulator
LIVE_EXCHANGE_TESTS=1 ./gradlew :exchange:test --tests '*LiveSmokeTest' --rerun -i
                                # real public APIs; run after touching a client or a mapping
./gradlew :app:assemblePlayDebug      # or assembleRustoreDebug; app/build/outputs/apk/<flavor>/debug/
./gradlew :app:assembleRustoreRelease -PdebugSignRelease   # try R8 on an emulator, debug-signed
adb install -r app/build/outputs/apk/play/debug/app-play-debug.apk
```

Versions live in `gradle/libs.versions.toml`. `minSdk` is 26 (native `java.time`),
compile/target SDK 37. AGP 9 compiles Kotlin in `:app` itself — don't add the
`kotlin-android` plugin. `:core` and `:exchange` are plain JVM modules with no Android
dependency, which keeps the engine free of UI and lets their tests run without a device.
`:persistence` is an Android library (Room needs a Context) tested through Robolectric.

## Stack (iOS counterpart -> Android)

```
SwiftUI + @Observable         -> Jetpack Compose + ViewModel with snapshot state
NavigationStack per tab       -> Navigation Compose, one NavHost, saved per-tab back stacks
Decimal                       -> BigDecimal
actors, async/await           -> coroutines
URLSession + Codable          -> OkHttp (behind `HttpTransport`) + kotlinx.serialization
SwiftData                     -> Room (KSP; schemas checked in under persistence/schemas)
StoreKit 2                    -> Google Play Billing, `play` flavor only
AppMetricaCore                -> AppMetrica Android SDK (`io.appmetrica.analytics`), both flavors
Swift Charts                  -> Canvas
UNUserNotificationCenter      -> WorkManager + NotificationManager
Localizable.strings/.stringsdict -> strings.xml / plurals (scripts/convert_strings.py)
```

Date -> `java.time.Instant`; a `Calendar` parameter -> `java.time.ZoneId`.

Modules mirror iOS: `core` (no deps), `exchange` -> core, `persistence` -> core,
`features` -> core + exchange + persistence, `app` -> features.

## Porting order

1. Project scaffold. DONE
2. `core` together with its tests — they are the spec for the calculations. DONE
3. `exchange`: adapters and parsing. DONE
4. `persistence`. DONE
5. Screens: futures (calculators + journal) DONE, bonds DONE, options DONE.
6. Subscription, notifications, onboarding DONE, store release.

## Porting rules

- GOTCHA: Kotlin's `/` on `BigDecimal` keeps the DIVIDEND's scale, so `1 / 3 == 0`.
  ALWAYS divide with `over` from `core/DecimalMath.kt` (38 digits, the precision of
  Swift's `Decimal`; a zero divisor throws `CalculationError.InvalidInput`).
- GOTCHA: `==`, `equals`, data-class equality and `HashSet` on `BigDecimal` include
  the scale, so 1.0 != 1.00. Compare with `<`/`>`/`sameValueAs`, dedupe with `TreeSet`,
  and in tests use `assertDec`, not `assertEquals`. `<`/`>` are safe: they use `compareTo`.
- Construct `BigDecimal` from strings or ints, never `BigDecimal(double)`. Model output
  in `Double` crosses back through `toModelDecimal`, which turns NaN/infinity into a
  `CalculationError` (`BigDecimal.valueOf` would throw `NumberFormatException`).
- The JVM has no `erfc`, so `core/options/Erfc.kt` implements it (Cody's CALERF), checked
  against libm values in `ErfcTest`.
- `yield` is reserved in Kotlin: Core's parameters are named `yieldRate`.
- GOTCHA: `:core` and `:exchange` compile against the JDK, so a java.* API newer than
  `minSdk` 26 compiles and passes JVM tests, then crashes on old Android, and lint doesn't
  look at these modules. Known traps: `LocalDate.ofInstant` (use `instant.atZone(z).toLocalDate()`),
  `BigDecimal.sqrt`, `List.of`/`Map.of`.
- GOTCHA: Swift's `try?` must NOT become `catch (e: Exception)` in suspend code: that also
  swallows `CancellationException` and breaks coroutine cancellation. Catch `ExchangeError`;
  the transport and `decodingOffMain` convert network and decoding failures into it.
- `ISSValue` and the quote fields keep the exact JSON text as `BigDecimal`. Where Swift goes
  through `Double` (Cboe quotes, the FIRDS rate) Android doesn't.
- Swift's `file-scope actor` clients became constructor parameters: an adapter takes an
  `HttpTransport`, and capabilities are Kotlin delegation (`BondProviding by TreasuryBonds(...)`).
- Persistence differs from iOS on purpose:
  - Entities are immutable data classes and stores are suspend: a method that changes a row
    returns the new value, field edits go through `store.update(entity.copy(...))`. iOS mutates
    live models and calls `save()`.
  - `BigDecimal` columns are TEXT, so SwiftData's lossy-Decimal gotcha doesn't apply. `planKey`
    stays anyway: it normalizes the scale (85000 and 85000.00 are the same plan).
  - Feature-owned payloads (`rungsJSON`, `legsJSON`, draft payloads) are `String`, not bytes:
    `ByteArray` breaks data-class equality.
  - No CloudKit, so bonds and positions have real unique indexes and specs/drafts composite
    primary keys. The watchlist has NO unique index: a roll may land on a tracked contract.
  - iOS's legacy columns and one-time migrations (`DepositEntity.riskPercent`,
    `BondEntity.quantityHeld`, `migrateLegacyHoldingsIfNeeded`, `migrateStrategyManagedIfNeeded`)
    have no Android data to serve and are not ported.
  - Instants are stored in epoch milliseconds, so a row's `Instant.now()` loses sub-millisecond
    digits on the way back. Pass an explicit `now` in tests that depend on order.
- Features differs from iOS on purpose:
  - View models keep state in Compose snapshot state (`by mutableStateOf`), the closest thing to
    `@Observable`. It needs the Compose runtime but no UI, so they run under plain JVM tests. Their
    work is suspend functions the screens launch, which tests just call.
  - What iOS keeps in the calculator views (spec, deposits, journal, drafts) is in `CalcSession`,
    so it's tested here. `LotCalcInputs`/`AveragingCalcInputs` are iOS's pure view models;
    `LotCalcViewModel`/`AveragingViewModel` are the screens'. Only the iOS "V2" calculators are
    ported, so an averaging position list may be empty.
  - View models hold `@StringRes` ids and `UiText`, resolved on screen: they have no Context.
  - The calculators scroll when they don't fit. iOS's no-scroll layout assumes portrait; here
    the inputs would be cut off in landscape.
- Copy lives on iOS: edit `ios/App/*.lproj`, then run `scripts/convert_strings.py`, which rewrites
  `strings_converted.xml` in all five languages. Android-only copy goes to `strings_android.xml`,
  also in all five. English is the default `values/`: what any other device language falls back to.
- `adb shell cmd locale set-app-locales com.mesterra.tradersuite --locales ru-RU` switches the app
  to Russian, and so also makes MOEX available, without touching the emulator's settings.
- Analytics: screens and view models only see `AnalyticsReporting` (`features/Analytics.kt`, the iOS catalog
  name for name); `app/.../AppMetricaAnalytics.kt` is the one place that knows the SDK. A screen reports
  itself with `TrackScreen(...)`, which fires on every resume. Debug builds send nothing and log each event
  to logcat: `adb logcat | grep "AppMetrica.*Event received"`. Don't run a RELEASE build on an emulator for
  long: it reports for real. GOTCHA: the SDK's manifest adds `AD_ID`, which the app's manifest removes
  (`tools:node="remove"`), because the Play Console declares no advertising ID; keep both in step.
- Debug `play` builds can unlock paid features for testing:
  `adb shell am start -n com.mesterra.tradersuite/.MainActivity --es debug.subscribed 1`
  (`0` locks them again; it persists). Guarded by `BuildConfig.DEBUG`: a release build ignores it.
- Flavors: `app/src/{play,rustore}/.../Distribution.kt` decide `subscriptions`, `billing` and the store
  link. Features never ask which store: `env.billing == null` means nothing is for sale, and the
  RuStore build's `isSubscribed()` is always true, so badges, paywalls and limits all fall away. The
  `rustore` APK contains no billing code and no BILLING permission: keep it that way.
- `PlayBilling` has no backend: the entitlement is what Play reports on this device, and the last answer
  is cached so PRO survives offline. Every purchase must be acknowledged within 3 days or Google
  refunds it. The product id is the iOS one, `com.mesterra.tradersuite.pro`.
- GOTCHA: navigation may compose a destination twice on its first visit, dropping what `remember`
  held (seen on the bonds tab, 0.4 s apart). Never write a "first visit" flag during composition:
  the second pass reads it as already done. Persist from an effect or a user action.
- GOTCHA: a `rememberCoroutineScope` dies with its composable. Work that must outlive a sheet or a
  dialog (fetching schedules after adding a bond, saving a reminder) runs in the SCREEN's scope. Bit
  us twice: the write landed and the reload after it was cancelled, so it looked like nothing saved.
- GOTCHA: a text field's state must change before the frame ends, or fast typing loses characters.
  Suspend setters run through `launchNow` (`CoroutineStart.UNDISPATCHED`), not plain `launch`.
- GOTCHA: an option's expiration reads in `exchange.zone`, NOT the Moscow default of `formatDate`.
- GOTCHA: per-row costs that are nothing on the JVM are not on a phone. A 30k-row Cboe chain spent 48 s
  (non-debuggable; much more in a debuggable build) on java.time zone math and 38-digit divisions until
  dates were cached per chain and exact sums stopped dividing. Measure big feeds on the emulator.
- GOTCHA: debuggable builds run far slower than release ones. Judge loading times in a non-debuggable
  build (temporarily `debug { isDebuggable = false }`), and expect `am start` right after an install
  to show the system's "Updating..." screen for a few seconds.
- GOTCHA: don't use `detectDragGestures` on something inside a scrolling page, it eats vertical
  scrolling. A chart's scrubber is `detectHorizontalDragGestures`.
- GOTCHA: a word wider than its slot breaks mid-word ("BRM-12.2" / "6", "Impostazion" / "i"), and
  `autoSize` doesn't count that as overflow. Check tight text at 360 and 320 dp (`adb shell wm density
  480` / `540`, then `reset`) and with a large font; `fittingFontSize` in `Home.kt` sizes by the widest word.
- A schema change means bumping `version` in `TraderSuiteDatabase`, writing a `Migration` and
  keeping the generated JSON in `persistence/schemas`. There is no destructive fallback: the
  journal and portfolios are user data.
- iOS gotchas tied to SwiftUI/SwiftData/CloudKit don't carry over automatically;
  check whether the underlying reason applies before copying a workaround.

## Store release

The owner's to-do list lives in `../RELEASE_TODO.md`; the code is ready for it. Commands:

- Signing reads the git-ignored `android/keystore.properties`: `storeFile`, `storePassword`, `keyAlias`,
  `keyPassword`. The key itself stays outside the repo.
- Google Play: `./gradlew :app:bundlePlayRelease`, product id `com.mesterra.tradersuite.pro`.
- RuStore: `./gradlew :app:assembleRustoreRelease`. If the owner later gets a legal entity, billing plugs
  in behind `BillingGateway`.
- Bump `versionCode` for every upload.
- Store screenshots: `scripts/screenshots.sh` (`--devices phone,tablet7,tablet --langs ru,en,de,fr,it
  --skip-build`), the twin of iOS's: the same nine shots, the same per-language demo data, into the
  git-ignored `Screenshots/<lang>/<device>/`. Pieces: `features/ScreenshotSupport.kt` seeds an in-memory
  environment over offline stub adapters (`ScreenshotDemo`, reached only from a DEBUG build's launch
  intent, `MainActivity`); `app/src/androidTest/ScreenshotTest.kt` taps through by `testTag` (names mirror
  the iOS accessibility ids) and saves PNGs via `UiAutomation`; the script makes headless AVDs
  (`TraderSuiteShots-*`, phone 1080x1920, 7" tablet 1200x1920 at 320 dpi = 600dp wide, 10" tablet 1600x2560: all within
  Play's limits), sets
  SystemUI demo mode and the app's own locale (`cmd locale set-app-locales`; the system language stays).
  Unlike iOS the demo dates are RELATIVE to today: fixed ones expire and the watchlist rolls them over.
  GOTCHAS: Compose's test rule pulls espresso 3.5, which can't inject input on API 37 (pinned 3.7); demo
  mode needs `satellite`/`ethernet` hidden or a second Wi-Fi-like icon shows; on a new AVD's first boot SystemUI
  drops demo broadcasts sent too early (the script re-applies them before each language); a renamed `testTag` breaks
  the run with a timeout naming the tag.

## Open decisions

- Sync: CloudKit has no Android counterpart. Proposal for v1: no cross-device
  sync, only Android Auto Backup; iOS <-> Android sync would need a backend.
- Google Play: new personal developer accounts must run a closed test (12 testers
  for 14 days) before production — verify the current terms and plan for it.
