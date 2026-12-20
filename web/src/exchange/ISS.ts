import { Decimal } from '../core/decimal'
import { asObject, buildUrl, decimalOrNull, defaultBaseUrl, FetchTransport, JsonNumber, parseExactJson, requireSuccess } from './Http'
import type { HttpTransport } from './Http'
import { ExchangeError } from './ExchangeTypes'

export type ISSValueKind = 'text' | 'numeric' | 'bool' | 'null'

/**
 * One cell in an ISS `data` row. ISS mixes strings, numbers and nulls. Numbers keep their exact
 * JSON text, so money never passes through a double.
 */
export class ISSValue {
  readonly kind: ISSValueKind
  /** The string (text), exact number text (numeric) or boolean (bool); null for null. */
  readonly raw: string | boolean | null

  private constructor(kind: ISSValueKind, raw: string | boolean | null) {
    this.kind = kind
    this.raw = raw
  }

  static Text(value: string) { return new ISSValue('text', value) }
  static Numeric(source: string) { return new ISSValue('numeric', source) }
  static Bool(value: boolean) { return new ISSValue('bool', value) }
  static readonly Null = new ISSValue('null', null)

  get stringValue(): string | null {
    return this.kind === 'text' ? (this.raw as string) : null
  }

  /** Numeric value, also parsing numbers that ISS returned as strings. */
  get decimalValue(): Decimal | null {
    return this.kind === 'numeric' || this.kind === 'text' ? decimalOrNull(this.raw as string) : null
  }

  /** Kotlin `ISSValueSerializer.deserialize`: a decoded JSON cell. */
  static fromJson(cell: unknown): ISSValue {
    if (typeof cell === 'string') return ISSValue.Text(cell)
    if (cell instanceof JsonNumber) return decimalOrNull(cell.source) ? ISSValue.Numeric(cell.source) : ISSValue.Null
    if (typeof cell === 'boolean') return ISSValue.Bool(cell)
    return ISSValue.Null
  }
}

/** A single ISS response block (e.g. "securities", "marketdata"). */
export class ISSBlock {
  readonly columns: readonly string[]
  readonly data: readonly (readonly unknown[])[]
  /** Shared by the rows: the options board has ~36k of them, a map per row would be wasteful. */
  private columnIndexCache: Map<string, number> | null = null

  constructor(columns: readonly string[], data: readonly (readonly unknown[])[]) {
    this.columns = columns
    this.data = data
  }

  private get columnIndex(): Map<string, number> {
    this.columnIndexCache ??= new Map(this.columns.map((name, index) => [name, index]))
    return this.columnIndexCache
  }

  rows(): ISSRow[] {
    const index = this.columnIndex
    return this.data.map((cells) => new ISSRow(index, cells))
  }
}

/** One row; cells are decoded on access (the options board has ~470k of them). */
export class ISSRow {
  private readonly columnIndex: ReadonlyMap<string, number>
  private readonly cells: readonly unknown[]

  constructor(columnIndex: ReadonlyMap<string, number>, cells: readonly unknown[]) {
    this.columnIndex = columnIndex
    this.cells = cells
  }

  /** Kotlin `row[column]`: undefined when the column is absent. */
  get(column: string): ISSValue | undefined {
    const index = this.columnIndex.get(column)
    if (index == null || index >= this.cells.length) return undefined
    return ISSValue.fromJson(this.cells[index])
  }

  nonNullCells(): Map<string, ISSValue> {
    const result = new Map<string, ISSValue>()
    for (const [name, index] of this.columnIndex) {
      if (index >= this.cells.length) continue
      const cell = ISSValue.fromJson(this.cells[index])
      if (cell !== ISSValue.Null) result.set(name, cell)
    }
    return result
  }
}

/** Top-level ISS response: a dictionary of named blocks. */
export type ISSDocument = ReadonlyMap<string, ISSBlock>

/**
 * Decodes an ISS document. Anything that is not a JSON object of blocks is a decoding error;
 * entries that are not `columns` + `data` blocks are skipped.
 */
export function parseISSDocument(json: string): ISSDocument {
  const root = asObject(parseExactJson(json))
  if (root == null) throw ExchangeError.decoding('ISS document is not an object')
  const document = new Map<string, ISSBlock>()
  for (const [name, value] of Object.entries(root)) {
    const block = asObject(value)
    if (block == null || !Array.isArray(block.columns) || !Array.isArray(block.data)) continue
    if (!block.columns.every((c) => typeof c === 'string')) continue
    const data = (block.data as unknown[]).filter((row): row is unknown[] => Array.isArray(row))
    document.set(name, new ISSBlock(block.columns as string[], data))
  }
  return document
}

/**
 * Thin client over the MOEX ISS HTTP API (`iss.moex.com/iss/`). In the browser it goes through the
 * site's proxy (`/api/moex/`): since 2026-11 MOEX serves a certificate of the Russian Trusted Root CA,
 * which browsers don't trust (`proxy/moexTls.ts`). Node (tests) calls ISS directly.
 */
export class ISSClient {
  private readonly transport: HttpTransport
  private readonly baseUrl: string

  constructor(transport: HttpTransport = FetchTransport.shared, baseUrl = defaultBaseUrl(ISSClient.BASE_URL, ISSClient.PROXY_BASE_URL)) {
    this.transport = transport
    this.baseUrl = baseUrl
  }

  /** Fetches and decodes an ISS document for [path] (relative to the ISS base). */
  async fetchDocument(path: string, query: ReadonlyArray<readonly [string, string]>): Promise<ISSDocument> {
    const response = requireSuccess(await this.transport.get(buildUrl(this.baseUrl, path, query), {}))
    return parseISSDocument(response.body)
  }

  static readonly BASE_URL = 'https://iss.moex.com/iss/'
  static readonly PROXY_BASE_URL = '/api/moex/'
}
