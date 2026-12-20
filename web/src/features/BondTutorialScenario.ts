import { Temporal } from 'temporal-polyfill'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import { BondMath, type YieldCompounding } from '../core/bonds/BondMath'
import { d, over, ZERO, type Decimal } from '../core/decimal'
import type { BondIssuer, BondPrice, BondProviding, BondSchedule, BondSummary } from '../exchange/Capabilities'
import { ExchangeError, ExchangeID, type ExchangeAdapter } from '../exchange/ExchangeTypes'
import { InMemoryKeyValueStore } from '../persistence/KeyValueStore'
import { TraderSuiteDatabase } from '../persistence/TraderSuiteDatabase'
import { AppEnvironment } from './AppEnvironment'
import { BondDetail, BondDetailViewModel, addSummary, daysBetween, model, type BondCardOutput } from './Bonds'

/**
 * The practice market of the bonds tutorials (portfolio, bond card, strategies). Russian readers get a
 * few MOEX ОФЗ (RUB, 1 000 face, a coupon every six months), everyone else German federal bonds (EUR,
 * 100 face, one coupon a year). The issues are made up for practice: every date is counted from today,
 * so the copy's numbers (how many coupons are left, what a year of coupons brings) hold on any day, and
 * the ladder's rungs (1, 2 and 3 years out) always find their bond. No network: the tutorials work
 * offline and never touch the user's data.
 */
export interface PracticeBond {
  readonly symbol: string
  readonly isin: string
  /** RU: the name; Bunds: the kind ("Bund", "Bobl", "Schatz"), the name is built like the live feed's. */
  readonly name: string
  readonly couponPercent: Decimal
  /** Money per coupon payment, per bond. */
  readonly couponValue: Decimal
  readonly maturityMonths: number
  /** Today's clean price, % of face. */
  readonly pricePercent: Decimal
}

export interface BondTutorialScenario {
  readonly exchange: ExchangeID
  readonly currency: string
  readonly faceValue: Decimal
  /** Months between coupons. */
  readonly couponStepMonths: number
  readonly couponPeriodDays: number
  /** The zone the issue dates are midnights of (MOEX: Moscow; the Bund feed: UTC). */
  readonly zone: string
  readonly yieldCompounding: YieldCompounding
  readonly listingLevel: number | null
  readonly bonds: readonly PracticeBond[]
  /** The bond the portfolio and card tutorials work with, and what to type to find it. */
  readonly focus: string
  readonly search: string
  /** Portfolio tutorial: the position. Price per bond in money, as typed. */
  readonly quantity: number
  readonly price: string
  /** Bond card: the bank deposit to compare with, % a year, as typed. */
  readonly depositRate: string
  /** Strategies tutorial: the ladder's grid and budget. */
  readonly ladderTermYears: number
  readonly ladderStepMonths: number
  readonly ladderBudget: string
}

const ofz = (n: number, couponPercent: string, couponValue: string, maturityMonths: number, price: string): PracticeBond => ({
  symbol: `SU${n}RMFS0`,
  isin: `RU000A10TS${String(n % 100).padStart(2, '0')}`,
  name: `ОФЗ ${n}`,
  couponPercent: d(couponPercent),
  couponValue: d(couponValue),
  maturityMonths,
  pricePercent: d(price),
})

const bund = (kind: string, n: number, couponPercent: string, maturityMonths: number, price: string): PracticeBond => ({
  symbol: `DE000TS0${String(n).padStart(4, '0')}`,
  isin: `DE000TS0${String(n).padStart(4, '0')}`,
  name: kind,
  couponPercent: d(couponPercent),
  // One coupon a year of the rate per 100 face.
  couponValue: d(couponPercent),
  maturityMonths,
  pricePercent: d(price),
})

const MOEX_SCENARIO: BondTutorialScenario = {
  exchange: ExchangeID.MOEX,
  currency: 'RUB',
  faceValue: d(1000),
  couponStepMonths: 6,
  couponPeriodDays: 182,
  zone: 'Europe/Moscow',
  yieldCompounding: 'ANNUAL',
  listingLevel: 1,
  bonds: [
    ofz(26901, '7', '35', 12, '94'),
    ofz(26902, '8', '40', 24, '90'),
    // 3 years and 2 months: two coupons always fall within the next 12 months, seven before maturity.
    ofz(26903, '8', '40', 38, '85'),
    ofz(26904, '9', '45', 36, '88.5'),
    ofz(26905, '7.5', '37.5', 84, '72'),
  ],
  focus: 'SU26903RMFS0',
  search: '26903',
  quantity: 10,
  price: '850',
  depositRate: '11',
  ladderTermYears: 3,
  ladderStepMonths: 12,
  ladderBudget: '300000',
}

const BUND_SCENARIO: BondTutorialScenario = {
  exchange: ExchangeID.EUREX,
  currency: 'EUR',
  faceValue: d(100),
  couponStepMonths: 12,
  couponPeriodDays: 365,
  zone: 'UTC',
  yieldCompounding: 'ANNUAL',
  listingLevel: null,
  bonds: [
    bund('Schatz', 1, '2', 12, '99.8'),
    bund('Bobl', 2, '2.2', 24, '99.6'),
    // 3 years and 2 months: one coupon within the next 12 months, four before maturity.
    bund('Bund', 3, '2.5', 38, '98'),
    bund('Bobl', 4, '2.4', 36, '99.7'),
    bund('Bund', 5, '2.6', 120, '97'),
  ],
  focus: 'DE000TS00003',
  search: 'Bund 2.5',
  quantity: 100,
  price: '98',
  depositRate: '2',
  ladderTermYears: 3,
  ladderStepMonths: 12,
  ladderBudget: '30000',
}

/** The practice listing on one day: summaries and per-bond schedules. */
export interface PracticeMarket {
  readonly summaries: BondSummary[]
  readonly schedules: Map<string, BondCashFlow[]>
}

/** The portfolio tutorial's numbers, as the portfolio screen computes them. */
export interface PortfolioExample {
  readonly cost: Decimal
  readonly couponPerPayment: Decimal
  readonly couponsLeft: number
  readonly couponsWithinYear: number
  readonly principal: Decimal
  readonly totalIncome: Decimal
  /** Coupons of the next 365 days over the cost, in percent. */
  readonly annualYieldPercent: Decimal
}

const isAfter = (a: Temporal.Instant, b: Temporal.Instant) => Temporal.Instant.compare(a, b) > 0

export const BondTutorialScenario = {
  forLanguage(language: string): BondTutorialScenario {
    return language === 'ru' ? MOEX_SCENARIO : BUND_SCENARIO
  },

  /** The listing as of [now]: maturities and coupons counted from today in the issues' zone. */
  market(scenario: BondTutorialScenario, now: Temporal.Instant = Temporal.Now.instant()): PracticeMarket {
    const today = now.toZonedDateTimeISO(scenario.zone).toPlainDate()
    const midnight = (date: Temporal.PlainDate) => date.toZonedDateTime({ timeZone: scenario.zone }).toInstant()
    const summaries: BondSummary[] = []
    const schedules = new Map<string, BondCashFlow[]>()
    for (const bond of scenario.bonds) {
      const maturityDay = today.add({ months: bond.maturityMonths })
      const maturity = midnight(maturityDay)
      // Coupons step back from maturity (as issuers schedule them) to the last one already paid.
      const coupons: Temporal.Instant[] = []
      for (let k = 0; ; k++) {
        const date = midnight(maturityDay.subtract({ months: scenario.couponStepMonths * k }))
        coupons.unshift(date)
        if (!isAfter(date, now)) break
      }
      const flows: BondCashFlow[] = coupons.map((date) => ({ date, amount: bond.couponValue, kind: 'COUPON' }))
      flows.push({ date: maturity, amount: scenario.faceValue, kind: 'PRINCIPAL' })
      schedules.set(bond.symbol, flows)
      const previous = coupons[0]
      const next = coupons[1]
      const name = scenario.exchange === ExchangeID.MOEX
        ? bond.name
        : `${bond.name} ${bond.couponPercent.toFixed()}% · ${String(maturityDay.month).padStart(2, '0')}/${maturityDay.year}`
      summaries.push({
        symbol: bond.symbol,
        isin: bond.isin,
        displayName: name,
        faceValue: scenario.faceValue,
        currencyCode: scenario.currency,
        couponValue: bond.couponValue,
        couponPercent: bond.couponPercent,
        couponPeriodDays: scenario.couponPeriodDays,
        nextCouponDate: next,
        maturityDate: maturity,
        offerDate: null,
        buybackPrice: null,
        // As the card computes it from the schedule: the elapsed part of the running coupon.
        accruedInterest: model(() => BondMath.accruedInterest(bond.couponValue, daysBetween(previous, next), daysBetween(previous, now))),
        listingLevel: scenario.listingLevel,
        category: 'GOVERNMENT',
        couponType: 'FIXED',
        isAmortizing: false,
        lastPricePercent: bond.pricePercent,
        priceChangePercent: ZERO,
      })
    }
    return { summaries, schedules }
  },

  /** An offline adapter serving the practice market (no futures: the tutorials only need bonds). */
  adapter(scenario: BondTutorialScenario, now: Temporal.Instant = Temporal.Now.instant()): ExchangeAdapter & BondProviding {
    const market = BondTutorialScenario.market(scenario, now)
    return {
      exchangeID: scenario.exchange,
      yieldCompounding: scenario.yieldCompounding,
      fetchInstruments: async () => [],
      fetchSpec: async (symbol: string) => { throw ExchangeError.instrumentNotFound(symbol) },
      resolveFrontContract: async (family: string) => { throw ExchangeError.instrumentNotFound(family) },
      fetchBonds: async () => market.summaries,
      fetchBond: async (symbol: string) => market.summaries.find((s) => s.symbol === symbol) ?? null,
      fetchBondPrices: async (symbols: readonly string[]) => {
        const prices = new Map<string, BondPrice>()
        for (const s of market.summaries) {
          if (symbols.includes(s.symbol) && s.lastPricePercent) prices.set(s.symbol, { percent: s.lastPricePercent, changePercent: ZERO })
        }
        return prices
      },
      // Every practice bond is the state's (web analytics: one issuer).
      fetchBondIssuers: async (symbols: readonly string[]) => {
        const issuer: BondIssuer = scenario.exchange === ExchangeID.MOEX
          ? { id: 'PRACTICE-MINFIN', name: 'Минфин России' }
          : { id: 'PRACTICE-BUND', name: 'Bundesrepublik Deutschland' }
        return new Map(symbols.map((symbol) => [symbol, issuer]))
      },
      fetchBondSchedule: async (symbol: string): Promise<BondSchedule> => ({
        flows: market.schedules.get(symbol) ?? [],
        hasUndeterminedCoupons: false,
      }),
    }
  },

  /**
   * A throwaway environment around the real bonds screens: its own IndexedDB (deleted on close), its
   * own preferences and the offline practice market. [portfolioName]: a manual portfolio to start with.
   */
  async makeEnvironment(
    scenario: BondTutorialScenario,
    portfolioName: string | null = null,
    now: Temporal.Instant = Temporal.Now.instant(),
    withPositions = false,
  ): Promise<{ env: AppEnvironment; portfolioID: string | null }> {
    const env = new AppEnvironment({
      database: new TraderSuiteDatabase(`tradersuite-tutorial-${crypto.randomUUID()}`),
      registry: AppEnvironment.makeDefaultRegistry([BondTutorialScenario.adapter(scenario, now)]),
      preferences: new InMemoryKeyValueStore(),
    })
    const raw = ExchangeID.info(scenario.exchange).rawValue
    const portfolio = portfolioName ? await env.portfolios.createPortfolio({ name: portfolioName, exchangeIDRaw: raw, now }) : null
    if (portfolio && withPositions) {
      // The analytics tutorial's portfolio: three bonds, short, middle and long, bought at today's price.
      const market = BondTutorialScenario.market(scenario, now)
      const picks = [scenario.bonds[0], scenario.bonds.find((b) => b.symbol === scenario.focus), scenario.bonds[scenario.bonds.length - 1]]
      for (const bond of picks) {
        const summary = bond && market.summaries.find((it) => it.symbol === bond.symbol)
        if (!bond || !summary) continue
        await addSummary(env.bonds, summary, scenario.exchange, now)
        await env.portfolios.upsertPosition({
          portfolioID: portfolio.id, exchangeIDRaw: raw, symbol: bond.symbol, displayName: summary.displayName,
          quantity: scenario.quantity, price: scenario.faceValue.times(bond.pricePercent).div(100), now,
        })
      }
    }
    return { env, portfolioID: portfolio?.id ?? null }
  },

  focusSummary(scenario: BondTutorialScenario, now: Temporal.Instant = Temporal.Now.instant()): BondSummary {
    const summary = BondTutorialScenario.market(scenario, now).summaries.find((s) => s.symbol === scenario.focus)
    if (!summary) throw new Error(`no practice bond ${scenario.focus}`)
    return summary
  },

  /** The portfolio tutorial's numbers: [quantity] of the focus bond bought at [price] per bond. */
  portfolioExample(scenario: BondTutorialScenario, now: Temporal.Instant = Temporal.Now.instant()): PortfolioExample {
    const flows = BondTutorialScenario.market(scenario, now).schedules.get(scenario.focus) ?? []
    const quantity = d(scenario.quantity)
    const horizon = now.add({ hours: 365 * 24 })
    const future = flows.filter((f) => isAfter(f.date, now))
    const coupons = future.filter((f) => f.kind === 'COUPON')
    const withinYear = coupons.filter((f) => !isAfter(f.date, horizon))
    const couponPerPayment = (coupons[0]?.amount ?? ZERO).times(quantity)
    const principal = scenario.faceValue.times(quantity)
    const cost = d(scenario.price).times(quantity)
    return {
      cost,
      couponPerPayment,
      couponsLeft: coupons.length,
      couponsWithinYear: withinYear.length,
      principal,
      totalIncome: couponPerPayment.times(coupons.length).plus(principal),
      annualYieldPercent: over(couponPerPayment.times(withinYear.length).times(100), cost),
    }
  },

  /**
   * What the bond card shows for the focus bond at the tutorial's price and deposit rate: computed by
   * the card's own view model over [env], so the copy quotes exactly what the stage displays.
   */
  async cardExample(env: AppEnvironment, scenario: BondTutorialScenario, now: Temporal.Instant = Temporal.Now.instant()): Promise<BondCardOutput | null> {
    const detail = BondDetail.ofSummary(BondTutorialScenario.focusSummary(scenario, now), scenario.exchange, now)
    const card = new BondDetailViewModel(detail, env.bonds, env.portfolios, env.registry)
    await card.loadFlows(now)
    card.setPriceText(scenario.price)
    card.setDepositRateText(scenario.depositRate)
    return card.output(now)
  },
}
