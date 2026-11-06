package com.mesterra.tradersuite.core.bonds

import java.time.Duration
import java.time.Instant

/** Fixed settlement instant; offsets in whole days keep ACT/365 fractions exact (365 days = 1.0 years). */
internal val settlement: Instant = Instant.ofEpochSecond(1_750_000_000)

internal fun days(n: Int): Instant = settlement.plus(Duration.ofDays(n.toLong()))
