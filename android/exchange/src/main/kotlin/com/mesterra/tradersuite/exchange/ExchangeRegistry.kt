package com.mesterra.tradersuite.exchange

import java.util.concurrent.ConcurrentHashMap

/** Thread-safe registry mapping an [ExchangeID] to its adapter. */
class ExchangeRegistry(adapters: List<ExchangeAdapter> = emptyList()) {
    private val adapters = ConcurrentHashMap<ExchangeID, ExchangeAdapter>()

    init {
        adapters.forEach(::register)
    }

    fun register(adapter: ExchangeAdapter) {
        adapters[adapter.exchangeID] = adapter
    }

    fun adapter(id: ExchangeID): ExchangeAdapter? = adapters[id]

    val registeredExchanges: List<ExchangeID> get() = adapters.keys.toList()

    /** The exchange's bond capability, if its adapter has one. */
    fun bondProvider(id: ExchangeID): BondProviding? = adapters[id] as? BondProviding

    /** The exchange's option-chain capability, if its adapter has one. */
    fun optionChainProvider(id: ExchangeID): OptionChainProviding? = adapters[id] as? OptionChainProviding
}
