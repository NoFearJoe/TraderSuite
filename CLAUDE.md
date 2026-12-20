# TraderSuite — guidance for Claude Code

Native apps that help traders size positions and manage risk. Primary exchange:
MOEX (futures + bonds + options), plus CME, Eurex and SGX futures, US Treasuries,
US options and German federal bonds.

## Repository layout

```
ios/        iOS + macOS app (SwiftUI, Swift 6), the reference; see ios/CLAUDE.md
android/    Android app (Kotlin, Compose), being ported; see android/CLAUDE.md
web/        browser version (TypeScript, React), planned; see web/CLAUDE.md
docs/       public website + privacy policy
.claude/    Claude Code skills: store screenshots/previews for iOS and Google Play (run from the root)
CLAUDE.md   this file: everything that holds on EVERY platform
RELEASE_TODO.md  what the owner still has to do before the release
README.md
```

Where things go:

- A fact that holds on every platform (domain formula, product decision, API
  behaviour) belongs HERE. A platform's toolchain, code structure and framework
  gotchas belong in that platform's `CLAUDE.md`.
- The platforms share no code. iOS is the reference implementation: until
  Android catches up, the `Status` section of `ios/CLAUDE.md` is the detailed
  feature spec, and the `TraderSuiteKit` tests are the behavioural spec.
- Type names below (`MoexBondParsing`, `ExchangeAdapter`, `TradeEntity`, …) name
  the iOS implementation; Android should mirror them unless there's a reason not to.

## Conventions on every platform (do not regress)

- ALL monetary math uses an exact decimal type, never binary floating point.
  Round to the contract tick. DOCUMENTED EXCEPTION: model math with no closed
  decimal form (Black-76, YTM/IV solvers, duration/convexity) runs in floating
  point internally; only the API boundary is decimal. Model outputs are
  estimates — never feed them into ledger-style exact-money comparisons.
- The calculation engine is pure and deterministic — no I/O, no UI — and every
  change to it is covered by tests.
- Network code and parsing stay apart, so parsing is pure and unit-testable.
- Rollover/expiration is exchange-agnostic: features resolve the front contract
  through the exchange adapter and never reach into exchange-specific parsing.
  A futures expiration is a midnight of its exchange's zone (Moscow, Chicago, Berlin,
  Singapore), so its display, status and reminders all read it in THAT zone: in Moscow
  time an SGX contract shows the day before and reads as expired on its last trading
  day. Option expirations read in their exchange's zone too: a Cboe expiration is the New York
  close, which in winter is already the next day in Moscow. Only these do: Treasuries are New
  York midnights, which CME's Chicago would shift.
- A contract's price shows at least two decimals and as many as its tick has: FX ticks
  go down to 0.0000005. A strike shows as many as it has: MOEX lists 1.195 and 0.081.
- A price field autofilled from the exchange is not saved in a draft or a strategy, only a typed
  price is: restored later it would be stale, and an existing value blocks a new autofill.
- System side effects (notifications) sit behind an interface so view models
  stay testable. UI is MVVM: view models hold input/parse logic, stay free of
  the UI framework and are unit-tested. Number input tolerates a decimal comma
  and grouping spaces.
- Five UI languages at full key parity: RU, EN, DE, FR, IT. DE uses the informal
  "du" and "Depot" for the trading account vs "Festgeld" for the bank-deposit
  comparison. Minimal formatting in user-facing copy.

## Product rules on every platform

- Exchange availability: CME/Eurex/SGX register everywhere, MOEX ONLY where the
  device region is RU or Russian is the primary device language (2026-10-12,
  product owner). The first-launch exchange follows the device region. Exchange
  switchers list what the registry has, not every known exchange; a persisted
  selection the registry no longer has falls back to the region default.
- Navigation: asset-class tabs Фьючерсы | Облигации | Опционы | Настройки
  (Settings last). Each asset class keeps its own journal.
- Deposits are scoped per (exchange, instrument class). They open from the futures and options tabs,
  not from Settings — they are the calculators' input, not a setting. The risk is chosen on the
  calculators; a futures deposit may carry an optional DEFAULT risk that picking it (or opening a
  calculator with no draft) applies (web 2026-11-22, iOS 2026-12-20; Android still has none).
- Web features in iOS (product owner, 2026-12-20): iOS gets everything the website has beyond the apps
  (`web/CLAUDE.md` "Product decisions": trade statuses + planning, partial exits, take-profits, stop at
  breakeven, the journal summary, insights, the AI prompt, the lot calculator's three modes, bond
  portfolio analytics + taxes, screener, compare, purchase preview), with the web's rules. NOT ported:
  the interactive tutorials (later) and anything web-only (ads, SEO, proxy, app promo). Android is NOT
  touched, so iOS adds no analytics events (`AnalyticsTest` checks the catalogs match). The ИИС-Б/ИИС-3
  tax exemption assumes the account's terms are met (confirmed).
- The website is free for everyone and earns from ads; it has no accounts, no settings tab, no
  reminders, no MOEX region restriction and its own privacy policy (product owner, 2026-11-07). Its
  futures deposits (name, balance, optional default risk) live in the browser's preferences, several
  per exchange (2026-11-22; before that a single typed amount). Details in `web/CLAUDE.md`.
- Distribution decides the money: a build from RuStore has EVERY paid feature free and sells nothing
  (product owner, 2026-11-04: no legal entity to take payments in Russia). The App Store and Google
  Play builds sell the subscription under the rules below. It's a build choice, never a region check.
- FREE: watchlists, bond favorites, the journal, expiration notifications and
  the options board/chain/card. PAID (limits: 1 deposit per exchange per
  instrument class, 1 bond portfolio): more deposits, PnL analytics (Android only: FREE on iOS since
  2026-12-20, product owner), extra bond
  portfolios (creation AND duplication), bond strategies and option strategy
  CREATION (existing strategies stay viewable/editable); on iOS also (2026-12-20) trade planning (with
  its insights and P&L simulation; the AI prompt was dropped on iOS 2026-12-20), bond portfolio analytics (with the purchase preview),
  the screener and compare. Trade statuses, partial exits, take-profits, breakeven, the journal summary
  and the calculator modes stay free (the journal is free). Locked entry points are
  visibly marked and gate inside the action. The iOS paywall lists planning where trade
  analytics used to be (`pro_feature_planning_*`).
- Expiration reminders fire at 9:00 in the device's time zone: the setup screen promises that time.
- Analytics: iPhone/iPad and Android (both stores) report to AppMetrica with the SAME event catalog
  (iOS `AnalyticsEvents.swift`, Android `features/Analytics.kt`; `AnalyticsTest` checks they match);
  Mac has none. No advertising ID, no crash reports. The privacy policy says exactly this and lists what
  is sent, so changing either means changing it too.
- The bonds tab is positioned as a PORTFOLIO BUILDER. A portfolio is manual or
  strategy-created, never both; a strategy-created portfolio's positions change
  only through its strategy.
- Manual bond entry for unsupported markets was REJECTED for this version
  (product owner, 2026-07-08).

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

## Futures specs outside MOEX

CME, Eurex and SGX specs and margins come from a static catalogue updated with app
releases; margins are approximate. No live CME margin: `www.cmegroup.com` answers 403
"blocked due to suspected web scraping" (2026-11-04). Do not work around the block.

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

GOTCHA (verified 2026-11-25, also from SSL Labs in the US): every MOEX host (iss.moex.com,
www.moex.com, apim.moex.com, …) serves a `*.moex.com` certificate issued by the Russian Trusted Sub CA
(Минцифры), whose root browsers, Node and, by default, iOS and Android don't trust. ISS itself answers
fine. A client must trust that root for `*.moex.com` only (keeping the public roots: MOEX also holds
HARICA/GlobalSign certificates and may switch back). Root SHA-256
`D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31`, as
Gosuslugi publishes it, valid until 2032-02-27. The website goes through its proxy (`web/CLAUDE.md`);
iOS trusts it in `ExchangeKit/MoexTrust.swift` (2026-12-20, `ISSClient`'s default session) AND needs an ATS
exception for `moex.com` in `ios/App/Info.plist`: ATS checks system trust BEFORE the session delegate, so
without it the app fails with -1200/-9802 while package tests (no ATS) pass; Android is
NOT fixed yet.

## Verified MOEX ISS mapping — bonds & options (2026-07-04)

Bonds (`engines/stock/markets/bonds/securities`, parsed in `MoexBondParsing`):
```
symbol <- SECID, isin <- ISIN, faceValue <- FACEVALUE, currency <- FACEUNIT,
couponValue/COUPONVALUE, couponPercent/COUPONPERCENT, couponPeriodDays/COUPONPERIOD,
nextCoupon/NEXTCOUPON, maturity/MATDATE, offer/OFFERDATE + BUYBACKPRICE, НКД/ACCRUEDINT
```
- The list has one row PER TRADING BOARD — dedupe by SECID (first wins).
- "No date" is the string `"0000-00-00"`, not null.
- Web analytics (verified live 2026-12-06): `marketdata_yields` (one row per board, first wins):
  EFFECTIVEYIELD (% ; 0 = not quoted; a bond days from redemption can quote millions of %),
  DURATION (days), GSPREADBP, YIELDDATETYPE MATDATE | OFFER | MBS. BONDTYPE ("Облигация с плавающим
  купоном", "Амортизируемая облигация", …) and COUPON_DETAILS ("Ключевая ставка", "Ставка RUONIA",
  "ИПЦ", "Фиксированный …") give the coupon type. BUYBACKPRICE is a PERCENT of face (100), not money.
  Issuer: `securities.json?q=<SECID>` with lowercase `secid`, `emitent_id`, `emitent_title` (the legal
  form spelled out). ОФЗ zero-coupon curve: `engines/stock/zcyc.json?iss.only=yearyields` (`period`
  years, `value` %, `tradedate`). Perpetuals have MATDATE "0000-00-00" and no principal in bondization.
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
- EXCLUDE by name markers: DBRR/DBRS/"o.Zinssch."/"Kupons per"/"Strip" (STRIPS),
  DBRi/"Inflationsindex" (linkers), BUBILL/"Unv.Schatz" (discount bills).
- GOTCHA (verified live 2026-11-04): the LEI query also returns other issuers' paper
  (NRW, KfW in USD/GBP, corporates with maturity 9999-12-31) and STRIPS with no marker
  ("DEGV IO Str", "Bundesrepublik Deutschland  Bond" at rate 0). So the first word of the
  name is an ALLOWLIST: DBR/OBL/BKO always; Bund/Bundesrep/Bundesobl/… only with a coupon.
- Bund/Bobl/Schatz pay ONE annual coupon on the maturity anniversary — the
  schedule is generated locally; НКД = ICMA actual/actual in whole UTC days.

Prices — Bundesbank SDMX (`api.statistiken.bundesbank.de/rest/data/BBSSY/`,
key `D.KCP.EUR..{isin1}+{isin2}.`): KCP = clean % of face, KDP = dirty.
- GOTCHA (verified live 2026-11-07): the CSV follows `Accept-Language` — German (and no header) is
  `;`-separated with German titles, English is `,`-separated with quoted titles that contain commas.
  Browsers (and URLSession) send the header: detect the delimiter and honour quotes (web
  `GermanBondParsing.parsePrices`).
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
  from maturity back to datedDate; a month-end maturity pays on month ends, and
  every date is computed from the maturity, since stepping from the previous date
  drifts: Aug 31 -> Feb 28 -> Aug 28. The feed has no coupon-date field to check
  against: `firstInterestPaymentDate` is always null); НКД is computed from that schedule in
  whole US-Eastern calendar days (raw time intervals skew across DST) — the
  feed's accrued is as of the auction issue date, stale by construction.
- TIPS/FRN excluded (separate `type`s + the `tips` flag guard): variable
  base/coupon breaks the fixed-schedule math.
