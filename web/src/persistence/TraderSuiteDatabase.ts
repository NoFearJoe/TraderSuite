import { Dexie, type Observable, type Table, liveQuery } from 'dexie'
import { Temporal } from 'temporal-polyfill'
import { Decimal } from '../core/decimal'
import {
  type BondEntity,
  type BondLadderEntity,
  type BondPortfolioEntity,
  type BondPositionEntity,
  type BondStrategyEntity,
  type CachedSpecEntity,
  type CalcDraftEntity,
  type OptionStrategyEntity,
  type TradeEntity,
  type WatchlistEntity,
  canonicalText,
} from './Entities'

/*
 * The IndexedDB schema (Dexie), replacing Android's Room `TraderSuiteDatabase`. Table names are
 * Room's. Rows are the entities with Decimal as canonical TEXT (never a number: money must not pass
 * through a double) and Temporal.Instant as epoch milliseconds, as Android's `Converters`.
 * Booleans are not indexable in IndexedDB, so "isFavorite" filters run on the exchange index.
 */

type StoredValue<V> = V extends Decimal ? string : V extends Temporal.Instant ? number : V

/** The row shape of an entity in IndexedDB. */
export type Stored<T> = { -readonly [K in keyof T]: StoredValue<T[K]> }

/** Converts an entity to/from its row. */
export interface Codec<T> {
  readonly decimals: readonly (keyof T & string)[]
  readonly instants: readonly (keyof T & string)[]
  encode(entity: T): Stored<T>
  decode(row: Stored<T>): T
}

function codec<T>(decimals: readonly (keyof T & string)[], instants: readonly (keyof T & string)[]): Codec<T> {
  return {
    decimals,
    instants,
    encode(entity) {
      const row: Record<string, unknown> = { ...(entity as object) }
      for (const key of decimals) {
        const value = row[key] as Decimal | null
        row[key] = value == null ? null : canonicalText(value)
      }
      for (const key of instants) {
        const value = row[key] as Temporal.Instant | null
        row[key] = value == null ? null : value.epochMilliseconds
      }
      return row as Stored<T>
    },
    decode(row) {
      const entity: Record<string, unknown> = { ...row }
      for (const key of decimals) {
        const value = entity[key] as string | null | undefined
        entity[key] = value == null ? null : new Decimal(value)
      }
      for (const key of instants) {
        const value = entity[key] as number | null | undefined
        entity[key] = value == null ? null : Temporal.Instant.fromEpochMilliseconds(value)
      }
      return entity as T
    },
  }
}

/**
 * Trades add the web's fields: the take-profit levels as a list of {price: canonical text, lots}, and
 * defaults for rows saved before them (no levels, no margin, shown, the stop where it was planned).
 */
function tradeCodec(): Codec<TradeEntity> {
  const base = codec<TradeEntity>(
    [
      'entryPrice', 'stopPrice', 'riskPercent', 'plannedRisk', 'minStep', 'stepPrice',
      'commissionRoundTripPerLot', 'exitPrice', 'profit', 'initialMargin',
    ],
    ['openedAt', 'closedAt'],
  )
  type StoredLevel = { price: string; lots: number | null }
  type StoredExit = { lots: number; price: string | null; profit: string | null; closedAt: number }
  const text = (value: Decimal | null) => (value == null ? null : canonicalText(value))
  const decimal = (value: unknown) => (typeof value === 'string' ? new Decimal(value) : null)
  return {
    ...base,
    encode(entity) {
      const row = base.encode(entity) as unknown as Record<string, unknown>
      row.takeProfits = entity.takeProfits.map((it): StoredLevel => ({ price: canonicalText(it.price), lots: it.lots }))
      row.exits = entity.exits.map((it): StoredExit => ({
        lots: it.lots, price: text(it.price), profit: text(it.profit), closedAt: it.closedAt.epochMilliseconds,
      }))
      return row as unknown as Stored<TradeEntity>
    },
    decode(row) {
      const raw = row as unknown as Record<string, unknown>
      const levels = Array.isArray(raw.takeProfits) ? (raw.takeProfits as StoredLevel[]) : []
      const entity = base.decode({ ...row, initialMargin: (raw.initialMargin as string | undefined) ?? '0' } as Stored<TradeEntity>)
      return {
        ...entity,
        takeProfits: levels.map((it) => ({ price: new Decimal(it.price), lots: typeof it.lots === 'number' ? it.lots : null })),
        isHidden: raw.isHidden === true,
        stopAtBreakeven: raw.stopAtBreakeven === true,
        exits: (Array.isArray(raw.exits) ? (raw.exits as StoredExit[]) : []).map((it) => ({
          lots: it.lots,
          price: decimal(it.price),
          profit: decimal(it.profit),
          closedAt: Temporal.Instant.fromEpochMilliseconds(it.closedAt),
        })),
      }
    },
  }
}

/** Web fields added without a schema bump: rows written before them decode with these values. */
function withDefaults<T>(base: Codec<T>, defaults: Partial<T>): Codec<T> {
  return {
    ...base,
    decode(row) {
      const entity = base.decode(row) as Record<string, unknown>
      for (const [key, value] of Object.entries(defaults)) entity[key] ??= value
      return entity as T
    },
  }
}

export const Codecs = {
  watchlist: codec<WatchlistEntity>([], ['activeExpiration', 'createdAt']),
  calc_drafts: codec<CalcDraftEntity>([], ['updatedAt']),
  cached_specs: codec<CachedSpecEntity>(
    ['minStep', 'stepPrice', 'initialMargin', 'exchangeFeePerSide'],
    ['expiration', 'updatedAt'],
  ),
  trades: tradeCodec(),
  bonds: withDefaults(
    codec<BondEntity>(
      ['faceValue', 'couponValue', 'couponPercent', 'buybackPrice', 'accruedInterest'],
      ['nextCouponDate', 'maturityDate', 'offerDate', 'flowsUpdatedAt', 'snapshotUpdatedAt', 'createdAt'],
    ),
    { issuerID: '', issuerName: '', couponTypeRaw: '' },
  ),
  bond_portfolios: codec<BondPortfolioEntity>([], ['createdAt']),
  bond_positions: codec<BondPositionEntity>(['purchasePricePerBond'], ['createdAt', 'purchaseDate']),
  bond_ladders: codec<BondLadderEntity>(['budget'], ['startDate', 'createdAt']),
  bond_strategies: codec<BondStrategyEntity>(['budget'], ['createdAt', 'updatedAt']),
  option_strategies: codec<OptionStrategyEntity>([], ['createdAt', 'updatedAt']),
} as const

export type TableName = keyof typeof Codecs
export const TABLE_NAMES = Object.keys(Codecs) as TableName[]

/**
 * Primary key and indexes per table: one index per Room query's WHERE clause. Compound keys use
 * Dexie's `[a+b]` syntax, `&` marks Room's unique indexes. Sorting (ORDER BY) happens in memory
 * after the indexed lookup: every query is scoped to one exchange or portfolio.
 */
export const SCHEMA: Record<TableName, string> = {
  watchlist: 'id, exchangeIDRaw, [exchangeIDRaw+family], [exchangeIDRaw+activeSymbol]',
  calc_drafts: '[exchangeIDRaw+symbol+kindRaw]',
  cached_specs: '[exchangeIDRaw+symbol], updatedAt',
  trades: 'id, exchangeIDRaw, [exchangeIDRaw+statusRaw+planKey]',
  bonds: 'id, exchangeIDRaw, &[exchangeIDRaw+symbol]',
  bond_portfolios: 'id, exchangeIDRaw',
  bond_positions: 'id, portfolioID, exchangeIDRaw, &[portfolioID+symbol], [exchangeIDRaw+symbol]',
  bond_ladders: 'id, exchangeIDRaw, portfolioID',
  bond_strategies: 'id, exchangeIDRaw, portfolioID, [portfolioID+kindRaw]',
  option_strategies: 'id, exchangeIDRaw',
}

export class TraderSuiteDatabase extends Dexie {
  static readonly FILE_NAME = 'tradersuite'
  /** 2: the web dropped the apps' deposits table (product owner, 2026-11-17). */
  static readonly VERSION = 2

  declare readonly watchlist: Table<Stored<WatchlistEntity>, string>
  declare readonly calc_drafts: Table<Stored<CalcDraftEntity>, [string, string, string]>
  declare readonly cached_specs: Table<Stored<CachedSpecEntity>, [string, string]>
  declare readonly trades: Table<Stored<TradeEntity>, string>
  declare readonly bonds: Table<Stored<BondEntity>, string>
  declare readonly bond_portfolios: Table<Stored<BondPortfolioEntity>, string>
  declare readonly bond_positions: Table<Stored<BondPositionEntity>, string>
  declare readonly bond_ladders: Table<Stored<BondLadderEntity>, string>
  declare readonly bond_strategies: Table<Stored<BondStrategyEntity>, string>
  declare readonly option_strategies: Table<Stored<OptionStrategyEntity>, string>

  /** A custom [name] gives tests a fresh database each (fake-indexeddb in `src/test/setup.ts`). */
  constructor(name: string = TraderSuiteDatabase.FILE_NAME) {
    super(name)
    this.version(TraderSuiteDatabase.VERSION).stores({ ...SCHEMA, deposits: null })
  }

  /** Every table, for transactions spanning the whole database. */
  allTables(): Table[] {
    return TABLE_NAMES.map((name) => this.table(name))
  }
}

/**
 * A live view of any read: re-runs [query] whenever a table it read changes. Room returns no
 * `Flow` here, so the stores stay plain `async`; a screen observes a store read with
 * `useLiveQuery(() => store.watchlist(exchange))`, or with this outside React.
 */
export function observe<T>(query: () => Promise<T>): Observable<T> {
  return liveQuery(query)
}

/** Room's `@Update`: writes the row only if its primary key exists (never resurrects a delete). */
export async function updateRow<T>(table: Table<T, string>, row: T & { id: string }): Promise<void> {
  await table.db.transaction('rw', table, async () => {
    if ((await table.get(row.id)) !== undefined) await table.put(row)
  })
}

/** Room's `@Update` on a list. */
export async function updateRows<T>(table: Table<T, string>, rows: (T & { id: string })[]): Promise<void> {
  await table.db.transaction('rw', table, async () => {
    const existing = await table.bulkGet(rows.map((r) => r.id))
    await table.bulkPut(rows.filter((_, i) => existing[i] !== undefined))
  })
}

/** Value compare for in-memory ORDER BY on epoch-millisecond columns. */
export const ascending = (a: number, b: number) => a - b
export const descending = (a: number, b: number) => b - a
