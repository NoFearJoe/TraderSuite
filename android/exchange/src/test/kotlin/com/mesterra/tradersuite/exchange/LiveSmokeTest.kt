package com.mesterra.tradersuite.exchange

import kotlin.test.Test
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable
import kotlin.time.Duration.Companion.minutes

/**
 * Hits the REAL public APIs through the real transport. Off by default; run it after touching a
 * client, a query or a mapping, and when a feed is suspected to have changed:
 *
 *     LIVE_EXCHANGE_TESTS=1 ./gradlew :exchange:test --tests '*LiveSmokeTest' --rerun -i
 */
@EnabledIfEnvironmentVariable(named = "LIVE_EXCHANGE_TESTS", matches = "1")
class LiveSmokeTest {
    private fun log(message: String) = println("[live] $message")

    @Test
    fun moexFutures() = runTest(timeout = 2.minutes) {
        val moex = MoexAdapter()
        val instruments = moex.fetchInstruments()
        log("MOEX futures: ${instruments.size}, first=${instruments.firstOrNull()}")
        assertTrue(instruments.isNotEmpty())
        val spec = moex.resolveFrontContract("Si")
        log("MOEX Si front: $spec")
        assertTrue(spec.stepPrice.signum() > 0 && spec.initialMargin.signum() > 0)
    }

    @Test
    fun moexBonds() = runTest(timeout = 2.minutes) {
        val moex = MoexAdapter()
        val bonds = moex.fetchBonds()
        log("MOEX bonds: ${bonds.size}, priced=${bonds.count { it.lastPricePercent != null }}")
        assertTrue(bonds.isNotEmpty())
        val ofz = bonds.first { it.category == BondCategory.GOVERNMENT && it.couponValue != null }
        log("MOEX OFZ: $ofz")
        val schedule = moex.fetchBondSchedule(ofz.symbol)
        log("MOEX schedule ${ofz.symbol}: ${schedule.flows.size} flows")
        assertTrue(schedule.flows.isNotEmpty())
        assertNotNull(moex.fetchBond(ofz.symbol))
        log("MOEX prices: ${moex.fetchBondPrices(listOf(ofz.symbol))}")
    }

    @Test
    fun moexOptions() = runTest(timeout = 3.minutes) {
        val moex = MoexAdapter()
        val underlyings = moex.fetchOptionUnderlyings()
        log("MOEX option underlyings: ${underlyings.size}, top=${underlyings.take(3)}")
        assertTrue(underlyings.isNotEmpty())
        val chain = moex.fetchOptionChain(underlyings.first().family)
        log("MOEX chain ${underlyings.first().family}: ${chain.size}, first=${chain.firstOrNull()}")
        assertTrue(chain.isNotEmpty())
        val price = moex.fetchUnderlyingPrice(chain.first().underlyingSymbol)
        log("MOEX underlying ${chain.first().underlyingSymbol}: $price")
        assertNotNull(price)
    }

    @Test
    fun treasuries() = runTest(timeout = 2.minutes) {
        val cme = CMEAdapter()
        val bonds = cme.fetchBonds()
        log("Treasuries: ${bonds.size}, first=${bonds.firstOrNull()}")
        assertTrue(bonds.isNotEmpty())
        log("Treasury schedule: ${cme.fetchBondSchedule(bonds.first().symbol).flows.size} flows")
        assertNotNull(cme.fetchBond(bonds.first().symbol))
    }

    @Test
    fun usOptions() = runTest(timeout = 2.minutes) {
        val cme = CMEAdapter()
        val chain = cme.fetchOptionChain("SPY")
        log("Cboe SPY: ${chain.size}, quoted=${chain.count { it.referencePremium != null }}, first=${chain.firstOrNull()}")
        assertTrue(chain.isNotEmpty())
        val price = cme.fetchUnderlyingPrice("_SPX")
        log("Cboe _SPX: $price")
        assertNotNull(price)
    }

    @Test
    fun germanBonds() = runTest(timeout = 2.minutes) {
        val eurex = EurexAdapter()
        val bonds = eurex.fetchBonds()
        log("German bonds: ${bonds.size}, names=${bonds.map { it.displayName }}")
        assertTrue(bonds.isNotEmpty())
        // A real long-dated Bund: the list also holds paper the Bundesbank doesn't track.
        val bund = "DE0001102341"
        val prices = eurex.fetchBondPrices(listOf(bund))
        log("Bundesbank $bund: $prices")
        assertTrue(prices.getValue(bund).percent.signum() > 0)
        log("Bund: ${eurex.fetchBond(bund)}")
        assertTrue(eurex.fetchBondSchedule(bund).flows.isNotEmpty())
    }
}
