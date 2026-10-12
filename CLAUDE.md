# TraderSuite — guidance for Claude Code

iOS + macOS app (SwiftUI, Swift 6) that helps futures traders size positions.
Primary exchange: MOEX (futures + bonds + options). `ExchangeKit` also ships
futures-only CME/Eurex/SGX adapters (added outside the documented phases; the
default registry registers CME/Eurex/SGX everywhere and MOEX ONLY where
`ExchangeAvailabilityPolicy` allows it — device region RU or Russian as the
primary device language (2026-10-12, product owner); the first-launch exchange
follows the device region — see `AppEnvironment.defaultExchangeForRegion`).
Every exchange switcher (futures tab + its deposits screen, bonds, options)
lists what the REGISTRY has, never `ExchangeID.allCases`; a persisted
selection the registry no longer has falls back to the region default
(`AppEnvironment.init`, `HomeView.start`, the bonds/options `.task`).

## Build & test

- Logic lives in the local SwiftPM package `TraderSuiteKit`.
- Run tests: `cd TraderSuiteKit && swift test` (or Cmd+U in Xcode).
- The app target itself is an Xcode Multiplatform App (see `App/` + README); the
  `.xcodeproj` is created in Xcode and is not checked in by the scaffold.
- This code uses Apple frameworks (SwiftUI/SwiftData) — it only compiles on macOS
  with the Swift 6 toolchain / Xcode. Do not assume it builds on Linux CI.

## Module graph

```
Core         (no deps)        domain models + calculation engine
ExchangeKit  -> Core          exchange adapter protocol, registry, MoexAdapter (ISS)
Persistence  -> Core          SwiftData models + container (CloudKit-ready)
Features     -> Core,         SwiftUI screens + @Observable view models
                ExchangeKit,
                Persistence
App          -> Features      @main, injects ModelContainer
```

## Conventions (do not regress)

- Swift 6 language mode, full data-race safety. Public domain types are `Sendable`.
- ALL monetary math uses `Decimal`, never `Double`. Round to the contract tick.
  DOCUMENTED EXCEPTION: model math with no closed `Decimal` form (Black-76,
  YTM/IV solvers, duration/convexity in `Core/Options`, `Core/Bonds`) runs in
  `Double` internally; only the API boundary is `Decimal`. Model outputs are
  estimates — never feed them into ledger-style exact-money comparisons.
- The calculation engine (`Core`) is pure and deterministic — no I/O, no UI. Keep it
  that way and cover changes with tests.
- Networking goes in actors (`ISSClient`). Parsing is pure and lives apart from the
  network so it stays unit-testable (`MoexParsing`).
- SwiftData models keep CloudKit rules: default values, no `.unique`, optional
  relationships (so sync can be switched on without a migration).
- Rollover/expiration is exchange-agnostic: resolve the front contract via
  `ExchangeAdapter.frontInstrument(family:)` (symbol + expiration) and
  `InstrumentSelection.frontContract`; never reach into MOEX-specific parsing
  from `Features`. Date math for expiry uses Europe/Moscow to match ISS dates.
- System side effects (notifications) sit behind a `Sendable` protocol seam
  (`NotificationScheduling`) so view models stay testable; the real impl wraps
  `UNUserNotificationCenter`, tests/previews use the no-op variant.
- UI follows MVVM: `@Observable @MainActor` view models hold the input/parse
  logic and stay free of SwiftUI, so they're unit-tested in `FeaturesTests`.
  Shared dependencies (stores, `SpecProvider`, registry, active deposit) live in
  `AppEnvironment`, injected via `.environment(...)`. Number input is parsed with
  `parseDecimal` (tolerates comma + grouping spaces); money math stays `Decimal`.
- Persistence access goes through `@MainActor` stores (`DepositStore`,
  `WatchlistStore`, `SpecCache`) over a `ModelContext` — never touch SwiftData
  from Core/ExchangeKit. Stores take exchange identity as a raw string
  (`ExchangeID.rawValue`); `Persistence` does not depend on `ExchangeKit`.
- GOTCHA (SwiftUI): on a screen with `.searchable`, never swap the root
  container between the search and normal states (e.g. a results `List` <->
  a `VStack` with another `List`) — dismissing search after scrolling leaves
  the large-title nav bar hidden or permanently inline. Keep ONE stable `List`
  and switch its sections instead (see `BondsView`, `OptionsView`).
- CloudKit sync is ON: the app calls `PersistenceContainer.make(cloudKit: .automatic)`,
  which resolves the `iCloud.com.mesterra.tradersuite` container from
  `TraderSuite.entitlements`. This requires real signing (automatic, Development
  Team — set in `project.yml`, not ad-hoc), so keep `project.yml` and the
  generated `.xcodeproj` in sync. `make` still defaults to `CloudKitMode.disabled`,
  and tests/previews use `inMemory: true` (which forces sync off).
- GOTCHA: SwiftData's on-disk round trip of `Decimal` is LOSSY — values come back
  with double precision (≈14–15 significant digits). Short user-typed prices
  survive, but computed values (weighted averages, divisions) do not, so never
  compare a stored `Decimal` to a recomputed one for identity. Store a canonical
  string instead (see `TradeEntity.planKey`); covered by `TradeJournalReopenTests`.
- GOTCHA: a SwiftData `ModelContext` does NOT retain its `ModelContainer`. Keep
  the container alive for as long as any context/store derived from it is in use
  (the app holds it in `@main`; tests store it as a suite property) — otherwise
  `save()` traps with SIGTRAP.
- Minimal formatting in user-facing copy; UI strings are RU (localization RU/EN later).

## Status

- Phase 0 (foundation): DONE — module scaffold, app entry, Swift 6.
- Phase 1 (calculation engine): DONE — position sizing, averaging, R:R, breakeven; tested.
- Phase 2 (MOEX data layer): DONE — `MoexAdapter` over ISS API, parsing tested.
- Phase 3 (persistence + CloudKit): DONE — SwiftData stores (`DepositStore`,
  `WatchlistStore`, `SpecCache`), CloudKit-opt-in container, and the
  `SpecProvider` cache-first seam (Features) wiring the cache to live adapters.
  Covered by `PersistenceTests` + `FeaturesTests`.
- Phase 4 (UI: calc + averaging screens, deposit management): DONE — live calc,
  averaging and deposits tabs over `AppEnvironment`; view models in `Features`
  tested. Watchlist tab is still a Phase 5 placeholder.
  REDESIGN (2026-07-27): `HomeRoute.calc` now opens `LotCalcV2View` — a
  calculator-style, NO-SCROLL layout with an INLINE nav bar (no screen
  title; the principal instrument header + eraser only). The result block
  is ALWAYS on screen at the TOP: big bold-monospaced trailing lots count
  ("0" until a result; `.numericText()` + `.snappy` animation), the
  loss-at-stop + ГО detail rows ("—" placeholders) and the on-screen
  "Сохранить в журнал" button (`calc.saveTrade`; hidden at 0 lots) — once
  the inputs are journaled it becomes the destructive "Удалить из журнала"
  (`calc.deleteTrade`, no confirmation — re-saving restores it). An
  "Открыть журнал" button next to it was added 2026-10-11 and REMOVED
  2026-10-12 (product owner) — don't bring it back. Covered by
  `LotCalcJournalUITests`.
  Problems surface in a status line right ABOVE the price fields:
  errors with a red warning icon, incomplete inputs with a secondary
  info-icon prompt (`empty_lot_calc_prompt`). Pinned above the keyboard:
  one row of entry/stop fields plus one row of chips — deposit / risk are
  Menus showing only the selected option (custom risk is an alert with a
  text field; the deposits menu links to `DepositPickerSheet`), the trade
  type TOGGLES on tap (no popup; swap icon `arrow.left.arrow.right`,
  value tinted green for buy / red for sell). The OLD `LotCalcView` is
  kept as-is but unrouted; both share `LotCalcViewModel` and the
  `CalcKind.lot` draft — V2 persists the draft on EVERY edit (a
  disappear-only save loses inputs when the app is killed on this
  screen); draft restore is covered by `LotCalcDraftUITests`.
  AVERAGING got the same treatment (2026-07-29): `HomeRoute.averaging` →
  `AveragingCalcV2View` (old `AveragingCalcView` kept, unrouted). Same
  language via the shared `CalcV2Shared.swift` components
  (`CalcV2PriceField` — optional focus + numberPad for lots,
  `CalcV2ChipLabel`, `CalcV2DetailRow`, `CalcV2WarningRow`, also used by
  `LotCalcV2View`): big "lots to ADD" readout on top, details = total
  lots / average price / loss·% / ГО·% + budget-exhausted & margin
  warnings, on-screen save (`averaging.saveTrade`), status line, then the
  legs as ONE fixed-height row of compact "entry × lots" chips
  (horizontally scrollable; full per-leg field rows squeezed the result
  block off screen) — tapping a chip opens an edit/delete alert, the
  trailing "+" chip adds through the same alert (blank confirm = no-op).
  With NO open positions only the "+" chip shows: the shared VM pads an
  empty leg list with one blank leg for the OLD screen's field rows, so
  the V2 view strips blank legs after loadDraft/clear and lets deletion
  empty the list (`stripBlankLegs`) — then the new entry +
  common stop fields and the deposit/risk/type chips. UITest ids preserved (`calc.entry`/`calc.stop`,
  `risk.preset.N` — now INSIDE the `calc.risk` menu, so
  `PreviewVideoUITests.tapRisk` opens the menu first).
- Phase 5 (watchlist, expiration notifications, auto-rollover): DONE — watchlist
  track an instrument family + active front contract (`WatchlistViewModel`),
  expiration status is computed in `ExpirationPolicy`, expired contracts auto-roll
  via `ExchangeAdapter.frontInstrument`, and local reminders are scheduled through
  the `NotificationScheduling` seam. Tested in `FeaturesTests`/`ExchangeKitTests`.
  ERROR PLACEMENT (2026-08-01): the shared VM's `errorMessage` renders as a
  banner ON THE WATCHLIST — only failures of watchlist-screen actions may
  set it. Background auto-rollover rolls with `roll(quiet: true)` (a load
  the user never started must not surface a banner), and the info screen's
  star toggle relocates the failure into its own local alert
  (`InstrumentInfoView.relocateSharedError`).
- Phase 6 (StoreKit 2 subscription + paywall gating): DONE — `SubscriptionStore`
  tracks the live entitlement over StoreKit 2 transactions; `SubscriptionView`
  hosts the native paywall; benefits are a flat card (tinted icon chip +
  self-contained title + ONE-LINE pitch each, no section headers) — StoreKit
  appends its own plan/subscribe/restore chrome below, so keep the marketing
  content near ~350pt or it overflows small screens. FREE: watchlists, bond
  favorites, the journal, expiration notifications, and the options
  board/chain/card. PAID (`SubscriptionLimit`: 1 deposit per exchange PER
  INSTRUMENT CLASS, 1 bond
  portfolio): deposits, the PnL analytics gate, extra bond portfolios
  (creation AND duplication), bond strategies (fully sub-only, incl. the
  pinned ladder cell) and option strategy CREATION
  (`AnalyticsFeature.optionStrategies`; existing strategies stay
  viewable/editable). GOTCHA: all
  these entry points gate INSIDE the action (log paywall_blocked + present
  `SubscriptionView`), not via the `proGated` overlay — in toolbars/swipe
  actions the overlay doesn't render, and as a second button in a Form row
  the list's gesture arbitration delivers only long presses to it. Related:
  in the bond editors' Forms (rows with TextFields), DEFAULT-styled buttons
  don't get plain taps either — every button there needs an explicit style
  (`.bordered`/`.borderedProminent` for action rows, `.borderless`/`.plain`
  + full-width `contentShape` for in-list rows); deletion lives in the
  toolbar (see the ladder/strategy editors). Locked
  entry points are also MARKED visually (gates only intercept the tap):
  `ProBadge` (orange PRO capsule) on prominent buttons/rows,
  `.proTinted(locked)` (gold `Color.proGold` tint — corner badges get
  CLIPPED by the toolbar button capsule) on icon-only toolbar buttons, and
  duplicate swipe/context actions swap their icon to a crown — all in
  `SubscriptionGate.swift`, shown only while the specific cap is hit.
- Phase 7 (localization, dark mode, macOS polish): DONE — five languages at
  full key parity: RU, EN, DE, FR, IT (`App/{ru,en,de,fr,it}.lproj/
  Localizable.strings` + `.stringsdict` plurals; DE/FR/IT added 2026-07-08 —
  DE uses the informal "du" and "Depot" for the trading account vs
  "Festgeld" for the bank-deposit comparison). Adding a language = new lproj
  folder + `xcodegen generate` (knownRegions derive from the folders). Keep
  ALL five files in key parity; check duplicates too — a duplicate key means
  the LAST value silently wins at runtime (bit us with `field_breakeven`).
  CloudKit sync is ON (`PersistenceContainer.make(cloudKit: .automatic)`),
  signed with a Development Team via the `iCloud.com.mesterra.tradersuite`
  container in the entitlements.
- Onboarding (`OnboardingView`, shown once over `RootView` via the
  `onboarding.completed` flag): intro page (app icon from the
  `onboarding.appicon` image set — a downscaled copy, the AppIcon set isn't
  loadable by name everywhere; title "TraderSuite – риск-менеджер для
  трейдера" + one sentence) -> one page per asset class -> subscription
  promo (non-subscribers only; "Продолжить бесплатно" lives INSIDE the
  page) -> the closing
  question "С каким инструментом вы работаете чаще всего?" (futures / bonds /
  options; "Начать" is disabled until an answer, which sets
  `Router.selectedTab`). "Пропустить" (every page but the last, which has
  none — the answer is required) jumps to that question, not out of the flow. Page indices are DERIVED (`promoIndex` /
  `questionIndex`) so a purchase mid-flow, which removes the promo page,
  keeps them valid. GOTCHA: the shared footer must keep ONE height on every
  page (no page-specific extra buttons there) and every page is the same
  top-weighted ScrollView — a footer that grows on the promo page re-laid
  out the paged TabView mid-swipe and the screen jerked.
  UI test: `OnboardingUITests` (launches with
  `-onboarding.completed 0` — the argument domain beats the seed's flag).
- Phase 8 (test coverage, TestFlight, App Store): NEXT.
- App Store screenshots (updated 2026-07-08): `scripts/screenshots.sh` runs
  `UITests/ScreenshotUITests` per device × language (all FIVE languages) and
  exports 9 shots: watchlist, lot calc, averaging, journal, bond portfolio
  (pinned bullet strategy), payment calendar, gold option chain, gold call
  card (scrolled to "Оценка" via the `optionCard.model` anchor), option
  strategy editor. Each language showcases its region's exchanges (RU=MOEX;
  DE/FR/IT=EUREX futures/bonds + US options; EN=CME) —
  `DemoCatalog`/`ScreenshotSeed` in `ScreenshotSupport.swift` seed
  everything offline over `DemoStubAdapter` (now also `OptionChainProviding`;
  bonds need NO provider — schedules are cached on `BondEntity`). The test
  RELAUNCHES the app once per tab (`-UITestTab futures|bonds|options`, read
  by `ScreenshotSeed` into `Router`) instead of tapping the tab bar (renders
  differently on iPad). The seeded gold call keeps the uniform symbol
  `DEMO-GOLD-HERO` so the test taps `optionCell.DEMO-GOLD-HERO` in any
  language (symbols never render — `displayName` does). Demo strings that
  show up on screenshots are localized keys (`demo_deposit_main`,
  `demo_portfolio_name`, …; strategy names reuse `strategy_bullet_title` /
  `option_template_bull_spread`). Seeding also writes the tabs' persisted
  exchange/segment keys — this suppresses the first-visit region notices.
- Bonds & options (logic layer): DONE — `Core/Bonds` (НКД, dirty price, YTM/yield
  to offer, simple/current yield, duration/convexity + price-change estimate,
  after-tax vs deposit, sizing, ladder calendar/allocation, reinvestment) and
  `Core/Options` (Black-76 price + greeks, implied vol, multi-leg expiration
  payoff with breakevens/extremes, what-if scenario, premium- and stop-based
  sizing reusing `PositionSizeResult`). Data via optional adapter capabilities
  `BondProviding`/`OptionChainProviding` (checked with `as?`; registry has
  `bondProvider(for:)`/`optionChainProvider(for:)`) — MOEX implements both over
  ISS (`MoexBondParsing`/`MoexOptionParsing`).
- Navigation: asset-class tabs (`AppTab` + persisted `Router` in `AppEnvironment`,
  `RootView` = TabView): Фьючерсы | Облигации | Опционы | Настройки. The
  widget-dashboard "Главная" tab was CUT (2026-07-08); Settings is the LAST
  tab (own NavigationStack; SF gearshape — the only tab without a custom
  asset, `AppTab.image` is nil there). A persisted "home" tab selection
  falls back to futures in `Router`. Each asset class keeps its own journal.
  The futures tab is
  segmented "Отслеживаемые | Журнал сделок" (`FuturesSegment`,
  `futures.segment`; the journal renders as `TradeJournalSections` inside
  the tab's single stable List; its close sheet and the subscription gate
  live on `HomeView`). The P&L chart entry is a ROW right under the
  journal's stats section (gated inside the host's action + `ProBadge`),
  not a toolbar button; the period filter is a titled, carded section so it
  doesn't read as a second page switcher. Deposits are pushed from a
  labeled navbar button ("Депозиты") on BOTH the futures tab
  (`HomeRoute.deposits`) and the options tab (`OptionsRoute.deposits`) —
  NOT from Settings (removed 2026-07-07: deposits are the calculators'
  input, not a setting). Deposits are scoped per (exchange, instrument
  class) since 2026-07-08: `DepositEntity.assetClassRaw`
  (`DepositAssetClass`: futures | options; the stored default migrates old
  rows to futures), `DepositStore.deposits(forExchange:assetClass:)`.
  `DepositsListView(assetClass:exchanges:initialExchange:)` shows ONE
  class + a principal-toolbar `ExchangeMenu` switching exchanges locally;
  the futures calculators and `DepositPickerSheet` see futures money, the
  option card options money. Deposits no longer carry risk:
  `DepositEntity.riskPercent` is LEGACY (kept only so CloudKit records
  from older builds sync) — risk lives on the calculators' `RiskSelector`,
  `applyDepositRisk` seeding was removed everywhere.
- Bonds tab UI: DONE — `BondsView` (tracked list; search rows OPEN the card,
  the trailing "+" adds (favorites are free-unlimited); sort menu:
  name/coupon/maturity) and `BondDetailView` (price typed in currency by
  default with percent-of-face fallback -> YTM/offer yield/duration/tax vs
  deposit, computed offline from the schedule cached on `BondEntity`; amounts
  in the JSON cache are canonical strings due to the lossy-Decimal gotcha;
  star in the toolbar tracks/untracks). Reliability = MOEX LISTLEVEL
  (`BondSummary.listingLevel`); ISS's legacy "SUR" currency is normalized to
  "RUB" in `MoexBondParsing`. Honesty guards: `BondSchedule` carries
  `hasUndeterminedCoupons` (floaters -> warning badge, yields are estimates);
  a published НКД older than 24h is recomputed from the cached schedule
  (`BondEntity.snapshotUpdatedAt`); the card is pull-to-refreshable via
  `BondProviding.fetchBond(symbol:)`; the tax simplification (flat rate, no
  ЛДВ) is disclosed in the deposit-comparison footer. Card inputs are drafted
  via `CalcDraftStore` (`CalcKind.bond`). POSITIONING: the app is a PORTFOLIO
  BUILDER — the bonds tab root is segmented "Портфели | Избранное"
  (portfolios default, `BondsSegment`); favorites rows show live prices
  (`BondSummary.lastPricePercent`/`priceChangePercent` from the ISS
  `marketdata` block: LAST ?? MARKETPRICE, % of face). STRATEGIES: the ladder
  is per-portfolio (one each, `BondLadderEntity.portfolioID`; cascade-deleted
  with the portfolio), created WITH the portfolio via the "Создать по
  стратегии" flow (see the 2026-07-25 bullet) through
  `LadderStrategy.createLadder`,
  shown as a pinned cell on the portfolio; it is a DRAFT — edits never touch
  the portfolio until "Применить к портфелю" (replaces positions with the
  allocation; needs a valid budget), "Сбросить состояние" re-seeds from the
  portfolio, and positions landing on no rung are listed in "Вне ступеней".
  Rung-picker adds create holding-only cache rows; orphan purge keeps
  position AND ladder-rung symbols. PORTFOLIOS are multiple:
  `BondPortfolioEntity` + `BondPositionEntity` (by-ID link, CloudKit-safe;
  `PortfolioStore`); `BondEntity` is the favorites flag + reference/schedule
  CACHE only — its legacy quantity fields are migrated once into a default
  portfolio (`migrateLegacyHoldingsIfNeeded`, run by `PortfolioListViewModel`)
  and must not be read in new code. Orphan cache rows = !isFavorite && not in
  any position (`purgeOrphans(keepingSymbols:)`). The card's portfolio section
  has a portfolio picker (MANUAL portfolios only — see the 2026-07-25
  bullet). Coupon reinvestment is PER-BOND, on
  the card: `Core.BondReinvestment.simulate` walks the bond's real schedule
  (each payout buys more of the same bond at the entered dirty price —
  constant-price assumption disclosed in the section footer). ROLES: one
  `BondEntity`, two independent roles — `isFavorite` (the tab's watch list;
  list is unlimited) and `quantityHeld > 0` (a portfolio position,
  set on the card's "Портфель" section or on the Portfolio screen). Un-starring
  keeps a row with a position; rows with no role are purged on portfolio
  reloads (`BondStore.purgeOrphans`) — never mid-edit. The Portfolio screen
  (`BondPortfolioView`, `BondsToolRoute.portfolio`) merges the positions'
  cached coupon schedules into a month-grouped payment calendar
  (`Core.BondLadder`; list or month-grid display); missing schedules are
  fetched on open AND on every re-appear (a strategy apply adds positions
  whose bonds have no cached schedule yet), with pull-to-refresh as the
  manual retry; the CALENDAR screen ensures them itself too (task +
  refreshable) — the add-sheet's one-shot fetch can still be in flight or
  failed when the calendar opens. GOTCHA (2026-07-27): "missing" includes DRY caches — bonds
  with coupon RESETS (offers, floaters) get their ISS schedule truncated at
  the reset date, so an old cache ends up all-past and the summary showed 0
  ("Всего к получению") while the bond still pays; a dry cache refetches at
  most once a day (`flowsUpdatedAt`) so truly matured bonds don't refetch
  forever (`BondPortfolioViewModel.needsScheduleFetch`). LADDERS are saved entities (`BondLadderEntity` +
  `LadderStore`; rung payload is feature-owned JSON like CalcDraft):
  `BondLadderView` lists them, "+" offers portfolio-seeded or blank creation
  (term × step -> rung grid of target dates, `LadderGrid`); the editor
  (`LadderEditorViewModel`) seats bonds PER RUNG via a picker pre-filtered to
  maturities ±1 week around the rung target, splits the budget across ALL
  rungs (empty rung = unspent slice) and per-rung across its bonds
  (`BondLadder.evenAllocation`), and charts the rungs as horizontal bars
  (rung on Y, start->maturity on X). Entry points: a tool row pinned under
  the bonds tab's search bar ("Портфель" + "Лестница облигаций",
  `BondsToolRoute`); the ladder list has an info sheet describing the
  strategy.
- Options multi-exchange (2026-07-08): DONE — US index/equity options via
  Cboe's delayed-quotes CDN on the CME context (`CMEAdapter+Options`), next
  to MOEX. `OptionChainProviding` is UNDERLYING-first
  (`fetchOptionUnderlyings` + `fetchOptionChain(underlyingAsset:)`) because
  MOEX can only fetch its whole board (the ADAPTER caches it 5 min —
  `OptionBoardCache`) while Cboe can only fetch per underlying (curated
  board, chains lazy). `OptionsViewModel` caches chains per family; the
  chain/strategy-editor screens load their chain async through it. The tab
  has the same leading `ExchangeMenu` as bonds (`options.exchange`);
  strategies rescope per exchange. First visit (no saved key):
  `OptionsRegionPolicy` — RU opens MOEX, everyone else the US board; regions
  with no home options market (neither RU nor US) also get a ONE-TIME alert
  that their exchange may come later (`options_region_notice_*`). Exchange
  switches drop the board and show the loader; a stale slow fetch is
  discarded by generation (`loadGeneration`).
- Options tab UI (phase 1): DONE — board -> chain -> card, free
  tier (only strategy creation is paid — see phase 2). `OptionsView` lists
  the market's underlyings, searched by code/name,
  sorted by option count on MOEX; one stable List (see the searchable/nav-bar gotcha).
  `OptionChainView`: series Menu + manually typed futures price (highlights
  the ATM strike and carries to the card); rows are call | strike | put,
  cells show the buyer's ГО. `OptionCardView` (drafts via `CalcKind.option`):
  premium in POINTS -> IV + greeks + expiration breakeven (Black-76),
  "what if" via `OptionScenario` (vol defaults to the solved IV; its field's
  placeholder SHOWS that IV), long/short sizing vs a MOEX deposit chosen
  inline via Menu (NOT `DepositPickerSheet` — it filters by
  `env.selectedExchange`, which may not be MOEX). The underlying price
  auto-fills from the exchange (`fetchUnderlyingPrice`) on BOTH the chain and
  the card, but ONLY into an empty field — manual/chain/draft input always
  wins; chain chips are call=green / put=red. Unit placeholders
  ("0 пт") via `DecimalField(prompt:)`; a question-mark toolbar button opens
  `OptionCardInfoView` (plain-language guide, screen `option_card_info`).
  Money = points × stepPrice/minStep; short sizing requires IMNP.
- Options tab UI (phase 2, strategies): DONE — the root is segmented
  "Доска | Стратегии" (board FIRST and default, `OptionsSegment`,
  `options.segment`); while search is active the board results show
  regardless of the segment (same one-stable-List rule). Strategy CREATION
  (toolbar "+" and the empty-state button) is sub-only — gated INSIDE
  `requestCreateStrategy` per the Phase 6 rule; the paywall's "Опционы"
  section advertises it. Saved strategies:
  `OptionStrategyEntity` (schema is now 10 entities) + `OptionStrategyStore`;
  legs/series/inputs live in a feature-owned JSON payload
  (`Features.StrategyPayload`, canonical strings — Decimal gotcha) that
  doubles as the draft: every editor mutation persists immediately (ladder
  semantics). Creation: "+"/empty-state -> `StrategyCreateView` sheet (name
  optional + family list from the board cache) -> pushes the editor.
  `OptionStrategyEditorView`/`ViewModel`: legs picked from the cached chain
  (side/type/series/strike picker; premiums typed manually), plus underlying
  futures legs for covered shapes; ONE series per strategy — the first option
  leg LOCKS the expiration (payoff math needs a common expiry; calendar
  spreads out of scope), removing the last option leg unlocks it. Payoff =
  exact `Core.OptionPayoff` (breakevens, max profit/loss with "Не ограничен",
  Swift Charts profile line + zero rule + breakeven points), hidden until
  EVERY leg is priced (`unpricedLegCount` footer instead — a 0-premium chart
  misleads). What-if = `OptionScenario` (vol REQUIRED before expiry — no
  per-leg IVs here; one vol for all legs, disclosed). Templates (toolbar
  menu): bull spread / straddle / strangle / iron condor / covered call —
  seeded around the ATM strike of the nearest series (needs a typed futures
  price; indices clamp to the strike grid; premiums stay blank), replacing
  legs asks for confirmation. Point value snapshots from the first picked
  leg (money readouts work offline); money = points × that snapshot.
- Bond bucket strategies (2026-07-07): DONE — bullet ("Пуля"), barbell
  ("Штанга") and monthly coupon income ("Ежемесячный доход") join the ladder
  (sub-only, same gate; since 2026-07-25 the strategy is picked when the
  portfolio is CREATED — see the next bullet). A portfolio
  follows ONE strategy total (ladder OR one bucket
  kind). ONE generic frame: `BondStrategyEntity` (schema is now 11;
  `kindRaw` discriminator, cascade-deleted with the portfolio) +
  `BondStrategyStore`;
  buckets + kind params live in feature-owned JSON (`BondStrategyPayload`,
  reuses the ladder's `RungBond`). `BondStrategyEditorViewModel` models every
  kind as BUCKETS with a budget share and a maturity window (bullet: 1 bucket
  around targetDate±window; barbell: short ≤X years / long ≥Y years with a %
  split; income: 1 unconstrained bucket) — seeding from positions, draft
  semantics (apply/reset/delete, keep-or-remove unassigned, empty-bucket
  warning) and `BondLadder.evenAllocation` are the ladder's rules verbatim.
  Income: coupon months derive from the bond CACHE (nextCouponDate +
  couponPeriodDays via `Core.BondIncome.couponMonths` — no schedules needed),
  the editor shows a 12-month coverage grid, and "Подобрать автоматически"
  greedy-covers open months from the market list
  (`BondIncome.greedyCover`). Pinned portfolio cells generalize to one per
  built strategy (`strategyCell`); the orphan purge keeps position ∪ ladder
  ∪ bucket-strategy symbols.
- Manual vs strategy portfolios (2026-07-25): DONE — portfolio creation is a
  two-step choice ("Создать вручную" | "Создать по стратегии",
  confirmationDialog on the bonds tab's "+"). MANUAL =
  `BondPortfolioEntity.isStrategyManaged == false` (the stored default; also
  what every pre-split portfolio migrates to): positions edited directly
  ("+" add screen, swipe-delete, quantity/price fields, the bond card's
  portfolio picker) and NO strategy UI at all (the old per-portfolio
  "Стратегии" picker/tool button is gone). STRATEGY-CREATED =
  `isStrategyManaged == true`: made by `StrategyPortfolioCreateView`
  (name + strategy list; ladder asks term × step first; sub-gated INSIDE the
  dialog action, `AnalyticsFeature.strategies`), starts EMPTY, pins its
  strategy cell(s) under a "Стратегия" section header (name-only cells; the
  ladder cell keeps its rung count), and its positions change ONLY via the
  strategy's
  "Применить к портфелю" — the holdings render read-only, no add/delete, and
  the bond card's picker excludes it. The creation dialog is ANCHORED to the
  toolbar "+" (a content-attached confirmationDialog springs from the list
  on iPad). The summary section shows a rough annual yield row (next-year
  coupons / cost basis, always "≈";
  `approximateAnnualYieldPercent`). Bonds picked into a strategy/ladder from
  the market pre-fill the CURRENT price
  (`BondSummary.strategySeedBondPrice` = face × lastPricePercent + НКД);
  when the price didn't load it falls back to the FACE VALUE and the row is
  marked (`RungBond.isPriceFallback`, optional for old payloads; cleared on
  manual edit) — the editors show an orange warning icon + footer. Managed
  rows in the portfolio list show the strategy's name
  (`PortfolioListViewModel.strategyName`, needs the ladder/strategy stores
  passed to the list VM). Both kinds keep summary + payment
  calendar + holdings and both rename/duplicate;
  `PortfolioStore.duplicatePortfolio` copies the strategy/ladder drafts
  (managed source only) along with the flag. Deleting the strategy from its
  editor CONVERTS the portfolio to manual
  (`PortfolioStore.setStrategyManaged`) — positions stay. One-time repair:
  `migrateStrategyManagedIfNeeded` (run by `PortfolioListViewModel.init`)
  flips pre-split portfolios that already had a draft to strategy-managed.
  The screenshot seed marks its bullet-strategy portfolio managed so the
  pinned cell still renders.
- Bonds multi-exchange (2026-07-07): DONE — US Treasuries via the official
  TreasuryDirect API, attached to the CME exchange context (USD deposits,
  non-RU region default; `CMEAdapter+Bonds` conforms `CMEAdapter` to
  `BondProviding`), and German federal securities (Bund/Bobl/Schatz) via
  ESMA FIRDS (reference) + Bundesbank BBSSY (daily prices), attached to the
  EUREX context (EUR; `EurexAdapter+Bonds`; ICMA effective-annual yields =
  the protocol default). The bonds tab is no longer MOEX-pinned: the market
  switcher (`ExchangeMenu(options:)`, leading navbar) appears once >1
  bond-capable exchange registers; the selection persists
  (`bonds.exchange`), portfolios/favorites/search all rescope (stores were
  exchange-keyed from day one; `PortfolioListViewModel` is bound to one
  exchange — recreated on switch). First visit (no saved key):
  `BondsRegionPolicy` — RU opens MOEX, the euro area
  (`AppEnvironment.euroAreaRegions`) Eurex/Bunds, everyone else US
  Treasuries; regions with no home bond market also get a ONE-TIME alert
  (`bonds_region_notice_*`; the OK button reuses
  `options_region_notice_ok`) — same pattern as `OptionsRegionPolicy`.
  Manual bond entry for unsupported markets was CONSIDERED and REJECTED for
  this version (product owner, 2026-07-08). YIELD CONVENTION: `Core.YieldCompounding`
  (annual | semiannual) parametrizes YTM/duration/convexity discounting
  ((1+y/m)^(m·t); D_mod = D_mac/(1+y/m));
  `BondProviding.yieldCompounding` (default .annual) tells the card which
  one the market quotes — MOEX effective annual, US Treasuries semiannual
  BEY (card shows a footnote; resolved in `loadFlows` BEFORE the cache
  early-return so cached cards get it too).
- Trade journal: DONE — a valid sizing saves from the lot calculator as an open
  `TradeEntity` (snapshotting minStep/stepPrice/commission so closing works
  offline and survives rollover); the journal segment on the futures tab closes
  trades by exit price via pure `Core.TradePerformance` (P/L incl. round-trip
  commission, R-multiple) and shows per-exchange stats (winrate, total result,
  average R) in `TradeJournalViewModel`. The journal is unlimited on the free
  tier; the PnL analytics screen is the paid part. Tested in
  Core/Persistence/Features.

## Roadmap — next version (selected by product owner, 2026-07-03)

Journal:
- Partial exits: close a trade with multiple exit prices (e.g. 50% of lots at X,
  rest at Y). Changes the journal data model — exits become a collection on
  `TradeEntity` (mind the CloudKit rules + `planKey` Decimal gotcha).
- Notes & tags per trade, filterable.
- CSV export of the journal.
- Advanced stats: equity curve, profit factor, max drawdown, win/loss streaks.

Calculators:
- Stop-loss suggestion: ATR-based (needs a candles endpoint on `ExchangeAdapter`
  + ISS candles parsing) and/or % of price/margin.
- Risk/Reward calculator screen (engine already exists in `Core` since Phase 1).

Exchanges (the big one — do the Core generalization once, then both adapters):
- Generalize `Core` sizing to margin-by-leverage and percentage commissions
  (current model assumes fixed stepPrice + fixed initial margin per contract).
- Binance futures adapter (note: geo-restricted for RU users).
- Bybit futures adapter.
- Both have perpetuals — the "dated contract" assumption (expiration, rollover)
  must become optional per instrument.

Platform:
- App Intents / Siri Shortcuts for quick lot calculation (also the foundation
  for interactive widgets later).

Explicitly rejected for this version (do not build unprompted): home-screen
widget, AI trade recommendations, live quotes autofill, price alerts,
share-calc-as-image.

## Domain rules that matter

Position sizing (per lot, round-trip commission included):
```
riskMoney   = deposit * riskPercent
lossPerLot  = adverseTicks(entry, stop) * stepPrice
riskPerLot  = lossPerLot + commissionRoundTrip
lotsByRisk  = floor(riskMoney / riskPerLot)
lotsByMargin= floor(deposit / initialMargin)
recommended = min(lotsByRisk, lotsByMargin)
```

Averaging: a single common stop on all legs; budget grows per leg.
```
positionCount = existing.count + 1        // OPEN ASSUMPTION: counts the NEW leg too
riskBudget    = deposit * riskPercent * positionCount
newLots       = floor((riskBudget - existingRiskAtStop) / riskPerNewLot)   // margin-capped
```
A leg in profit at the common stop contributes NEGATIVE risk (frees budget). Do not
"fix" this. The `positionCount` definition is unconfirmed with the product owner —
flag before changing it.

## Verified MOEX ISS field mapping (FORTS `securities` block)

```
symbol             <- SECID
family             <- ASSETCODE
displayName        <- SHORTNAME
minStep            <- MINSTEP
stepPrice          <- STEPPRICE
initialMargin (ГО) <- INITIALMARGIN
exchangeFeePerSide <- BUYSELLFEE
expiration         <- LASTTRADEDATE   (YYYY-MM-DD, Europe/Moscow)
```
ISS JSON is a dict of blocks, each with `columns` + `data`. Numbers are decoded as
`Decimal`. All FORTS contracts are dated (perpetual support is for future exchanges).

## Verified MOEX ISS mapping — bonds & options (2026-07-04)

Bonds (`engines/stock/markets/bonds/securities`, parsed in `MoexBondParsing`):
```
symbol <- SECID, isin <- ISIN, faceValue <- FACEVALUE, currency <- FACEUNIT,
couponValue/COUPONVALUE, couponPercent/COUPONPERCENT, couponPeriodDays/COUPONPERIOD,
nextCoupon/NEXTCOUPON, maturity/MATDATE, offer/OFFERDATE + BUYBACKPRICE, НКД/ACCRUEDINT
```
- The list has one row PER TRADING BOARD — dedupe by SECID (first wins).
- "No date" is the string `"0000-00-00"`, not null.
- SECTYPE (verified live): 3=ОФЗ, 4=субфедеральные, C=муниципальные,
  6=корпоративные, 7=МФО, 8=биржевые -> mapped to the coarse
  `BondCategory` (government/regional/corporate), which drives `BondIcon`.
- Schedules: `securities/{secid}/bondization` (blocks `coupons`/`amortizations`,
  LOWERCASE columns, `value_rub`), paginated `limit<=100&start=N` — page until a
  short page. Floater coupons that are not set yet have `value: null` — they are
  ESTIMATED from the last known coupon (`BondCashFlow.isEstimated`, "≈" in UI);
  the estimation seed carries across pages. Weekend-dated payments are shifted
  to the next business day for the calendar
  (`BondLadder.calendar(shiftingToBusinessDays:)`; weekends only, no RU holiday
  calendar). `LadderPayment` splits coupon vs principal money — amortizing
  bonds pay both on one date and the merged sum reads as a "wrong coupon".

## Verified Cboe mapping — US options (2026-07-08)

`cdn.cboe.com/api/global/delayed_quotes/` (parsed in `CboeParsing`): Cboe's
own CDN, free, no auth, ~15-min delayed; NOT a documented API — parse
defensively. `options/{symbol}.json` = the whole chain (SPX ≈ 30k rows,
13 MB — always per underlying) + the underlying's `current_price`;
`quotes/{symbol}.json` = the tiny price-only document.
```
instrument <- OCC symbol, parsed FROM THE END (root length varies, SPX vs
SPXW): …root + yymmdd + C|P + strike×1000 (8 digits)
```
- Index symbols carry a "_" prefix ("_SPX", "_XSP") — keep it in API calls,
  strip it in UI (`displayCode`). No "list all underlyings" endpoint — the
  board is `CboeParsing.curatedUnderlyings` (SPX/XSP + liquid ETFs/stocks).
- Premium-style: NO margins (marginBuy/Sell nil → short sizing honestly
  unavailable); premiums in USD/share with a 100× multiplier — minStep 0.01
  / stepPrice 1 makes the app's point value exactly 100.
- Delayed bid/ask mid lands in `OptionSummary.referencePremium` (chain cells
  show it instead of MOEX's ГО); the card's premium stays typed manually.
- Equity options are AMERICAN — the Black-76 card shows the premium-style
  footer with an approximation caveat (`options_board_footer_cboe`).

## Verified FIRDS + Bundesbank mapping — German federal bonds (2026-07-07)

Reference — ESMA FIRDS Solr (`registers.esma.europa.eu/solr/esma_registers_firds/select`,
parsed in `GermanBondParsing`): query `lei:<Bund LEI> AND type_s:parent AND
bnd_maturity_date:[<ISO instant> TO *]` with `group=true&group.field=isin`
(one doc per ISIN server-side; ungrouped, an ISIN repeats once PER VENUE).
```
isin, exact maturity <- bnd_maturity_date, coupon % <- bnd_fixed_rate,
name <- gnr_full_name (INCONSISTENT: "DBR 2 1/2 08/15/46", "Bund 41",
"Bundesobl.Ser.193…" — display names are BUILT from reference data)
```
- GOTCHA: Solr `NOW` matches nothing on this index — use explicit instants.
- GOTCHA: the index is schema-loose AND the serialization differs by query
  shape — `bnd_fixed_rate` is a NUMBER in plain responses but a STRING in
  grouped ones (verified live: 254/258 grouped docs). `FIRDSBondDoc` decodes
  every field leniently; a malformed field drops the doc, never the response.
- GOTCHA: ESMA's Solr intermittently answers 5xx (504 under load for queries
  that normally take <1s) — `FIRDSClient` retries transient failures with a
  short backoff (`BundesbankClient` does the same); do NOT "fix" this by
  reshaping the query (ungrouped/paged variants measured 12s+ and larger).
- EXCLUDE by name markers: DBRR/DBRS/"o.Zinssch."/"Kupons per" (STRIPS),
  DBRi/"Inflationsindex" (linkers), BUBILL/"Unv.Schatz" (discount bills).
- Bund/Bobl/Schatz pay ONE annual coupon on the maturity anniversary — the
  schedule is generated locally; НКД = ICMA actual/actual in whole UTC days.

Prices — Bundesbank SDMX (`api.statistiken.bundesbank.de/rest/data/BBSSY/`,
key `D.KCP.EUR..{isin1}+{isin2}.`): KCP = clean % of face, KDP = dirty.
- GOTCHAS: exact SDMX Accept header required (else 406); `lastNObservations`
  ignored — bound with `startPeriod` (~10 days for last price + day change);
  holidays come as "." observations (skip); HTTP 404 = "series not tracked",
  treated as no prices, not an error.

## Verified TreasuryDirect mapping — US Treasuries (2026-07-07)

`https://www.treasurydirect.gov/TA_WS/securities/search?format=json` +
`type=Note|Bond` or `cusip=...` (parsed in `TreasuryParsing`):
```
symbol <- cusip (no ISIN in the feed), coupon % <- interestRate (string),
maturity/dated/issue <- *Date ("yyyy-MM-dd'T'HH:mm:ss", US Eastern)
```
- GOTCHA: the `days` query param is IGNORED — a type query returns the FULL
  auction history (~2k rows for Notes). Filter maturity > now and dedupe
  reopenings by CUSIP (latest issueDate wins) client-side.
- No secondary-market prices (auction data only): `fetchBondPrices` returns
  `[:]`, favorites fall back to the coupon, the card price is typed manually.
- Schedules are GENERATED locally (exact rate/2 per 100 face, semiannual
  from maturity back to datedDate); НКД is computed from that schedule in
  whole US-Eastern calendar days (raw time intervals skew across DST) — the
  feed's accrued is as of the auction issue date, stale by construction.
- TIPS/FRN excluded (separate `type`s + the `tips` flag guard): variable
  base/coupon breaks the fixed-schedule math.

FORTS options (`engines/futures/markets/options/securities`, `MoexOptionParsing`):
```
type <- OPTIONTYPE ("C"/"P"), strike <- STRIKE, underlying futures <- UNDERLYINGASSET,
family <- ASSETCODE, expiration <- LASTTRADEDATE, ГО buy/sell <- IMBUY / IMNP,
fees <- BUYSELLFEE + EXERCISEFEE (there is NO INITIALMARGIN column here)
```
- GOTCHA: the endpoint IGNORES an `assetcode` query param (verified live) — fetch
  the whole board (~36k rows, narrow columns) and filter by ASSETCODE client-side.
- MOEX options are margined (premium is not paid upfront; buyer posts IMBUY).
- Underlying price (`fetchUnderlyingPrice`, verified live 2026-07-06): GOTCHA —
  UNDERLYINGASSET is a FORTS futures SECID only for futures-style options;
  premium-style options sit on a SPOT underlying (TQBR share "SBER", CETS pair
  "USD000UTSTOM"/"GLDRUB_TOM", or the IMOEX index). Resolution probes in order:
  forts single-security -> shares/boards/TQBR -> selt/boards/CETS -> index
  (board-scoped because spot markets return one row PER BOARD, odd lots
  first). Live price = marketdata `LAST` ?? `CURRENTVALUE` (indices); fallback
  securities `LASTSETTLEPRICE`/`PREVSETTLEPRICE` (futures) ?? `PREVPRICE`
  (spot). GOTCHA: ISS silently DROPS unknown requested columns — never assume
  a requested column comes back (this also lets one column set serve all four
  markets).

## Adding a new exchange

Conform a new type to `ExchangeAdapter`, add a case to `ExchangeID`, register it in
`ExchangeRegistry`. No changes to `Core` or `Features` should be required.
