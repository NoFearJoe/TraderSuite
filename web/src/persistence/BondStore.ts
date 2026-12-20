import { Temporal } from 'temporal-polyfill'
import { Decimal } from '../core/decimal'
import type { BondCashFlow } from '../core/bonds/BondCashFlow'
import { BondEntity, nowInstant } from './Entities'
import { Codecs, type TraderSuiteDatabase, ascending, descending, updateRow, updateRows } from './TraderSuiteDatabase'

type BondRow = Parameters<typeof Codecs.bonds.decode>[0]

/** "ORDER BY sortOrder, createdAt DESC". */
const userOrder = (a: BondRow, b: BondRow) => ascending(a.sortOrder, b.sortOrder) || descending(a.createdAt, b.createdAt)

/** CRUD access to tracked bonds, plus the cached payment schedule. */
export class BondStore {
  private readonly database: TraderSuiteDatabase

  constructor(database: TraderSuiteDatabase) {
    this.database = database
  }

  /** In user order (newest first within an equal order). */
  async all(): Promise<BondEntity[]> {
    const rows = await this.database.bonds.toArray()
    return rows.sort(userOrder).map(Codecs.bonds.decode)
  }

  async bonds(exchangeIDRaw: string): Promise<BondEntity[]> {
    const rows = await this.database.bonds.where('exchangeIDRaw').equals(exchangeIDRaw).toArray()
    return rows.sort(userOrder).map(Codecs.bonds.decode)
  }

  /** The watch list of the bonds tab. */
  async favorites(exchangeIDRaw: string): Promise<BondEntity[]> {
    const rows = await this.database.bonds.where('exchangeIDRaw').equals(exchangeIDRaw).filter((b) => b.isFavorite).toArray()
    return rows.sort(userOrder).map(Codecs.bonds.decode)
  }

  async bond(symbol: string, exchangeIDRaw: string): Promise<BondEntity | null> {
    const row = await this.database.bonds.where('[exchangeIDRaw+symbol]').equals([exchangeIDRaw, symbol]).first()
    return row === undefined ? null : Codecs.bonds.decode(row)
  }

  /**
   * Add a bond, or refresh the snapshot of the existing entry. Re-adding refreshes the snapshot
   * only: the row keeps its favorite flag, cached schedule and position in the list.
   */
  async add(args: {
    exchangeIDRaw: string
    symbol: string
    isin: string
    displayName: string
    currencyCode: string
    faceValue: Decimal
    couponValue: Decimal | null
    couponPercent: Decimal | null
    couponPeriodDays: number
    nextCouponDate: Temporal.Instant | null
    maturityDate: Temporal.Instant | null
    offerDate: Temporal.Instant | null
    buybackPrice: Decimal | null
    accruedInterest: Decimal | null
    listingLevel?: number
    categoryRaw?: string
    /** Web: kept as stored when not given. */
    couponTypeRaw?: string
    isFavorite?: boolean
    now?: Temporal.Instant
  }): Promise<BondEntity> {
    const now = args.now ?? nowInstant()
    return this.database.transaction('rw', this.database.bonds, async () => {
      const base = await this.bond(args.symbol, args.exchangeIDRaw)
      const bond: BondEntity = {
        ...(base ?? BondEntity({ isFavorite: args.isFavorite ?? true, createdAt: now })),
        exchangeIDRaw: args.exchangeIDRaw,
        symbol: args.symbol,
        isin: args.isin,
        displayName: args.displayName,
        currencyCode: args.currencyCode,
        faceValue: args.faceValue,
        couponValue: args.couponValue,
        couponPercent: args.couponPercent,
        couponPeriodDays: args.couponPeriodDays,
        nextCouponDate: args.nextCouponDate,
        maturityDate: args.maturityDate,
        offerDate: args.offerDate,
        buybackPrice: args.buybackPrice,
        accruedInterest: args.accruedInterest,
        listingLevel: args.listingLevel ?? 0,
        categoryRaw: args.categoryRaw ?? '',
        couponTypeRaw: args.couponTypeRaw ?? base?.couponTypeRaw ?? '',
        snapshotUpdatedAt: now,
      }
      if (base == null) await this.database.bonds.add(Codecs.bonds.encode(bond))
      else await this.database.bonds.put(Codecs.bonds.encode(bond))
      return bond
    })
  }

  /** Cache a freshly fetched payment schedule on the row. */
  async saveCashFlows(args: {
    bond: BondEntity
    flows: readonly BondCashFlow[]
    hasUndeterminedCoupons?: boolean
    updatedAt?: Temporal.Instant
  }): Promise<BondEntity> {
    const saved = {
      ...withCashFlows(args.bond, args.flows),
      hasUndeterminedCoupons: args.hasUndeterminedCoupons ?? false,
      flowsUpdatedAt: args.updatedAt ?? nowInstant(),
    }
    await this.update(saved)
    return saved
  }

  /** Web: cache the issuer the exchange named. */
  async saveIssuer(bond: BondEntity, issuerID: string, issuerName: string): Promise<BondEntity> {
    const saved = { ...bond, issuerID, issuerName }
    await this.update(saved)
    return saved
  }

  async setFavorite(bond: BondEntity, isFavorite: boolean): Promise<BondEntity> {
    const saved = { ...bond, isFavorite }
    await this.update(saved)
    return saved
  }

  /**
   * Remove from the watch list honoring the roles: while any portfolio holds the bond
   * ([hasPosition], checked via `PortfolioStore` by the caller) the row only loses its flag;
   * otherwise it is deleted.
   */
  async removeFromFavorites(bond: BondEntity, hasPosition: boolean): Promise<void> {
    if (hasPosition) await this.setFavorite(bond, false)
    else await this.delete(bond)
  }

  /**
   * Delete cache rows that hold no role: not favorites and not referenced by any portfolio
   * position or strategy draft ([keepingSymbols]). Called on portfolio reloads, not on every edit.
   */
  async purgeOrphans(exchangeIDRaw: string, keepingSymbols: ReadonlySet<string>): Promise<void> {
    await this.database.transaction('rw', this.database.bonds, async () => {
      await this.database.bonds
        .where('exchangeIDRaw')
        .equals(exchangeIDRaw)
        .filter((b) => !b.isFavorite && !keepingSymbols.has(b.symbol))
        .delete()
    })
  }

  /** Persist an explicit ordering after a drag-to-reorder (see `WatchlistStore.reorder`). */
  async reorder(ordered: BondEntity[]): Promise<void> {
    await updateRows(
      this.database.bonds,
      ordered.map((bond, index) => Codecs.bonds.encode({ ...bond, sortOrder: index })),
    )
  }

  async update(bond: BondEntity): Promise<void> {
    await updateRow(this.database.bonds, Codecs.bonds.encode(bond))
  }

  async delete(bond: BondEntity): Promise<void> {
    await this.database.bonds.delete(bond.id)
  }
}

/** JSON shape for one cached payment (the same as Android's, so the format stays shared). */
interface BondCashFlowDTO {
  readonly date: number
  readonly amount: string
  readonly kind: string
  readonly estimated?: boolean | null
}

/** Decode the cached payment schedule. Empty when never fetched or unreadable. */
export function cashFlows(bond: BondEntity): BondCashFlow[] {
  if (bond.cashFlowsJSON === '') return []
  let dtos: unknown
  try {
    dtos = JSON.parse(bond.cashFlowsJSON)
  } catch {
    return []
  }
  if (!Array.isArray(dtos)) return []
  const flows: BondCashFlow[] = []
  for (const dto of dtos as Partial<BondCashFlowDTO>[]) {
    if (dto == null || typeof dto !== 'object') continue
    if (typeof dto.date !== 'number' || !Number.isFinite(dto.date) || typeof dto.amount !== 'string') continue
    let amount: Decimal
    try {
      amount = new Decimal(dto.amount)
    } catch {
      continue
    }
    if (!amount.isFinite()) continue
    flows.push({
      date: Temporal.Instant.fromEpochMilliseconds(dto.date),
      amount,
      kind: dto.kind === 'principal' ? 'PRINCIPAL' : 'COUPON',
      isEstimated: dto.estimated ?? false,
    })
  }
  return flows
}

/** A copy of this row carrying the schedule. Persist through `BondStore.saveCashFlows`. */
export function withCashFlows(bond: BondEntity, flows: readonly BondCashFlow[]): BondEntity {
  const dtos: BondCashFlowDTO[] = flows.map((flow) => ({
    date: flow.date.epochMilliseconds,
    amount: flow.amount.toString(),
    kind: flow.kind === 'PRINCIPAL' ? 'principal' : 'coupon',
    ...(flow.isEstimated ? { estimated: true } : {}),
  }))
  return { ...bond, cashFlowsJSON: JSON.stringify(dtos) }
}
