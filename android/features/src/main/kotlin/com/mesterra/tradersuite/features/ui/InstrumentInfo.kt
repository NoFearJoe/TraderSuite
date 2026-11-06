package com.mesterra.tradersuite.features.ui

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.NotificationsNone
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
import androidx.compose.ui.platform.LocalContext
import com.mesterra.tradersuite.features.blocked
import com.mesterra.tradersuite.features.logExchange
import com.mesterra.tradersuite.features.log
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsFeature
import com.mesterra.tradersuite.features.AnalyticsSource
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.AnalyticsProperty
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.NotificationAuthorization
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import com.mesterra.tradersuite.core.ContractSpec
import com.mesterra.tradersuite.features.InstrumentArtwork
import com.mesterra.tradersuite.features.InstrumentDetail
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.SpecProvider
import com.mesterra.tradersuite.features.WatchlistViewModel
import com.mesterra.tradersuite.features.formatDate
import com.mesterra.tradersuite.features.formatMoney
import com.mesterra.tradersuite.features.formatPrice
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * A futures contract's card: description, expiration, the exchange's numeric spec, a watchlist
 * toggle, and the calculators pinned at the bottom.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InstrumentInfoScreen(detail: InstrumentDetail, nav: NavController) {
    val env = LocalAppEnvironment.current
    val model = viewModel { WatchlistViewModel(env.watchlist, env.registry, env.scheduler) }
    val scope = rememberCoroutineScope()
    var spec by remember { mutableStateOf<ContractSpec?>(null) }
    var isLoadingSpec by remember { mutableStateOf(true) }
    var specFailed by remember { mutableStateOf(false) }
    var showNotificationSetup by remember { mutableStateOf(false) }
    TrackScreen(AnalyticsScreen.INSTRUMENT_INFO)
    val tracked = model.isWatchlist(detail.symbol, detail.exchange)
    val currency = detail.exchange.currencyCode
    val artwork = InstrumentArtwork.forFamily(detail.family)

    LaunchedEffect(Unit) {
        model.reload()
        try {
            spec = env.specProvider.spec(detail.symbol, detail.exchange)
        } catch (_: SpecProvider.ProviderError) {
            specFailed = true
        } finally {
            isLoadingSpec = false
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(familyDisplayName(detail.family), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(detail.symbol, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back))
                    }
                },
                actions = {
                    IconButton(onClick = {
                        scope.launch {
                            if (tracked) {
                                env.analytics.log(
                                    AnalyticsEvent.INSTRUMENT_REMOVED,
                                    mapOf(AnalyticsProperty.EXCHANGE to detail.exchange.rawValue, AnalyticsProperty.SYMBOL to detail.symbol),
                                )
                                model.removeWatchlist(detail.symbol, detail.exchange)
                            } else {
                                env.analytics.log(
                                    AnalyticsEvent.INSTRUMENT_ADDED,
                                    mapOf(
                                        AnalyticsProperty.EXCHANGE to detail.exchange.rawValue,
                                        AnalyticsProperty.FAMILY to detail.family,
                                        AnalyticsProperty.SYMBOL to detail.symbol,
                                        AnalyticsProperty.SOURCE to AnalyticsSource.INSTRUMENT_INFO.rawValue,
                                    ),
                                )
                                model.addWatchlist(detail.asSummary, detail.exchange)
                            }
                        }
                    }) {
                        Icon(
                            if (tracked) Icons.Filled.Star else Icons.Outlined.StarOutline,
                            stringResource(if (tracked) R.string.action_remove_from_watchlist else R.string.action_add_to_watchlist),
                        )
                    }
                },
            )
        },
        bottomBar = { CalculatorButtons(detail, nav, Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) },
    ) { padding ->
        Column(
            Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                InstrumentIcon(detail.family, size = 72.dp)
                Text(
                    artwork.summary?.let { stringResource(it) } ?: stringResource(R.string.instrument_summary_fallback, detail.symbol),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }
            Header(stringResource(R.string.section_about_contract))
            ResultRow(stringResource(R.string.field_identifier), detail.symbol)
            ResultRow(stringResource(R.string.field_exchange), detail.exchange.displayName)
            detail.expiration?.let { ResultRow(stringResource(R.string.field_expiration), formatDate(it, detail.exchange.zone)) }

            Header(stringResource(R.string.section_exchange_data))
            val current = spec
            when {
                isLoadingSpec -> Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.loading_exchange_data), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                }
                current != null -> {
                    ResultRow(stringResource(R.string.field_price_step), formatPrice(current.minStep, current.minStep))
                    ResultRow(stringResource(R.string.field_step_value), formatMoney(current.stepPrice, currency))
                    ResultRow(stringResource(R.string.field_initial_margin), formatMoney(current.initialMargin, currency))
                    ResultRow(stringResource(R.string.field_exchange_fee), formatMoney(current.exchangeFeePerSide, currency))
                }
                specFailed -> Text(stringResource(R.string.error_load_contract_spec), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            // Expiration reminders are free. They belong to a tracked family, so the row needs one.
            if (tracked) {
                val entry = model.watchlist.firstOrNull { it.family == detail.family && it.exchangeIDRaw == detail.exchange.rawValue }
                Row(Modifier.fillMaxWidth().clickable { showNotificationSetup = true }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(if (entry?.notificationEnabled == true) Icons.Filled.NotificationsActive else Icons.Filled.NotificationsNone, null, tint = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.size(12.dp))
                    Text(stringResource(R.string.field_notification), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                    Text(
                        if (entry?.notificationEnabled == true) leadDaysText(entry.notificationLeadDays) else stringResource(R.string.notification_status_off),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Spacer(Modifier.size(16.dp))
        }
    }
    if (showNotificationSetup) {
        NotificationSetupSheet(detail, model, scope) { showNotificationSetup = false }
    }
}

@Composable
private fun leadDaysText(days: Int): String = when (days) {
    0 -> stringResource(R.string.notification_lead_0)
    1 -> stringResource(R.string.notification_lead_1)
    in 2..4 -> stringResource(R.string.notification_lead_n_few, days)
    7 -> stringResource(R.string.notification_lead_7)
    else -> stringResource(R.string.notification_lead_n_many, days)
}

/**
 * The reminder for one family. Permission is asked here, on first opening, not at launch. If it's off
 * at the system level, the sheet says so and links there instead of offering a toggle with no effect.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NotificationSetupSheet(detail: InstrumentDetail, model: WatchlistViewModel, screenScope: CoroutineScope, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val analytics = LocalAppEnvironment.current.analytics
    val entry = model.watchlist.firstOrNull { it.family == detail.family && it.exchangeIDRaw == detail.exchange.rawValue }
    TrackScreen(AnalyticsScreen.NOTIFICATION_SETUP)
    var enabled by remember { mutableStateOf(entry?.notificationEnabled == true) }
    var leadDays by remember { mutableStateOf(entry?.notificationLeadDays ?: 1) }
    var authorization by remember { mutableStateOf(NotificationAuthorization.NOT_DETERMINED) }

    LaunchedEffect(Unit) {
        if (model.notificationAuthorizationStatus() == NotificationAuthorization.NOT_DETERMINED) model.requestNotificationAuthorization()
        authorization = model.notificationAuthorizationStatus()
    }
    val isDenied = authorization == NotificationAuthorization.DENIED

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp)) {
            Text(familyDisplayName(detail.family), style = MaterialTheme.typography.titleLarge)
            if (isDenied) {
                Text(stringResource(R.string.notification_denied_title), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 12.dp))
                Text(stringResource(R.string.notification_denied_note), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = {
                    context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
                }) { Text(stringResource(R.string.notification_open_settings)) }
            }
            Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.notification_setup_title), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                Switch(checked = enabled, onCheckedChange = { enabled = it }, enabled = !isDenied)
            }
            if (enabled && !isDenied) {
                Text(stringResource(R.string.notification_when_section), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 8.dp))
                listOf(
                    0 to R.string.notification_lead_0, 1 to R.string.notification_lead_1, 2 to R.string.notification_lead_2, 3 to R.string.notification_lead_3,
                    4 to R.string.notification_lead_4, 5 to R.string.notification_lead_5, 6 to R.string.notification_lead_6, 7 to R.string.notification_lead_7,
                ).forEach { (days, title) ->
                    Row(Modifier.fillMaxWidth().clickable { leadDays = days }.padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = leadDays == days, onClick = { leadDays = days })
                        Text(stringResource(title), style = MaterialTheme.typography.bodyMedium)
                    }
                }
                Text(stringResource(R.string.notification_time_note), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.action_cancel)) }
                TextButton(enabled = !isDenied, onClick = {
                    // The screen's scope: saving closes the sheet, which would cancel the sheet's own.
                    entry?.let { current -> screenScope.launch { model.setNotification(current, enabled, leadDays) } }
                    analytics.log(
                        AnalyticsEvent.NOTIFICATION_CONFIGURED,
                        mapOf(
                            AnalyticsProperty.EXCHANGE to detail.exchange.rawValue,
                            AnalyticsProperty.ENABLED to enabled.toString(),
                            AnalyticsProperty.LEAD_DAYS to leadDays.toString(),
                        ),
                    )
                    onDismiss()
                }) { Text(stringResource(R.string.action_save)) }
            }
        }
    }
}

@Composable
private fun Header(title: String) {
    Text(title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
}
