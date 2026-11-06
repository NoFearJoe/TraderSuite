package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.automirrored.filled.ShowChart
import androidx.compose.material.icons.filled.ArrowCircleRight
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.PanTool
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.mesterra.tradersuite.core.TradeDirection
import com.mesterra.tradersuite.core.TradePerformance
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.features.log
import com.mesterra.tradersuite.features.AnalyticsProperty
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.JournalPeriod
import com.mesterra.tradersuite.features.JournalStats
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.TradeJournalViewModel
import com.mesterra.tradersuite.features.formatDate
import com.mesterra.tradersuite.features.formatDecimal
import com.mesterra.tradersuite.features.formatMoney
import com.mesterra.tradersuite.features.formatPrice
import com.mesterra.tradersuite.features.formatSignedDecimal
import com.mesterra.tradersuite.features.formatSignedMoney
import com.mesterra.tradersuite.features.tradeDirection
import com.mesterra.tradersuite.persistence.TradeEntity
import java.math.BigDecimal
import kotlinx.coroutines.launch

/** The journal segment: period filter, statistics, open trades (closable) and closed ones. */
fun LazyListScope.journalSections(
    model: TradeJournalViewModel,
    exchange: ExchangeID,
    period: JournalPeriod,
    onPeriod: (JournalPeriod) -> Unit,
    onClose: (TradeEntity) -> Unit,
    onOpenChart: () -> Unit,
    onDelete: (TradeEntity) -> Unit,
) {
    if (model.count(exchange) == 0) {
        item {
            EmptyState(
                Icons.AutoMirrored.Filled.MenuBook,
                stringResource(R.string.empty_journal_title),
                description = stringResource(R.string.empty_journal_description),
            )
        }
        return
    }
    // The filter stays visible while a period comes up empty, to switch back to a wider window.
    item { PeriodPicker(period, onPeriod) }

    val open = model.openTrades(exchange, period)
    val closed = model.closedTrades(exchange, period)
    if (open.isEmpty() && closed.isEmpty()) {
        item { EmptyState(Icons.Filled.DateRange, stringResource(R.string.journal_period_empty)) }
        return
    }
    model.errorMessage?.let { message ->
        item {
            Text(message.resolve(), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp))
        }
    }
    model.stats(exchange, period)?.let { stats ->
        item { StatsSection(stats, exchange) }
        item { ChartRow(onOpenChart) }
    }
    if (open.isNotEmpty()) {
        item { SectionHeader(stringResource(R.string.section_open_trades)) }
        items(open, key = { "open-${it.id}" }) { trade ->
            DeletableRow(onDelete = { onDelete(trade) }) { OpenTradeRow(trade) { onClose(trade) } }
        }
    }
    if (closed.isNotEmpty()) {
        item { SectionHeader(stringResource(R.string.section_closed_trades)) }
        items(closed, key = { "closed-${it.id}" }) { trade ->
            DeletableRow(onDelete = { onDelete(trade) }) { ClosedTradeRow(trade) }
        }
    }
}

@Composable
private fun SectionHeader(title: String) {
    Text(
        title,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp),
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DeletableRow(onDelete: () -> Unit, content: @Composable () -> Unit) {
    val dismiss = rememberSwipeToDismissBoxState()
    SwipeToDismissBox(
        state = dismiss,
        enableDismissFromStartToEnd = false,
        backgroundContent = { DeleteBackground(dismiss.targetValue != SwipeToDismissBoxValue.Settled) },
        onDismiss = { onDelete() },
    ) {
        Surface(Modifier.fillMaxWidth()) { content() }
    }
    HorizontalDivider()
}

@Composable
internal fun PeriodPicker(period: JournalPeriod, onPeriod: (JournalPeriod) -> Unit) {
    Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
        Text(stringResource(R.string.journal_period_label), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.size(4.dp))
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            val titles = mapOf(
                JournalPeriod.ALL to R.string.journal_period_all,
                JournalPeriod.MONTH to R.string.journal_period_month,
                JournalPeriod.WEEK to R.string.journal_period_week,
                JournalPeriod.TODAY to R.string.journal_period_today,
            )
            JournalPeriod.entries.forEachIndexed { index, item ->
                SegmentedButton(
                    selected = period == item,
                    onClick = { onPeriod(item) },
                    shape = SegmentedButtonDefaults.itemShape(index, JournalPeriod.entries.size),
                    icon = {},
                ) { Text(stringResource(titles.getValue(item)), maxLines = 1, style = MaterialTheme.typography.labelSmall) }
            }
        }
    }
}

@Composable
private fun StatsSection(stats: JournalStats, exchange: ExchangeID) {
    Column(Modifier.padding(horizontal = 16.dp)) {
        SectionHeaderInline(stringResource(R.string.section_statistics))
        ResultRow(stringResource(R.string.field_trades_count), stats.closedCount.toString())
        ResultRow(stringResource(R.string.field_winrate), "${stats.winCount} (${formatDecimal(stats.winRatePercent)} %)")
        ResultRow(
            stringResource(R.string.field_total_result),
            formatSignedMoney(stats.totalProfit, exchange.currencyCode),
            valueColor = profitColor(stats.totalProfit),
        )
        stats.averageR?.let {
            ResultRow(stringResource(R.string.field_average_r), "${formatSignedDecimal(it)} R", valueColor = profitColor(it))
        }
    }
}

@Composable
private fun SectionHeaderInline(title: String) {
    Text(title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 12.dp, bottom = 4.dp))
}

/** Entry to the P&L chart, subscription-only: the badge shows the lock before the tap. */
@Composable
private fun ChartRow(onOpen: () -> Unit) {
    val env = LocalAppEnvironment.current
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onOpen).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.AutoMirrored.Filled.ShowChart, null, tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.width(8.dp))
        Text(stringResource(R.string.pnl_chart_title), modifier = Modifier.weight(1f))
        if (!env.subscriptions.isSubscribed()) ProBadge()
    }
}

/** First line of a journal row: instrument, direction dot, symbol. */
@Composable
private fun TradeRowHeader(trade: TradeEntity) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(familyDisplayName(trade.family), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        val isLong = trade.tradeDirection == TradeDirection.LONG
        Box(Modifier.size(6.dp).background(if (isLong) ProfitGreen else LossRed, CircleShape))
        Text(
            stringResource(if (isLong) R.string.trade_direction_buy else R.string.trade_direction_sell),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.weight(1f))
        Text(trade.symbol, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun PriceTag(icon: ImageVector, tint: Color, description: String, price: BigDecimal, tick: BigDecimal) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, description, tint = tint.copy(alpha = 0.5f), modifier = Modifier.size(14.dp))
        Spacer(Modifier.width(3.dp))
        Text(formatPrice(price, tick), style = MaterialTheme.typography.bodyMedium)
    }
}

/** Tagged prices on the left, the lot count on the right. */
@Composable
private fun TradePricesLine(trade: TradeEntity, showExit: Boolean) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        PriceTag(Icons.Filled.ArrowCircleRight, Color(0xFF2196F3), stringResource(R.string.field_entry_price), trade.entryPrice, trade.minStep)
        PriceTag(Icons.Filled.PanTool, LossRed, stringResource(R.string.field_stop_loss_price), trade.stopPrice, trade.minStep)
        if (showExit) {
            trade.exitPrice?.let { PriceTag(Icons.Filled.Flag, Color(0xFF3F51B5), stringResource(R.string.field_exit_price), it, trade.minStep) }
        }
        Spacer(Modifier.weight(1f))
        Text(
            pluralStringResource(R.plurals.lots_count_format, trade.lots, trade.lots),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun OpenTradeRow(trade: TradeEntity, onClose: () -> Unit) {
    Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        TradeRowHeader(trade)
        TradePricesLine(trade, showExit = false)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "${stringResource(R.string.field_risk)} ${formatMoney(trade.plannedRisk, trade.currencyCode)} · ${formatDate(trade.openedAt)}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f),
            )
            FilledTonalButton(onClick = onClose) { Text(stringResource(R.string.action_close_trade)) }
        }
    }
}

@Composable
private fun ClosedTradeRow(trade: TradeEntity) {
    val profit = trade.profit ?: BigDecimal.ZERO
    val money = formatSignedMoney(profit, trade.currencyCode)
    val r = TradePerformance.rMultiple(profit, trade.plannedRisk)
    Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        TradeRowHeader(trade)
        TradePricesLine(trade, showExit = true)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(formatDate(trade.openedAt), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
            Text(
                if (r == null) money else "$money · ${formatSignedDecimal(r)} R",
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = profitColor(profit),
            )
        }
    }
}

/** Asks for the exit price and shows the live result, commission included, before closing. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TradeCloseSheet(model: TradeJournalViewModel, trade: TradeEntity, onDismiss: () -> Unit) {
    val analytics = LocalAppEnvironment.current.analytics
    val scope = rememberCoroutineScope()
    var exitText by remember { mutableStateOf("") }
    val preview = model.previewProfit(trade, exitText)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(
            Modifier.fillMaxWidth().imePadding().padding(start = 20.dp, end = 20.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(stringResource(R.string.close_trade_title), style = MaterialTheme.typography.titleLarge)
            TradeRowHeader(trade)
            ResultRow(stringResource(R.string.field_entry_price), formatPrice(trade.entryPrice, trade.minStep))
            ResultRow(stringResource(R.string.field_lots), trade.lots.toString())
            OutlinedTextField(
                value = exitText,
                onValueChange = { exitText = it },
                label = { Text(stringResource(R.string.field_exit_price)) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                modifier = Modifier.fillMaxWidth(),
            )
            preview?.let {
                ResultRow(stringResource(R.string.field_result), formatSignedMoney(it, trade.currencyCode), valueColor = profitColor(it))
            }
            Text(stringResource(R.string.journal_commission_note), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            model.errorMessage?.let { Text(it.resolve(), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            Button(
                onClick = {
                    scope.launch {
                        if (model.close(trade, exitText)) {
                            analytics.log(
                                AnalyticsEvent.TRADE_CLOSED,
                                mapOf(AnalyticsProperty.EXCHANGE to trade.exchangeIDRaw, AnalyticsProperty.SYMBOL to trade.symbol),
                            )
                            onDismiss()
                        }
                    }
                },
                enabled = preview != null,
                modifier = Modifier.fillMaxWidth(),
            ) { Text(stringResource(R.string.action_save), fontWeight = FontWeight.SemiBold) }
        }
    }
}
