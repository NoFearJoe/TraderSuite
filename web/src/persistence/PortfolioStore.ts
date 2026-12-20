import type { Temporal } from 'temporal-polyfill'
import { type Decimal, ZERO } from '../core/decimal'
import { BondPortfolioEntity, BondPositionEntity, type UUID, nowInstant, randomUUID } from './Entities'
import { Codecs, type TraderSuiteDatabase, ascending, updateRow } from './TraderSuiteDatabase'

const nonNegative = (value: Decimal): Decimal => (value.isNegative() && !value.isZero() ? ZERO : value)
const atLeastZero = (quantity: number) => Math.max(quantity, 0)

/** CRUD access to bond portfolios and their positions. */
export class PortfolioStore {
  private readonly database: TraderSuiteDatabase

  constructor(database: TraderSuiteDatabase) {
    this.database = database
  }

  /** Oldest first: the default portfolio stays on top. */
  async portfolios(exchangeIDRaw: string): Promise<BondPortfolioEntity[]> {
    const rows = await this.database.bond_portfolios.where('exchangeIDRaw').equals(exchangeIDRaw).toArray()
    return rows.sort((a, b) => ascending(a.createdAt, b.createdAt)).map(Codecs.bond_portfolios.decode)
  }

  /** The portfolio behind an id: strategy editors hold only `portfolioID`. */
  async portfolio(id: UUID): Promise<BondPortfolioEntity | null> {
    const row = await this.database.bond_portfolios.get(id)
    return row === undefined ? null : Codecs.bond_portfolios.decode(row)
  }

  async createPortfolio(args: {
    name: string
    exchangeIDRaw: string
    isStrategyManaged?: boolean
    now?: Temporal.Instant
  }): Promise<BondPortfolioEntity> {
    const portfolio = BondPortfolioEntity({
      exchangeIDRaw: args.exchangeIDRaw,
      name: args.name,
      isStrategyManaged: args.isStrategyManaged ?? false,
      createdAt: args.now ?? nowInstant(),
    })
    await this.database.bond_portfolios.add(Codecs.bond_portfolios.encode(portfolio))
    return portfolio
  }

  async rename(portfolio: BondPortfolioEntity, name: string): Promise<BondPortfolioEntity> {
    const renamed = { ...portfolio, name }
    await updateRow(this.database.bond_portfolios, Codecs.bond_portfolios.encode(renamed))
    return renamed
  }

  /**
   * Flip the portfolio type. Deleting a strategy from a strategy-managed portfolio converts it to
   * manual: otherwise it would be left with no way to change its positions.
   */
  async setStrategyManaged(portfolio: BondPortfolioEntity, managed: boolean): Promise<BondPortfolioEntity> {
    const flipped = { ...portfolio, isStrategyManaged: managed }
    await updateRow(this.database.bond_portfolios, Codecs.bond_portfolios.encode(flipped))
    return flipped
  }

  /**
   * A copy of the portfolio with all its positions. A strategy-managed portfolio is copied
   * together with its strategy draft (the copy's only management surface); a manual one leaves
   * the drafts behind.
   */
  async duplicatePortfolio(
    portfolio: BondPortfolioEntity,
    name: string,
    now: Temporal.Instant = nowInstant(),
  ): Promise<BondPortfolioEntity> {
    const db = this.database
    return db.transaction('rw', [db.bond_portfolios, db.bond_positions, db.bond_ladders, db.bond_strategies], async () => {
      const copy = BondPortfolioEntity({
        exchangeIDRaw: portfolio.exchangeIDRaw,
        name,
        isStrategyManaged: portfolio.isStrategyManaged,
        createdAt: now,
      })
      await db.bond_portfolios.add(Codecs.bond_portfolios.encode(copy))
      const stamp = now.epochMilliseconds
      const positions = await db.bond_positions.where('portfolioID').equals(portfolio.id).toArray()
      await db.bond_positions.bulkAdd(
        positions.map((p) => ({ ...p, id: randomUUID(), portfolioID: copy.id, createdAt: stamp })),
      )
      if (portfolio.isStrategyManaged) {
        const ladders = await db.bond_ladders.where('portfolioID').equals(portfolio.id).toArray()
        await db.bond_ladders.bulkAdd(
          ladders.map((l) => ({ ...l, id: randomUUID(), portfolioID: copy.id, createdAt: stamp })),
        )
        const strategies = await db.bond_strategies.where('portfolioID').equals(portfolio.id).toArray()
        await db.bond_strategies.bulkAdd(
          strategies.map((s) => ({ ...s, id: randomUUID(), portfolioID: copy.id, createdAt: stamp, updatedAt: stamp })),
        )
      }
      return copy
    })
  }

  /** Deletes the portfolio together with its positions and its strategies. */
  async deletePortfolio(portfolio: BondPortfolioEntity): Promise<void> {
    const db = this.database
    await db.transaction('rw', [db.bond_portfolios, db.bond_positions, db.bond_ladders, db.bond_strategies], async () => {
      await db.bond_positions.where('portfolioID').equals(portfolio.id).delete()
      await db.bond_ladders.where('portfolioID').equals(portfolio.id).delete()
      await db.bond_strategies.where('portfolioID').equals(portfolio.id).delete()
      await db.bond_portfolios.delete(portfolio.id)
    })
  }

  /** Oldest first: stable row order while editing. */
  async positions(portfolioID: UUID): Promise<BondPositionEntity[]> {
    const rows = await this.database.bond_positions.where('portfolioID').equals(portfolioID).toArray()
    return rows.sort((a, b) => ascending(a.createdAt, b.createdAt)).map(Codecs.bond_positions.decode)
  }

  async allPositions(exchangeIDRaw: string): Promise<BondPositionEntity[]> {
    const rows = await this.database.bond_positions.where('exchangeIDRaw').equals(exchangeIDRaw).toArray()
    return rows.sort((a, b) => ascending(a.createdAt, b.createdAt)).map(Codecs.bond_positions.decode)
  }

  async position(symbol: string, portfolioID: UUID): Promise<BondPositionEntity | null> {
    const row = await this.database.bond_positions.where('[portfolioID+symbol]').equals([portfolioID, symbol]).first()
    return row === undefined ? null : Codecs.bond_positions.decode(row)
  }

  /** Insert or update the (portfolio, symbol) position. A null price keeps the stored one. */
  async upsertPosition(args: {
    portfolioID: UUID
    exchangeIDRaw: string
    symbol: string
    displayName: string
    quantity: number
    price?: Decimal | null
    now?: Temporal.Instant
  }): Promise<BondPositionEntity> {
    return this.database.transaction('rw', this.database.bond_positions, async () => {
      const existing = await this.position(args.symbol, args.portfolioID)
      const price = args.price == null ? null : nonNegative(args.price)
      const position: BondPositionEntity =
        existing != null
          ? {
              ...existing,
              displayName: args.displayName,
              quantity: atLeastZero(args.quantity),
              purchasePricePerBond: price ?? existing.purchasePricePerBond,
            }
          : BondPositionEntity({
              portfolioID: args.portfolioID,
              exchangeIDRaw: args.exchangeIDRaw,
              symbol: args.symbol,
              displayName: args.displayName,
              quantity: atLeastZero(args.quantity),
              purchasePricePerBond: price ?? ZERO,
              createdAt: args.now ?? nowInstant(),
            })
      if (existing != null) await this.database.bond_positions.put(Codecs.bond_positions.encode(position))
      else await this.database.bond_positions.add(Codecs.bond_positions.encode(position))
      return position
    })
  }

  async setQuantity(position: BondPositionEntity, quantity: number): Promise<BondPositionEntity> {
    const saved = { ...position, quantity: atLeastZero(quantity) }
    await updateRow(this.database.bond_positions, Codecs.bond_positions.encode(saved))
    return saved
  }

  async setPrice(position: BondPositionEntity, price: Decimal): Promise<BondPositionEntity> {
    const saved = { ...position, purchasePricePerBond: nonNegative(price) }
    await updateRow(this.database.bond_positions, Codecs.bond_positions.encode(saved))
    return saved
  }

  /** Web: when the bonds were bought; null falls back to when the position was added. */
  async setPurchaseDate(position: BondPositionEntity, date: Temporal.Instant | null): Promise<BondPositionEntity> {
    const saved = { ...position, purchaseDate: date }
    await updateRow(this.database.bond_positions, Codecs.bond_positions.encode(saved))
    return saved
  }

  async deletePosition(position: BondPositionEntity): Promise<void> {
    await this.database.bond_positions.delete(position.id)
  }

  /** Whether any portfolio holds this bond: the "don't delete the cache row" signal. */
  async hasPosition(symbol: string, exchangeIDRaw: string): Promise<boolean> {
    const held = await this.database.bond_positions
      .where('[exchangeIDRaw+symbol]')
      .equals([exchangeIDRaw, symbol])
      .filter((p) => p.quantity > 0)
      .first()
    return held !== undefined
  }

  /** Symbols referenced by any position (regardless of portfolio). */
  async positionSymbols(exchangeIDRaw: string): Promise<Set<string>> {
    const rows = await this.database.bond_positions.where('exchangeIDRaw').equals(exchangeIDRaw).toArray()
    return new Set(rows.map((p) => p.symbol))
  }
}
