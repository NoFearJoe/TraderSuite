import { Temporal } from 'temporal-polyfill'
import type { ContractSpec } from '../core/ContractSpec'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import type { YieldCompounding } from '../core/bonds/BondMath'
import type { Decimal } from '../core/decimal'
import type {
  BondIssuer,
  BondPrice,
  BondProviding,
  BondSchedule,
  BondSummary,
  OptionChainProviding,
  OptionSummary,
  OptionUnderlying,
  YieldCurve,
} from './Capabilities'
import { defaultResolveFrontContract, ExchangeError, ExchangeID } from './ExchangeTypes'
import type { ExchangeAdapter, InstrumentSummary } from './ExchangeTypes'
import { ISSClient } from './ISS'
import { MoexBondParsing, MoexOptionParsing, MoexParsing } from './MoexParsing'

/**
 * MOEX over the public ISS API: FORTS futures, the stock-market bonds and FORTS options.
 * Field mappings are in the root CLAUDE.md. ISS sends CORS headers: the browser calls it directly.
 */
export class MoexAdapter implements ExchangeAdapter, BondProviding, OptionChainProviding {
  readonly exchangeID: ExchangeID = ExchangeID.MOEX
  private readonly client: ISSClient
  private readonly bonds: MoexBonds
  private readonly options: MoexOptions

  constructor(client: ISSClient = new ISSClient()) {
    this.client = client
    this.bonds = new MoexBonds(client)
    this.options = new MoexOptions(client)
  }

  async fetchInstruments(): Promise<InstrumentSummary[]> {
    const document = await this.client.fetchDocument('engines/futures/markets/forts/securities.json', [
      ['iss.meta', 'off'],
      ['iss.only', 'securities'],
      ['securities.columns', 'SECID,SHORTNAME,ASSETCODE,LASTTRADEDATE,SECTYPE'],
    ])
    return MoexParsing.parseInstruments(document)
  }

  async fetchSpec(symbol: string): Promise<ContractSpec> {
    const document = await this.client.fetchDocument(`engines/futures/markets/forts/securities/${symbol}.json`, [
      ['iss.meta', 'off'],
    ])
    return MoexParsing.parseSpec(document, symbol)
  }

  resolveFrontContract(family: string): Promise<ContractSpec> {
    return defaultResolveFrontContract(this, family)
  }

  // BondProviding by MoexBonds
  get yieldCompounding(): YieldCompounding { return this.bonds.yieldCompounding }
  fetchBonds() { return this.bonds.fetchBonds() }
  fetchBondPrices(symbols: readonly string[]) { return this.bonds.fetchBondPrices(symbols) }
  fetchBond(symbol: string) { return this.bonds.fetchBond(symbol) }
  fetchBondSchedule(symbol: string) { return this.bonds.fetchBondSchedule(symbol) }
  fetchBondIssuers(symbols: readonly string[]) { return this.bonds.fetchBondIssuers(symbols) }
  fetchYieldCurve() { return this.bonds.fetchYieldCurve() }

  // OptionChainProviding by MoexOptions
  fetchOptionUnderlyings() { return this.options.fetchOptionUnderlyings() }
  fetchOptionChain(underlyingAsset: string) { return this.options.fetchOptionChain(underlyingAsset) }
  fetchUnderlyingPrice(symbol: string) { return this.options.fetchUnderlyingPrice(symbol) }
}

const BONDS_PATH = 'engines/stock/markets/bonds'

/** Columns shared by the market list and the per-security endpoint. */
const BOND_COLUMNS =
  'SECID,ISIN,SHORTNAME,FACEVALUE,FACEUNIT,COUPONVALUE,' +
  'COUPONPERCENT,COUPONPERIOD,NEXTCOUPON,MATDATE,OFFERDATE,' +
  'BUYBACKPRICE,ACCRUEDINT,LISTLEVEL,SECTYPE,BONDTYPE,COUPON_DETAILS'
const PRICE_COLUMNS = 'SECID,LAST,MARKETPRICE,LASTTOPREVPRICE'
/** The quoted yield figures (web): ~2.5k narrow rows on top of the list. */
const YIELD_COLUMNS = 'SECID,EFFECTIVEYIELD,DURATION,GSPREADBP,YIELDDATETYPE'

/** MOEX bond market over ISS (`engines/stock/markets/bonds`). */
class MoexBonds implements BondProviding {
  readonly yieldCompounding: YieldCompounding = 'ANNUAL'
  private readonly client: ISSClient

  constructor(client: ISSClient) {
    this.client = client
  }

  async fetchBonds(): Promise<BondSummary[]> {
    // No `iss.only`: the `marketdata` block rides along and provides current prices for the list.
    const document = await this.client.fetchDocument(`${BONDS_PATH}/securities.json`, [
      ['iss.meta', 'off'],
      ['securities.columns', BOND_COLUMNS],
      ['marketdata.columns', PRICE_COLUMNS],
      ['marketdata_yields.columns', YIELD_COLUMNS],
    ])
    return MoexBondParsing.parseBonds(document)
  }

  async fetchBondPrices(symbols: readonly string[]): Promise<Map<string, BondPrice>> {
    if (symbols.length === 0) return new Map()
    // `securities=` filters the market table server-side (verified live: ~0.8s vs ~12s for the list).
    const document = await this.client.fetchDocument(`${BONDS_PATH}/securities.json`, [
      ['iss.meta', 'off'],
      ['securities', symbols.join(',')],
      ['securities.columns', 'SECID'],
      ['marketdata.columns', PRICE_COLUMNS],
    ])
    return MoexBondParsing.parsePrices(document)
  }

  async fetchBond(symbol: string): Promise<BondSummary | null> {
    const document = await this.client.fetchDocument(`${BONDS_PATH}/securities/${symbol}.json`, [
      ['iss.meta', 'off'],
      ['iss.only', 'securities'],
      ['securities.columns', BOND_COLUMNS],
    ])
    return MoexBondParsing.parseBonds(document)[0] ?? null
  }

  async fetchBondSchedule(symbol: string): Promise<BondSchedule> {
    // `bondization` is paginated (limit <= 100); page until a short page.
    const limit = 100
    let start = 0
    const flows: BondCashFlow[] = []
    let undetermined = 0
    let lastKnownCoupon: Decimal | null = null
    for (;;) {
      const document = await this.client.fetchDocument(`securities/${symbol}/bondization.json`, [
        ['iss.meta', 'off'],
        ['limit', String(limit)],
        ['start', String(start)],
      ])
      const page = MoexBondParsing.parseCashFlows(document, lastKnownCoupon)
      flows.push(...page.flows)
      undetermined += page.undeterminedCoupons
      lastKnownCoupon = page.lastKnownCouponValue ?? lastKnownCoupon
      if (page.rowCount < limit) break
      start += limit
    }
    // Stable, as Kotlin's sortedBy.
    flows.sort((a, b) => Temporal.Instant.compare(a.date, b.date))
    return { flows, hasUndeterminedCoupons: undetermined > 0 }
  }

  /**
   * One search per bond (`securities.json?q=<SECID>`, the only ISS document with the issuer's name;
   * verified live 2026-12-06). A bond whose lookup fails is left out, never the whole answer.
   */
  async fetchBondIssuers(symbols: readonly string[]): Promise<Map<string, BondIssuer>> {
    const issuers = new Map<string, BondIssuer>()
    for (const symbol of symbols) {
      try {
        const document = await this.client.fetchDocument('securities.json', [
          ['iss.meta', 'off'],
          ['iss.only', 'securities'],
          ['q', symbol],
          ['securities.columns', 'secid,emitent_id,emitent_title'],
        ])
        const issuer = MoexBondParsing.parseIssuers(document).get(symbol)
        if (issuer) issuers.set(symbol, issuer)
      } catch (error) {
        if (!(error instanceof ExchangeError)) throw error
      }
    }
    return issuers
  }

  /** The ОФЗ zero-coupon curve of the last trading day (`engines/stock/zcyc`, `yearyields`). */
  async fetchYieldCurve(): Promise<YieldCurve | null> {
    const document = await this.client.fetchDocument('engines/stock/zcyc.json', [
      ['iss.meta', 'off'],
      ['iss.only', 'yearyields'],
    ])
    return MoexBondParsing.parseYieldCurve(document)
  }
}

/**
 * The whole FORTS options board, cached — MOEX cannot filter it server-side, so underlyings and
 * every chain slice come from ONE heavy fetch. Concurrent callers wait for the same fetch.
 */
export class OptionBoardCache {
  private readonly maxAgeMs: number
  private readonly clock: () => Temporal.Instant
  private cached: { board: OptionSummary[]; at: Temporal.Instant } | null = null
  private inFlight: Promise<OptionSummary[]> | null = null

  constructor(maxAgeMs = 5 * 60_000, clock: () => Temporal.Instant = () => Temporal.Now.instant()) {
    this.maxAgeMs = maxAgeMs
    this.clock = clock
  }

  /** The cached board while fresh, else the result of [fetch] (cached; failures are not). */
  async board(fetch: () => Promise<OptionSummary[]>): Promise<OptionSummary[]> {
    // Kotlin's Mutex: a caller arriving during a fetch waits for it, then re-checks freshness.
    while (this.inFlight) {
      try {
        await this.inFlight
      } catch {
        // The fetching caller reports its failure; this one tries again.
      }
    }
    if (this.cached) {
      const age = this.clock().epochMilliseconds - this.cached.at.epochMilliseconds
      if (age < this.maxAgeMs) return this.cached.board
    }
    const pending = fetch()
    this.inFlight = pending
    try {
      const board = await pending
      this.cached = { board, at: this.clock() }
      return board
    } finally {
      this.inFlight = null
    }
  }
}

/** MOEX FORTS options over ISS (`engines/futures/markets/options`). */
class MoexOptions implements OptionChainProviding {
  private readonly client: ISSClient
  private readonly boardCache = new OptionBoardCache()

  constructor(client: ISSClient) {
    this.client = client
  }

  async fetchOptionUnderlyings(): Promise<OptionUnderlying[]> {
    return MoexOptionParsing.underlyings(await this.board(), Temporal.Now.instant())
  }

  async fetchOptionChain(underlyingAsset: string): Promise<OptionSummary[]> {
    return (await this.board()).filter((it) => it.underlyingFamily === underlyingAsset)
  }

  private board(): Promise<OptionSummary[]> {
    // GOTCHA: ISS ignores an `assetcode` query parameter on this endpoint (verified live — the
    // full board comes back regardless), so the whole table is fetched once and cached;
    // underlyings and per-family chains are local slices. Only the needed columns are requested
    // to keep the payload manageable.
    return this.boardCache.board(async () => {
      const document = await this.client.fetchDocument('engines/futures/markets/options/securities.json', [
        ['iss.meta', 'off'],
        ['iss.only', 'securities'],
        [
          'securities.columns',
          'SECID,SHORTNAME,OPTIONTYPE,STRIKE,UNDERLYINGASSET,' +
            'ASSETCODE,LASTTRADEDATE,MINSTEP,STEPPRICE,IMBUY,IMNP,BUYSELLFEE,EXERCISEFEE',
        ],
      ])
      return MoexOptionParsing.parseOptionChain(document)
    })
  }

  async fetchUnderlyingPrice(symbol: string): Promise<Decimal | null> {
    // GOTCHA (verified live 2026-07-06): UNDERLYINGASSET is a FORTS futures SECID only for
    // futures-style options. Premium-style options sit on a SPOT underlying — a TQBR share
    // ("SBER"), a CETS pair ("USD000UTSTOM", "GLDRUB_TOM") or the IMOEX index — so the price is
    // resolved by probing the markets in likelihood order. Spot markets list several boards per
    // security (odd lots first!), hence the board-scoped paths. ISS silently drops unknown
    // requested columns, which lets one column set serve every market.
    const paths = [
      `engines/futures/markets/forts/securities/${symbol}.json`,
      `engines/stock/markets/shares/boards/TQBR/securities/${symbol}.json`,
      `engines/currency/markets/selt/boards/CETS/securities/${symbol}.json`,
      `engines/stock/markets/index/securities/${symbol}.json`,
    ]
    const query: [string, string][] = [
      ['iss.meta', 'off'],
      ['iss.only', 'securities,marketdata'],
      ['securities.columns', 'SECID,LASTSETTLEPRICE,PREVSETTLEPRICE,PREVPRICE'],
      ['marketdata.columns', 'SECID,LAST,CURRENTVALUE'],
    ]
    for (const path of paths) {
      let document
      try {
        document = await this.client.fetchDocument(path, query)
      } catch (e) {
        // Only exchange failures move on to the next market; cancellation and bugs propagate.
        if (e instanceof ExchangeError) continue
        throw e
      }
      const price = MoexOptionParsing.parseUnderlyingPrice(document)
      if (price != null) return price
    }
    return null
  }
}
