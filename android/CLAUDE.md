# TraderSuite Android — guidance for Claude Code

Native Android app. STATUS: NOT STARTED — this folder holds only this file. The
plan below is proposed, not yet confirmed by building it; update this file as
decisions land. Domain rules, product rules, the roadmap and the verified
exchange API mappings are shared — see `../CLAUDE.md`. The iOS app (`../ios/`) is
the reference implementation: read `../ios/CLAUDE.md` before porting a feature.

ALL PATHS BELOW ARE RELATIVE TO `android/` unless stated otherwise.

## Toolchain

Android Studio is the only install; it bundles the JDK, SDK, emulator and `adb`.
Gradle and Kotlin come through the project's Gradle wrapper. For command-line
builds, `~/.zshrc` needs:

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
```

## Planned stack (iOS counterpart -> Android)

```
SwiftUI + @Observable         -> Jetpack Compose + ViewModel / StateFlow
Decimal                       -> BigDecimal
actors, async/await           -> coroutines
URLSession + Codable          -> Ktor or OkHttp + kotlinx.serialization
SwiftData                     -> Room
StoreKit 2                    -> Google Play Billing (see open decisions)
Swift Charts                  -> Vico
UNUserNotificationCenter      -> WorkManager + NotificationManager
Localizable.strings/.stringsdict -> strings.xml / plurals (convert by script)
```

Modules mirror iOS: `core` (no deps), `exchange` -> core, `persistence` -> core,
`features` -> core + exchange + persistence, `app` -> features.

## Porting order

1. Project scaffold.
2. `core` together with its tests — they are the spec for the calculations.
3. `exchange`: adapters and parsing.
4. `persistence`.
5. Screens: futures (calculators + journal), then bonds, then options.
6. Subscription, notifications, onboarding, store release.

## Porting rules

- `BigDecimal`: compare with `compareTo`, never `equals` — `equals` includes the
  scale, so 1.0 != 1.00. Construct from strings, never from `Double`.
- iOS gotchas tied to SwiftUI/SwiftData/CloudKit don't carry over automatically;
  check whether the underlying reason applies before copying a workaround.

## Open decisions

- Billing in Russia: Google Play payments there were suspended as of the last
  check, and MOEX is the primary market. RuStore with its own billing is the
  likely route for RU users — verify the current terms. Keep billing behind an
  interface from the start either way.
- Sync: CloudKit has no Android counterpart. Proposal for v1: no cross-device
  sync, only Android Auto Backup; iOS <-> Android sync would need a backend.
- Google Play: new personal developer accounts must run a closed test (12 testers
  for 14 days) before production — verify the current terms and plan for it.
