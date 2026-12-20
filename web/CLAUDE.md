# TraderSuite Web — guidance for Claude Code

The browser version of TraderSuite: the same calculators, bonds and options as the apps, free, paid for
by ads. Domain rules, product rules and the verified exchange API mappings are shared — see
`../CLAUDE.md`. The Android app (`../android/`) is the closest reference: it is a complete, tested port
of iOS in a similar language. Read `../ios/CLAUDE.md` `Status` for the detailed feature spec.

ALL PATHS BELOW ARE RELATIVE TO `web/` unless stated otherwise.

## Status

- Foundation DONE (2026-11-07): `core` (all Android engine tests), `exchange` (all Android tests + a
  live smoke test, `LIVE_EXCHANGE_TESTS=1`), `persistence` (Dexie, all Android tests),
  i18n (strings generated from Android), the shell, shared components, `AppEnvironment`, formatting,
  expiration status.
- Journal + trade planning DONE (2026-11-21): statuses, take-profits on both calculators, journal and
  planning screens with tutorials (`TradeJournal.ts`, `ui/Trades.tsx`, `ui/TradeTutorials.tsx`).
- Tabs DONE (2026-11-07): futures (favorites, lot + averaging calculators with the contract info),
  bonds (portfolios, search, card, payment calendar, ladder + strategies),
  options (board, chain table, card, strategies with the payoff chart).
  All Android view-model tests ported except reminders/region-policy ones; checked in a browser
  against live MOEX, CME/Cboe/TreasuryDirect and FIRDS/Bundesbank, desktop and phone.
- Deployment to Yandex Cloud prepared (2026-11-08), never run: no account yet. Not done: ads
  (network not chosen), analytics (later), PWA offline
  caching, per-tab code splitting (one ~850 KB bundle), a browser end-to-end test suite.
- Visual checks: `npx vite`, then `npx -y playwright@1.65.0 screenshot --channel chrome
  --viewport-size=390,844 --wait-for-timeout=6000 '<url>' out.png` (headless Chrome's `--window-size` can't go
  below ~500 px). For flows, a Node script `require('playwright')` with `NODE_PATH` pointing at the npx
  cache's `node_modules`.

## Product decisions for the web (product owner, 2026-11-07)

- FREE: every paid feature of the apps is free, nothing is sold, there is no paywall and no PRO marks.
  Money comes from ads (network and placement not chosen yet, see `../RELEASE_TODO.md`).
- No accounts and no sync: data lives in this browser only. No backup or export/import either
  (owner, 2026-11-07: not wanted).
- MOEX is NOT restricted by region: every exchange is available to everyone. The first-visit default
  exchange follows the browser language (`ru` -> MOEX), as a default, not a restriction.
- No expiration reminders (a browser can't schedule them reliably). The watchlist still shows the
  expiration status.
- No analytics for now (a TODO). If added, the web privacy policy changes with it.
- Its own privacy policy, separate from the apps' `docs/privacy.html`.
- No settings tab. What the apps' settings hold moves elsewhere: the language switcher sits in the
  header, support and privacy links in the footer; subscription, rate and share-the-app have no web
  counterpart.
- Hosting: Yandex Cloud (product owner, 2026-11-08). It must open reliably from Russia: Russian ISPs
  throttle Cloudflare, Hetzner, DigitalOcean and OVH since 2025-06 (~16 KB per connection), so no
  Cloudflare/Vercel/Netlify. One API Gateway serves the bucket and `/api/*` on one domain; see Deploy.
- Navigation (product owner, 2026-11-07): the right (detail) pane is NEVER empty. Futures: a
  calculator picker on top of the pane (lot sizing, averaging), the calculator, and the contract's
  info to its right, a column from the top of the pane (2026-11-17); the middle pane is the favorites list only, and tapping a contract just makes it
  the current calculator's contract. Bonds: a portfolio is always open; a bond card from search opens in
  the right pane with Back to the portfolio. Options: the selected underlying's chain is always open.
- Trade journal and trade planning ON the web (product owner, 2026-11-21; reverses "no journal" of
  2026-11-07). Rules:
  - Statuses `planned` (start) -> `open` ("В работе") -> `closed` ("Завершена"); planned may jump to closed,
    open only closes, closed is final (`TradeStatus.next`). Moving to open restamps `openedAt`.
  - Completing asks for an exit price: it books the result (`TradePerformance`, commission included);
    left blank, the trade closes without a result, which the stats skip.
  - Partial exits (product owner, 2026-11-22; `TradeEntity.exits`, `TradeJournal.exit`): an open trade
    closes in parts ("Закрыть часть" in the status menu; the completing dialog asks for the lots too, all
    left by default). A part books its own result; the trade stays open until the exits cover every lot,
    then `profit` = their sum and `exitPrice` = their lots-weighted average (both null if a part had no
    price). `lots` stays the whole position. The closed part is OUT of every planning figure
    (`TradeFigures` counts the held lots: risk pro rata, margin, value, and the take-profits with the
    closed lots taken off the levels in order, `remainingTakeProfits`), so also of the P&L chart, the
    AI prompt and the trade dialog (`TradeEditorViewModel.heldFigures`: it still sizes and saves the
    whole position, but shows "N of M held" and the figures of the held lots). A planned trade closes whole; editing can't size a trade below its closed lots. Stored as
    a list on the trade row (no schema bump); older rows decode with none.
  - Journal summary (product owner, 2026-11-23; `JournalSummary`, `ui/JournalSummary.tsx`, on top of the
    journal, the selected deposit's trades): completed (with a result) out of all, the result in money and
    as a share of the deposit's balance, the average R, win rate, average win and loss, reward/risk made
    (average win over average loss) beside the one planned, "Plan achieved" (the average R made over the
    average R planned on the completed trades that had take-profits, as two bars), the most traded family
    (all statuses), the most profitable and the biggest losing family (only if it lost), the best and the
    worst trade. Results count what the trades have booked (`TradeResult`, product owner 2026-11-23): a
    completed trade with an exit price, and the priced parts of a trade in progress (a part closed is money
    made); a part's R is over its share of the planned risk, and it compares with the plan's R/R as is (the
    same per lot). Unpriced parts count nowhere. A period over the summary (product owner, 2026-11-23; `JournalPeriod`): Неделя |
    Месяц | Всё время, all time by default and not saved; a week or a month opens a stepper (‹ 16–22 нояб. ›,
    no step past the current one). Inside a period count only what was booked in it: a completed trade
    whole, by the day it completed (even with parts closed earlier); a trade in progress, the parts closed
    in it. The most traded family is then among those trades, and the "all N: …" line hides. Weeks run
    Monday to Sunday, days in Moscow time (the zone `formatDate` shows).
  - Stop at breakeven (product owner, 2026-11-23; `TradeEntity.stopAtBreakeven`, no schema bump): a trade
    in progress can be marked as having its stop moved to the entry price ("В безубыток" on its planning
    card and in its menu, "Вернуть стоп" undoes it; counts only while OPEN, `TradeEntity.atBreakeven`).
    Its figures then risk only the round-trip commission of the lots held, so the planning sums, the
    insights, the P&L chart and the AI prompt see that. It has no reward/risk of its own and the totals'
    reward/risk leaves it out (a near-zero risk would swell the ratio); its take-profit still sums. The
    risk tile says how many are at breakeven; the insights' outlier rule ignores it. `stopPrice` keeps
    the planned stop: the journal measures R by the planned risk as before.
  - Take-profits (optional, several) on both calculators and on trades: a level = price + lots; blank
    lots split the rest evenly, first levels take the remainder (`core/TakeProfits.ts`). Typed lots over
    the position are an error; under it, the rest shows as "without take profit". The averaging
    calculator's levels are for the WHOLE position from the average price.
  - "Save to journal" saves the calculator's plan as planned; once saved the calculator shows its status
    (switchable), "update" when lots/risk/levels differ, and delete. Matched by planKey among trades not
    closed yet (`TradeJournalStore.activeTrade`). Averaging saves the NEW leg (its entry, the common stop,
    its lots and risk; levels carried with blank lots).
  - Pages (product owner, 2026-11-21): the sidebar lists Калькуляторы | Журнал | Планирование under
    "Фьючерсы" (`FUTURES_PAGES` in `ui/shell.tsx`); a phone has the same three as a segmented control on
    top (`FuturesPagePicker`). The favorites pane shows ONLY with the calculators; `/futures/journal` and
    `/futures/planning` are per exchange (`?exchange=`, an exchange menu beside the title) and take the
    whole pane. The calculators' picker is lot sizing | averaging.
  - Planning: a column per favorite (even empty, its "+" adds a trade in a dialog sized like the lot
    calculator), then contracts with trades not in the favorites. Shows planned + open trades only, open
    first, then planned, each by entry price ascending. "Hide" (`TradeEntity.isHidden`) keeps a trade
    visible, dimmed, and out of every sum. Their number (those the scope would count) sits in the summary's "Сделки" tile, no separate note (2026-11-22). Sums: trades, position value, loss at stops, margin (ГО), profit
    at take-profits, reward/risk (over trades that have levels), shares of the typed futures deposit.
    A "В работе | Все" switch over the sums (`PlanningScope`, saved in preferences): by default ONLY open
    trades count; "Все" adds the planned ones (product owner, 2026-11-21). Every active trade still shows.
    The sums sit on their own card (amount large, share of the deposit on a line below); each column's
    sums include the risk as a share of the deposit.
  - P&L chart (product owner, 2026-11-21; "График P&L" in the summary, `ui/PnLChart.tsx`,
    `PnLSimulation`): the deposit (Y, from the typed deposit) over the trades the sums count (X, board
    order). Every trade ends at its take-profits by default (0 without levels); clicking its brick (ticker +
    entry, green = take-profit, red = stop) flips it to the loss at the stop. The picks are not saved.
  - Insights (product owner, 2026-11-22; collapsed by default with their count in the header, a panel under the summary, `TradeInsights.ts`,
    `ui/PlanningInsights.tsx`): rules of thumb over the trades the sums count, most severe first. With a
    deposit: every stop at once over 6 % (critical over 10 %), margin over 50 % (critical over 80 %), a
    trade over 2 %. Always: a trade risking ≥ 2× the median of the others, reward/risk under 1, no
    take-profit, a contract expiring soon or expired, and correlated contracts (`AssetGroups`: the ruble
    pairs, the dollar pairs, precious metals, oil, Russian equities, US indices, …; Si is USD/RUB on MOEX
    but silver on CME): the same direction on 2+ different contracts of a group (a warning from 50 % of
    the risk, else info), and opposite directions (info). Several trades on ONE contract are averaging,
    not a correlated bet. The panel groups by trade (`InsightEntries`): one card per trade with every
    finding about it (a missing take-profit joins it; trades with only that share one card), and a
    concentration card is just the contracts and their share of the risk. No AI, no network. Those numbers are the defaults: the sliders button in the
    panel's corner edits every threshold (`InsightThresholds`: parse/validate, critical above warning;
    saved in the preferences, `app.planning.insightThresholds`, only what differs from the defaults).
 "Промпт для ИИ" beside the P&L chart, `TradePrompt.ts`,
    `ui/AiPrompt.tsx`): the counted trades with their figures, the totals, both outcomes and the questions
    to answer, as text in the UI language that the user copies into a chatbot of their choice. The site
    calls NO AI service and sends nothing (the privacy policy stays as it is). This is the owner's own
    request, not the apps' rejected "AI trade recommendations".
  - Take-profit dialog (calculators and the trade dialog): "All · N" fills the lots the other levels
    don't name, and the level's profit shows live as it is typed (`takeProfitPreview`).
  - Trades snapshot `initialMargin` per lot (web field) beside the tick values, so the sums need no network.
- The lot calculator solves for three things (product owner, 2026-11-28; web only, the apps don't have
  it): a "Лоты | Риск | Стоп-лосс" switch over the result (`LotCalcMode`, kept in the draft, a clear
  keeps it). Lots from risk + stop (as before); the risk of typed lots at a typed stop (the big number is
  the share of the deposit, the risk chip hides); the stop for typed lots within the chosen risk
  (`InverseSizing.stopForRisk`: whole ticks rounded TOWARD the entry so the loss never exceeds the risk,
  commission included; an off-grid entry keeps its offset). Both inverse modes still need the deposit,
  and warn, not cap, when the lots' margin exceeds it. Switching carries what the mode solved into its
  field (sized lots -> the lots field; a found stop only into an EMPTY stop field: a typed stop is never
  replaced, product owner 2026-11-28, since the found stop uses the whole risk and would quietly move
  it); the risk isn't carried. So lots -> risk shows LESS than the chip (19.7 lots floor to 19): the risk
  mode then notes "set to 1 % — lots rounded down" (`setRisk`, only when the lots are exactly what the
  chip's risk sizes), and warns when the risk is over the chip's. The calculator is named "Калькулятор
  позиции" (web override of `action_position_sizing_short`; the URL stays `lot-calculator`).
  Layout (product owner, 2026-11-28): ONE row of three fields: the entry, then the two values the mode
  takes, in the order stop, risk, lots (lots: entry | stop | risk; risk: entry | stop | lots; stop:
  entry | risk | lots). The solved value is NOT shown as a field, only in the result card (a read-only
  field in the row was tried and rejected). The risk is a field with the preset menu there, not a chip.
  Then deposit | trade type, then the take-profits at the very bottom (averaging puts its take-profits
  last too). Saving
  to the journal works in every mode: the risk mode journals the found share as `riskPercent`, the stop
  mode the found stop. Only the lot calculator: averaging has no modes (product owner).
- No bond favorites on the web (product owner, 2026-11-07).
- Bond analytics, screener and compare (product owner, 2026-12-06; web only, the apps don't have them):
  - Portfolio analytics (`/bonds/analytics?id=`, "Аналитика" beside the payment calendar;
    `core/bonds/PortfolioAnalytics.ts`, `PortfolioTax.ts`, `IncomeGoal.ts`, `features/BondAnalytics.ts`,
    `ui/BondAnalytics.tsx`). Figures are computed in the browser from each position's schedule at the market
    price (else the price paid, else face; "≈" when not all are market): value-weighted yield to the
    maturity or the put, Macaulay/modified duration, current yield, average term, floater/put/amortizing
    shares. Structure by issuer TYPE and issuer only (no industries, owner's choice), currency, coupon type.
    Issuers: top, top five, Herfindahl as "effective issuers", a warning when one NON-government issuer is
    over 15 %. Redemptions by year (to the put). Risk/yield map against the ОФЗ zero-coupon curve (MOEX
    only, own-currency bonds only). Rate shock ±1/2/3 pp: exact repricing of the horizon flows, floaters
    and linkers taken as unchanged. Issuer default: payments stop, a chosen share (0/30/50 %) of the face
    still owed comes back. Income goal: coupons AFTER tax over 12 months from the current one, the extra
    capital at the portfolio's current yield.
  - Taxes (owner's choice "account type + ЛДВ"): brokerage / ИИС-А / ИИС-Б / ИИС-3, rate 13 or 15 % (the
    user picks; no 2.4 M progression). Coupons and the redemption result are taxed on brokerage and ИИС-А,
    exempt on ИИС-Б and ИИС-3 (assumed: the account's terms are met — UNCONFIRMED with the owner). ЛДВ on
    brokerage only: bought from 2014-01-01 and held 3 calendar years (Moscow) by the horizon frees a gain,
    never hides a loss. Tax = max(0, coupons + taxed results) × rate. No ИИС contribution deductions, no
    currency revaluation. A purchase date per position (`BondPositionEntity.purchaseDate`, web field, null =
    `createdAt`), editable on a manual portfolio; settings per portfolio in the preferences
    (`bonds.analytics.<portfolioID>`).
  - A perpetual (no maturity, no amortization, no put: ISS lists coupons to some date and no principal)
    has no yield, duration or horizon; it adds no price result to the tax, and a default recovers from
    its face (`PositionMetrics.redeems`).
  - Purchase preview in the add-position dialog (`ui/PurchasePreview.tsx`): the bond's yield, and the
    portfolio's yield, duration, current yield and issuer shares before → after.
  - Screener (`/bonds/screener`, `features/BondScreener.ts`): the market list filtered by issuer type,
    coupon type, currency, amortization/put (any | without | only), years to maturity or put, quoted yield
    and duration (MOEX only: other exchanges quote none, so those filters hide and the sort falls back to
    term), listing tier; sortable; filters saved per exchange (`bonds.screener.<exchange>`); ticks up to
    three -> compare. Quoted yields beyond ±200 % are dropped as noise.
  - Compare (`/bonds/compare?symbols=A,B,C`): up to three bonds side by side, each computed from its
    schedule at the market price, after-tax yield at 13 % brokerage, the price change at rates +1 pp; the
    best yield and the smallest rate risk are marked; rows nobody has hide. The card's Back returns to the
    screener or compare (`?from=`).
  - Entry points: the screener and compare rows on top of the bonds list; each tool has its tutorial
    (`BondTutorials.tsx` kinds `analytics`, `screener`, `compare`; copy `web_tutorial_bond_a_*`, `_f_*`,
    `_m_*` — `_c_*` is the CARD tutorial's).
  - Issuers (MOEX `securities.json?q=<SECID>`, one request per held bond, cached on `BondEntity.issuerID/
    issuerName`; Bunds and Treasuries have a constant issuer) show without the legal form
    (`shortIssuerName`).
- No onboarding (product owner, 2026-11-07). Instead every tool gets a "How do I use this?" button
  that opens an interactive tutorial written for someone who knows nothing about risk management.
  Done for every tool: lot sizing, averaging, journal, planning; bonds (portfolio, bond card, strategies, analytics, screener, compare); options (chain,
  option card, strategy editor). A new tool ships with its tutorial. The button sits in ONE place on
  every screen: the last action of the header, top right (2026-11-17; icon-only on a phone).
- App promotion: phones and tablets get a "get the app" banner for their store (iOS -> App Store,
  Android -> Google Play, plus RuStore for Russian). The desktop sidebar's promo card is HIDDEN
  (product owner, 2026-11-17; `AppPromoCard` is kept, unrendered).
- Deposits (product owner, 2026-11-22; replaces "no deposits" of 2026-11-17): traders split money across
  accounts, so the futures tools have several deposits per exchange, each a name, a balance and an
  optional default risk per trade (`Deposits.ts`, `ui/Deposits.tsx`). They live in the preferences
  (`app.deposits.futures.<exchange>`, the selected one in `….selected.<exchange>`), not in Dexie: no
  schema bump, and the tutorials' in-memory environments keep working. There is always at least one: the
  first visit turns the old typed amount into it (no name = "Main account" in the UI language) and gives
  it the trades saved before (`TradeJournalStore.adoptDeposit`; until then a trade with no or an unknown
  `depositID` belongs to the first deposit, `Deposits.owns`). ONE selection per exchange is shared by the
  calculators (the deposit field's caption switches it and opens "Manage deposits"; its balance is typed
  in place; picking a deposit, or a calculator with no draft, takes its default risk), the planning and
  the journal (a switch beside the exchange; both show only the selected deposit's trades). A saved trade
  carries the deposit's id; the calculator's "in journal" matches within that deposit. Deleting a deposit
  deletes its trades (confirmed); the last one can't be deleted. The option card keeps its own typed
  amount (`depositText(exchange, 'options')`).
- Domain and search (product owner, 2026-11-18): TraderSuite (the apps' name) at tradersuite.pro.
  THREE pages: `/futures`, `/bonds`, `/options`. The path names only the section and the tool, in
  English (`/futures/lot-calculator|averaging|journal|planning`, `/bonds/portfolio|calendar|bond|strategies`,
  `/options/chain|option|strategy`); a tool segment switches the tool on the same page (canonical =
  the section) and the selection rides in the query (`?exchange=moex&family=Si&contract=SiZ6`,
  `?exchange=moex&id=<portfolio>`, `?exchange=moex&underlying=Si&symbol=…`). NO language in the URL:
  the language comes from the browser, and search engines get RUSSIAN (static HTML in Russian; a
  crawler running the app gets Russian and MOEX, `seo/site.ts isCrawler`). Analytics later.

## Stack

- TypeScript + React + Vite, an installable PWA. Tests with Vitest.
- Money: `decimal.js` everywhere, as `Decimal` on iOS and `BigDecimal` on Android. Model math
  (Black-76, YTM/IV solvers, duration) runs in `number` internally, as in the apps.
- Storage: IndexedDB through Dexie: watchlists, the trade journal, bond portfolios and strategies,
  option strategies, calculator drafts. Trades add `takeProfits`, `initialMargin` and `isHidden`; rows
  written before them decode with defaults (no schema bump: none are indexed).
- Data: the Bundesbank sends CORS headers and is called from the browser directly. MOEX ISS goes
  through the proxy since 2026-11-25 (`/api/moex/`): every MOEX host now serves a certificate of the
  Russian Trusted Root CA (Минцифры), which browsers don't trust, and a page can't change that. The
  proxy trusts that root for `*.moex.com` ONLY, on top of the public roots (`proxy/moexTls.ts`, the
  root as Gosuslugi publishes it, its SHA-256 checked by a test; it expires 2032-02-27). The MOEX route
  allows only the ISS documents `MoexAdapter` reads and does not cut them (re-encoding would lose the
  exact number text): the options board is ~5.2 MB plain, ~0.65 MB gzipped, so it relies on the
  browser accepting gzip. The live tests reach ISS with `moexTrustingFetch`. Cboe,
  TreasuryDirect and ESMA FIRDS send no CORS headers (checked 2026-11-06) and go through a small stateless proxy
  (`proxy/worker.ts`, a standard Fetch handler `handle`; `proxy/yandex.ts` adapts it to a Yandex Cloud
  Function), with an allow-list of upstream paths and query params; Cboe answers are cached for a minute.
  The proxy stores nothing. It cuts Cboe chain rows and TreasuryDirect records down to the fields the
  parsers read (SPX chain 13 MB -> 2.4 MB, Notes search 13 MB -> 0.3 MB): Yandex Functions answer at most
  3.5 MB and the gateway 2.5 MB, and the Function gzips on top. A parser that starts reading a new field
  must add it to the proxy's field list (`proxy/proxy.test.ts` checks the cut documents decode the same).
  In development Vite's `server.proxy` serves the same `/api/moex`, `/api/cboe`, `/api/treasury`,
  `/api/firds` straight from upstream, uncut (MOEX with the same trust, `moexAgent`).
- Why not Kotlin Multiplatform: the Android engine is built on JVM-only `BigDecimal` (19 files in
  `:core`), and Compose for web draws on a canvas (no text selection, weak accessibility, a large
  bundle). A TypeScript port with the apps' tests as the spec is cheaper.

## Build & test

- `npm run dev` (Vite dev server), `npm test` (Vitest, also `proxy/`), `npm run typecheck` (also the
  proxy), `npm run build`, `npm run lint`, `npm run build:proxy` (the Function bundle in `dist-proxy/`).

## Search engines (`src/seo/`, `scripts/prerender.ts`)

- Each section's text (what the tools do, a worked example, an FAQ) lives in `src/seo/content/<lang>.ts`
  (all five languages, same shape). The app shows it under the tools (`SectionAbout`, the detail pane's
  footer) in the user's language; `useSectionHead` keeps title, description, canonical and JSON-LD on
  the section. `npm run build` runs `scripts/prerender.ts`: `dist/<section>.html` (Russian head + the
  text inside `#root`, which the app replaces), `index.html` (= futures), `404.html` (noindex),
  `robots.txt` (Yandex `Clean-param` for the query), `sitemap.xml` (the three pages) and `routes.txt`
  (object key -> file: the section and each tool path serve the section's page).
- The static text and the app's text are the SAME words (no cloaking): change both through the content
  files. A factual claim there must match the app (the futures example is the lot tutorial's numbers).
- `public/og.png` is the link preview (1200×630).
- Each tab's screens load on demand (`ui/lazyScreen.tsx`): page speed counts for ranking.

## Deploy (Yandex Cloud)

- `npm run deploy` (`deploy/deploy.sh`): tests, builds, uploads `dist/` to the Object Storage bucket
  (hashed `assets/` immutable and never deleted, so open tabs keep their lazy chunks; pages `no-cache`,
  uploaded last), ships a new version of the proxy Function (nodejs22, `index.handler`) and updates the
  API Gateway from `deploy/api-gateway.yaml`. Needs the `yc` CLI (`yc init`) and `deploy/config.env`
  (git-ignored; template `config.env.example`).
- The gateway: `/` and `/{file+}` from the private bucket — the pages are objects under their paths
  (`futures`, `bonds/portfolio`, … from `routes.txt`), anything else answers `404.html` with a real 404
  — and `/api/{route+}` to the Function (payload format 1.0). One service account
  with storage.viewer + functions.functionInvoker. Gateway answers are capped at 2.5 MB.
- Unverified until the first deploy: that Cboe, TreasuryDirect and ESMA answer from Yandex Cloud IPs,
  that the gateway passes the Function's `Content-Encoding: gzip` and the bucket's `Cache-Control`
  through.
- TypeScript 7 with `erasableSyntaxOnly`: no `enum`, no parameter properties, no namespaces.

## Porting conventions (Android -> web)

- Layout mirrors Android: `android/<module>/src/main/kotlin/.../<module>/X.kt` -> `src/<module>/X.ts`,
  its `XTest.kt` -> `src/<module>/X.test.ts` next to it (modules: `core`, `exchange`, `persistence`,
  `features`). Subpackages stay subfolders (`core/bonds`, `core/options`).
- Decimals: `Decimal`, `d()`, `over()`, `toModelDecimal()`, `floorLots()` and `CalculationError` from
  `src/core/decimal.ts`. decimal.js has no scale, so equality is `.eq()` and the number of displayed
  decimals is the formatter's job. Test helpers (`expectDec`, `expectApprox`, …) in `src/test/support.ts`.
- Dates: `Temporal` from `temporal-polyfill`. `Instant` -> `Temporal.Instant`, `LocalDate` ->
  `Temporal.PlainDate`, `YearMonth` -> `Temporal.PlainYearMonth`, `ZoneId` -> an IANA zone string.
  Persisted dates are epoch milliseconds or ISO strings, never `Temporal` objects.
- Kotlin `enum` -> a string-literal union (plus a `const` array of the values when code iterates
  them); `data class` -> a readonly interface; `sealed class` -> a discriminated union on `kind`.
- Kotlin `object Foo { fun bar() }` -> `export const Foo = { bar }` so call sites read the same
  (`PositionSizing.calculate`). A function with more than three parameters takes ONE object argument
  with the Kotlin parameter names.
- `suspend` -> `async`; HTTP goes through `HttpTransport` (as on Android) so tests fake it.

## UI conventions

- Screens and their view models: Android `features/X.kt` (view models, input logic) -> `src/features/X.ts`
  with its tests; Android `features/ui/X.kt` (Compose) -> `src/features/ui/X.tsx`. Each tab exports its
  routes from `src/features/ui/{Futures,Bonds,Options}Routes.tsx` (mounted in `src/App.tsx`).
- View models extend `Observable` (`src/ui/Observable.ts`): plain fields, `this.changed()` after a
  mutation, `useObservable(vm)` in the component. They stay free of React and are unit-tested. Create a
  view model once per screen instance (`useState(() => new X(...))`) and dispose async work on unmount.
- Live store reads in components: `useLiveQuery` from `dexie-react-hooks` over the stores.
- Building blocks: `src/ui/components.tsx` (Button, IconButton, PageHeader, Page, Section, List/ListRow,
  ResultRow, EmptyState, Banner, Spinner, Badge, TextField, Segmented, SelectChip, ActionChip, Toggle,
  Dialog, ConfirmDialog, `.table` styles) and `src/features/ui/Common.tsx` (InstrumentIcon,
  useFamilyDisplayName, ExchangeMenu, UiText/useResolve, profitTone, useCompactMoney). Tokens in
  `src/index.css`; no hard-coded colours in screens. The accent is the iOS app's system blue (#007AFF, dark #0A84FF)
  over iOS's neutral grays (product owner, 2026-11-22; it was Android's Material purple before). Icons: `lucide-react`.
- Strings: `useStrings()` -> `t(key, ...args)` / `plural(key, n)`, keys shared with Android. A string
  the web needs that Android lacks goes in `src/i18n/web/<lang>.json` for ALL five languages, then
  `python3 scripts/import-strings.py`.
- Layout: list + detail with `MasterDetail` (`src/ui/shell.tsx`); the detail is never empty (see the
  Navigation decision): a section's base URL redirects to its remembered or first item. On a phone the
  detail is the main screen and a header control opens the list full screen (`?list=1` in bonds and
  options, `?favorites` in futures). Every screen has a URL; state that identifies the screen
  (exchange, family, symbol, ids) goes in the path or query, never only in memory, so reload works.
- Mobile gestures become: swipe actions -> `ListRow` `actions` (hover on desktop) + `onContextMenu`;
  long-press reorder -> drag handle or up/down actions; bottom sheets and alerts -> `Dialog`.
- Desktop extras: ↑/↓ in a price field steps by one tick (Shift: 10) through `TextField.onStep`; wide
  tables where the phone stacked (option chain calls | strike | puts, bond tables).
- Tutorials: `src/ui/tutorial/Tutorial.tsx` (coach marks over a live stage; a step points at a CSS
  selector, may wait for the user's action via `isDone` and offer `doIt`). The stage is the REAL tool
  inside its own `EnvironmentProvider` over practice data: a throwaway IndexedDB, in-memory preferences
  and an offline adapter with a fixed contract (`LotCalcTutorialScenario.ts`; RU = MOEX Si, others = CME
  MES), deleted on close, so the user's data is never touched. Copy is `web_tutorial_*` in all five
  languages; keep numbers unbreakable (NBSP) and quote UI labels exactly as the tool shows them.
  A stage that spans screens renders the tab's real routes in a `MemoryRouter`-like sandbox
  (`src/ui/tutorial/StageRouter.tsx`); dialogs inside a stage open non-modally (`InlineDialogsContext`)
  so the coach mark stays usable over them; `HowToButton` hides inside a stage. Bonds: `BondTutorials.tsx`
  over `BondTutorialScenario.ts` (RU = made-up MOEX ОФЗ, others = German federal bonds, every date counted
  from today), opened by `BondHelp` (icon-only in a phone header).
- Charts: SVG drawn by hand (no chart library), with a hover crosshair/tooltip.
- Not on the web: paywall, PRO badges and limits (everything is free), Settings tab, reminders and
  their setup UI, analytics calls, store review/share, the screenshot demo.
- `data-testid` mirrors the Android `testTag` names where they exist.

## Plan

0. Skeleton: `web/` project, lint, Vitest, CI, the proxy, a deploy preview.
1. Engine: port `android/core` (sizing, averaging, R:R, breakeven, Black-76/IV/payoff, bond math,
   ladder and strategies) with ALL its tests.
2. Exchange layer: MOEX and Bundesbank direct, Cboe/TreasuryDirect/FIRDS via the proxy, the static
   CME/Eurex/SGX catalogue. Parsing pure and apart from the network; the parsing tests ported.
3. Storage: the Dexie schema mirroring the Room entities.
4. Futures: watchlist (search, reorder, auto-rollover), lot and averaging calculators with the
   contract info.
5. Bonds: portfolios (manual and strategy-created), search, card, payment calendar,
   ladder and bullet/barbell/income strategies.
6. Options: board -> chain -> card, strategies with the exact payoff, what-if and sizing.
7. Polish: five languages at key parity (a test checks it), dark theme, ads, the web
   privacy policy.

## UI adaptation

On a phone the site looks like the apps; on a wide screen it uses the room.

- Shell: under ~1024 px the apps' bottom tabs (Futures | Bonds | Options, no Settings); wider, a left
  sidebar with the same sections. Every screen has its own URL (`/futures/lot-calculator?exchange=moex&
  family=Si&contract=SiZ6`), so browser back and bookmarks work.
- List + detail on desktop: the calculator stays open next to the favorites (picker on top, the
  contract info to its right); a portfolio or a chain stays open next to its list.
- Keyboard first on desktop: Tab through fields, ↑/↓ steps the price by one tick (Shift: 10 ticks),
  `/` focuses search, `B`/`S` sets buy/sell.
- Mobile gestures get desktop equivalents: swipe-to-delete -> hover actions + a context menu,
  long-press reorder -> a drag handle, bottom sheets -> dialogs or a side panel.
- Tables where the phone had to stack: the option chain as calls | strike | puts in one row; bond
  portfolios with sortable columns; the payment calendar as several month grids.
- Charts (payoff, ladder) in SVG with a hover crosshair and tooltip.
- Number input: `inputmode="decimal"`; a decimal comma and grouping spaces are accepted, as in the apps.
- Language: from the browser on first visit, then the header switcher (no system per-app setting).
- App promotion (`src/ui/AppPromo.tsx`): on phones/tablets a dismissible banner for the device's
  store (iOS Safari gets Apple's Smart App Banner from the `apple-itunes-app` meta tag instead). The
  desktop sidebar card with all stores is hidden for now.
- Ads never sit inside a calculator's result block or between an input and its result; they go in
  their own slots (sidebar on desktop, below content on a phone).
