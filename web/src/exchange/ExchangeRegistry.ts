import { isBondProviding, isOptionChainProviding } from './Capabilities'
import type { BondProviding, OptionChainProviding } from './Capabilities'
import type { ExchangeAdapter, ExchangeID } from './ExchangeTypes'

/** Registry mapping an `ExchangeID` to its adapter. */
export class ExchangeRegistry {
  private readonly adapters = new Map<ExchangeID, ExchangeAdapter>()

  constructor(adapters: readonly ExchangeAdapter[] = []) {
    adapters.forEach((adapter) => this.register(adapter))
  }

  register(adapter: ExchangeAdapter): void {
    this.adapters.set(adapter.exchangeID, adapter)
  }

  adapter(id: ExchangeID): ExchangeAdapter | null {
    return this.adapters.get(id) ?? null
  }

  get registeredExchanges(): ExchangeID[] {
    return [...this.adapters.keys()]
  }

  /** The exchange's bond capability, if its adapter has one. */
  bondProvider(id: ExchangeID): BondProviding | null {
    const adapter = this.adapters.get(id)
    return isBondProviding(adapter) ? adapter : null
  }

  /** The exchange's option-chain capability, if its adapter has one. */
  optionChainProvider(id: ExchangeID): OptionChainProviding | null {
    const adapter = this.adapters.get(id)
    return isOptionChainProviding(adapter) ? adapter : null
  }
}
