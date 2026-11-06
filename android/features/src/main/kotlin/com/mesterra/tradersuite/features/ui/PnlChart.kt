package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ShowChart
import androidx.compose.material.icons.filled.EventBusy
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.EquityPoint
import com.mesterra.tradersuite.features.JournalPeriod
import com.mesterra.tradersuite.features.JournalStats
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.TradeJournalViewModel
import com.mesterra.tradersuite.features.formatDecimal
import com.mesterra.tradersuite.features.formatSignedDecimal
import com.mesterra.tradersuite.features.formatSignedMoney
import java.math.BigDecimal
import kotlin.math.roundToInt

/** Point markers clutter a long curve: they show only while they read as individual trades. */
private const val MAX_POINT_MARKS = 40

/**
 * The P&L chart: the journal's closed trades as a cumulative curve. One line and a soft wash over a
 * zero baseline; profit and loss colors stay on the numbers. Scrubbing shows a trade's own result and
 * the running total.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PnlChartScreen(initialPeriod: JournalPeriod, nav: NavController) {
    TrackScreen(AnalyticsScreen.PNL_CHART)
    val env = LocalAppEnvironment.current
    val model = viewModel { TradeJournalViewModel(env.trades) }
    val exchange = env.selectedExchange
    var period by remember { mutableStateOf(initialPeriod) }
    var loaded by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        model.reload()
        loaded = true
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.pnl_chart_title)) },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back)) }
                },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            if (!loaded) return@Column
            if (model.closedTrades(exchange).isEmpty()) {
                // Nothing closed at all: no period will have data, so no filter row.
                EmptyState(Icons.AutoMirrored.Filled.ShowChart, stringResource(R.string.pnl_chart_empty_title), description = stringResource(R.string.pnl_chart_empty_description))
                return@Column
            }
            PeriodPicker(period) { period = it }
            val points = model.equityCurve(exchange, period)
            if (points.isEmpty()) {
                EmptyState(Icons.Filled.EventBusy, stringResource(R.string.journal_period_empty))
            } else {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    model.stats(exchange, period)?.let { Kpis(it, exchange.currencyCode) }
                    Text(stringResource(R.string.pnl_chart_subtitle), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    EquityChart(points, exchange.currencyCode)
                }
            }
        }
    }
}

@Composable
private fun Kpis(stats: JournalStats, currency: String) {
    Column {
        Text(stringResource(R.string.field_total_result), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(formatSignedMoney(stats.totalProfit, currency), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = profitColor(stats.totalProfit))
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
            Kpi(stringResource(R.string.field_trades_count), stats.closedCount.toString())
            Kpi(stringResource(R.string.field_winrate), "${formatDecimal(stats.winRatePercent)} %")
            stats.averageR?.let { Kpi(stringResource(R.string.field_average_r), "${formatSignedDecimal(it)} R") }
        }
    }
}

@Composable
private fun Kpi(title: String, value: String) {
    Column {
        Text(title, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.titleSmall)
    }
}

@Composable
private fun EquityChart(points: List<EquityPoint>, currency: String) {
    val line = MaterialTheme.colorScheme.primary
    val surface = MaterialTheme.colorScheme.surface
    val axis = MaterialTheme.colorScheme.outline
    val muted = MaterialTheme.typography.labelSmall
    val mutedColor = MaterialTheme.colorScheme.onSurfaceVariant
    // The curve starts at zero before the first trade.
    val values = remember(points) { listOf(0.0) + points.map { it.cumulative.toDouble() } }
    val low = points.minOf { it.cumulative }.min(BigDecimal.ZERO)
    val high = points.maxOf { it.cumulative }.max(BigDecimal.ZERO)
    val minY = low.toDouble()
    val spanY = (high.toDouble() - minY).takeIf { it > 0 } ?: 1.0
    var inspected by remember(points) { mutableStateOf<Int?>(null) }
    val selected = inspected?.let { points.getOrNull(it - 1) }
    val total = points.last().cumulative

    Text(
        selected?.let {
            "${stringResource(R.string.pnl_chart_axis_trade)} ${it.index}: ${formatSignedMoney(it.profit, currency)} · " +
                "${stringResource(R.string.pnl_chart_cumulative)} ${formatSignedMoney(it.cumulative, currency)}"
        } ?: " ",
        style = MaterialTheme.typography.bodySmall,
        fontWeight = FontWeight.SemiBold,
    )
    Row(Modifier.fillMaxWidth().height(316.dp)) {
        Column(Modifier.weight(1f)) {
            Canvas(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .semantics { contentDescription = formatSignedMoney(total, currency) }
                    .pointerInput(points) {
                        val index = { x: Float -> ((x / size.width) * points.size).roundToInt().coerceIn(1, points.size) }
                        detectTapGestures(onPress = { inspected = index(it.x) })
                    }
                    .pointerInput(points) {
                        val index = { x: Float -> ((x / size.width) * points.size).roundToInt().coerceIn(1, points.size) }
                        // Horizontal only: a vertical drag must keep scrolling the page.
                        detectHorizontalDragGestures { change, _ -> inspected = index(change.position.x) }
                    },
            ) {
                val px = { i: Int -> i.toFloat() / points.size * size.width }
                val py = { y: Double -> (1 - (y - minY) / spanY).toFloat() * size.height }
                val curve = Path().apply {
                    values.forEachIndexed { i, y -> if (i == 0) moveTo(px(i), py(y)) else lineTo(px(i), py(y)) }
                }
                val wash = Path().apply {
                    addPath(curve)
                    lineTo(px(points.size), py(0.0))
                    lineTo(px(0), py(0.0))
                    close()
                }
                drawPath(wash, line.copy(alpha = 0.12f))
                drawLine(axis, Offset(0f, py(0.0)), Offset(size.width, py(0.0)), 1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx())))
                drawPath(curve, line, style = Stroke(2.dp.toPx()))
                if (points.size <= MAX_POINT_MARKS) {
                    (1..points.size).forEach { i ->
                        drawCircle(surface, 5.dp.toPx(), Offset(px(i), py(values[i])))
                        drawCircle(line, 3.dp.toPx(), Offset(px(i), py(values[i])))
                    }
                }
                inspected?.let { i ->
                    drawLine(axis, Offset(px(i), 0f), Offset(px(i), size.height), 1.dp.toPx())
                    drawCircle(surface, 7.dp.toPx(), Offset(px(i), py(values[i])))
                    drawCircle(line, 5.dp.toPx(), Offset(px(i), py(values[i])))
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = 2.dp)) {
                Text("0", style = muted, color = mutedColor)
                Spacer(Modifier.weight(1f))
                Text("${stringResource(R.string.pnl_chart_axis_trade)} ${points.size}", style = muted, color = mutedColor)
            }
        }
        Spacer(Modifier.width(8.dp))
        Column(Modifier.fillMaxHeight().padding(bottom = 18.dp)) {
            Text(compactMoney(high), style = muted, color = mutedColor)
            Spacer(Modifier.weight(1f))
            Text(compactMoney(low), style = muted, color = mutedColor)
        }
    }
}
