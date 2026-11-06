package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Savings
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavController
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.features.blocked
import com.mesterra.tradersuite.features.logExchange
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.AnalyticsFeature
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.DepositsViewModel
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.SubscriptionLimit
import com.mesterra.tradersuite.features.formatMoney
import com.mesterra.tradersuite.features.parseDecimal
import com.mesterra.tradersuite.persistence.DepositAssetClass
import com.mesterra.tradersuite.persistence.DepositEntity
import java.util.UUID
import kotlinx.coroutines.launch

/**
 * Deposits management: one instrument class's money on one exchange. Opens from the futures and
 * options tabs. The switcher here is local to the screen and lists [exchanges] (default: all).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DepositsScreen(
    nav: NavController,
    assetClass: DepositAssetClass = DepositAssetClass.FUTURES,
    initialExchange: ExchangeID = LocalAppEnvironment.current.selectedExchange,
    exchanges: List<ExchangeID> = LocalAppEnvironment.current.availableExchanges,
) {
    val env = LocalAppEnvironment.current
    val model = viewModel { DepositsViewModel(env.deposits, initialExchange, assetClass) }
    val scope = rememberCoroutineScope()
    var creating by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<DepositEntity?>(null) }
    var showPaywall by remember { mutableStateOf(false) }
    val atLimit = !env.subscriptions.isSubscribed() && model.deposits.size >= SubscriptionLimit.DEPOSITS_PER_EXCHANGE

    LaunchedEffect(Unit) { model.reload() }
    TrackScreen(AnalyticsScreen.DEPOSITS)

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.deposits_title)) },
                navigationIcon = {
                    IconButton(onClick = { nav.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.android_back))
                    }
                },
                actions = {
                    ExchangeMenu(model.exchangeFilter, exchanges) { scope.launch { model.selectExchange(it) } }
                    IconButton(onClick = {
                        if (atLimit) {
                            env.analytics.blocked(AnalyticsFeature.DEPOSITS)
                            showPaywall = true
                        } else {
                            creating = true
                        }
                    }) {
                        Icon(Icons.Filled.Add, stringResource(R.string.action_add_deposit), tint = if (atLimit) ProGold else Color.Unspecified)
                    }
                },
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            if (model.deposits.isEmpty()) {
                EmptyState(
                    Icons.Filled.Savings,
                    stringResource(R.string.empty_deposits_title),
                    description = stringResource(R.string.empty_deposits_description),
                )
            } else {
                LazyColumn {
                    items(model.deposits, key = { it.id.toString() }) { deposit ->
                        val dismiss = rememberSwipeToDismissBoxState()
                        SwipeToDismissBox(
                            state = dismiss,
                            enableDismissFromStartToEnd = false,
                            backgroundContent = { DeleteBackground(dismiss.targetValue != SwipeToDismissBoxValue.Settled) },
                            onDismiss = {
                                env.analytics.logExchange(AnalyticsEvent.DEPOSIT_DELETED, deposit.exchangeIDRaw)
                                scope.launch { model.delete(deposit) }
                            },
                        ) {
                            androidx.compose.material3.Surface(Modifier.fillMaxWidth().clickable { editing = deposit }) {
                                DepositRow(deposit, Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
                            }
                        }
                        HorizontalDivider()
                    }
                    item {
                        Text(
                            stringResource(R.string.deposits_class_footer, stringResource(if (assetClass == DepositAssetClass.OPTIONS) R.string.deposit_class_options else R.string.deposit_class_futures)),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                }
            }
        }
    }

    if (creating) {
        DepositFormSheet(
            title = stringResource(R.string.new_deposit_title),
            initialName = "",
            initialBalance = "",
            exchange = model.exchangeFilter,
            errorText = model.errorMessage?.resolve(),
            onDismiss = { creating = false },
        ) { name, balance ->
            scope.launch {
                if (model.addDeposit(name, model.exchangeFilter, balance) != null) {
                    env.analytics.logExchange(AnalyticsEvent.DEPOSIT_CREATED, model.exchangeFilter.rawValue)
                    creating = false
                }
            }
        }
    }
    editing?.let { deposit ->
        DepositFormSheet(
            title = stringResource(R.string.section_deposit),
            initialName = deposit.name,
            initialBalance = deposit.balance.stripTrailingZeros().toPlainString(),
            exchange = ExchangeID.fromRawValue(deposit.exchangeIDRaw) ?: model.exchangeFilter,
            errorText = model.errorMessage?.resolve(),
            onDismiss = { editing = null },
        ) { name, balance ->
            scope.launch {
                if (model.updateDeposit(deposit, name, balance)) editing = null
            }
        }
    }
    if (showPaywall) PaywallSheet { showPaywall = false }
}

@Composable
private fun DepositRow(deposit: DepositEntity, modifier: Modifier = Modifier, selected: Boolean = false) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(deposit.name, style = MaterialTheme.typography.bodyLarge)
            Text(formatMoney(deposit.balance, deposit.currencyCode), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (selected) Icon(Icons.Filled.Check, null, tint = MaterialTheme.colorScheme.primary)
    }
}

/** Create or edit a deposit: name and balance; the currency is the exchange's. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DepositFormSheet(
    title: String,
    initialName: String,
    initialBalance: String,
    exchange: ExchangeID,
    errorText: String?,
    onDismiss: () -> Unit,
    onSave: (name: String, balance: String) -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        DepositForm(title, initialName, initialBalance, exchange, errorText, onSave)
    }
}

@Composable
private fun DepositForm(
    title: String,
    initialName: String,
    initialBalance: String,
    exchange: ExchangeID,
    errorText: String?,
    onSave: (name: String, balance: String) -> Unit,
) {
    var name by remember { mutableStateOf(initialName) }
    var balance by remember { mutableStateOf(initialBalance) }
    var invalid by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().imePadding().padding(start = 20.dp, end = 20.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(title, style = MaterialTheme.typography.titleLarge)
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            label = { Text(stringResource(R.string.field_name)) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = balance,
            onValueChange = {
                balance = it
                invalid = false
            },
            label = { Text(stringResource(R.string.field_deposit_size)) },
            suffix = { Text(exchange.currencyCode) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            modifier = Modifier.fillMaxWidth(),
        )
        Text(
            "${exchange.flag} ${exchange.displayName} · " + stringResource(R.string.deposit_currency_note, exchange.currencyCode),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        val message = if (invalid) stringResource(R.string.error_deposit_balance_invalid) else errorText
        if (message != null) Text(message, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        Button(
            onClick = {
                if (parseDecimal(balance)?.let { it.signum() > 0 } == true) onSave(name, balance) else invalid = true
            },
            modifier = Modifier.fillMaxWidth(),
        ) { Text(stringResource(R.string.action_save), fontWeight = FontWeight.SemiBold) }
    }
}

/** Deposit selection over the calculators: pick the active one or add a new one. Futures money only. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DepositPickerSheet(exchange: ExchangeID, selectedID: UUID?, onSelect: (UUID) -> Unit, onDismiss: () -> Unit) {
    val env = LocalAppEnvironment.current
    val model = viewModel(key = "deposit-picker-$exchange") { DepositsViewModel(env.deposits, exchange) }
    val scope = rememberCoroutineScope()
    var creating by remember { mutableStateOf(false) }
    var showPaywall by remember { mutableStateOf(false) }
    val atLimit = !env.subscriptions.isSubscribed() && model.deposits.size >= SubscriptionLimit.DEPOSITS_PER_EXCHANGE

    LaunchedEffect(Unit) { model.reload() }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        if (creating) {
            DepositForm(stringResource(R.string.new_deposit_title), "", "", exchange, model.errorMessage?.resolve()) { name, balance ->
                scope.launch {
                    model.addDeposit(name, exchange, balance)?.let {
                        env.analytics.logExchange(AnalyticsEvent.DEPOSIT_CREATED, exchange.rawValue)
                        onSelect(it.id)
                        onDismiss()
                    }
                }
            }
        } else {
            Column(Modifier.fillMaxWidth().padding(bottom = 24.dp)) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(stringResource(R.string.deposits_title), style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                    TextButton(onClick = {
                        if (atLimit) {
                            env.analytics.blocked(AnalyticsFeature.DEPOSITS)
                            showPaywall = true
                        } else {
                            creating = true
                        }
                    }) {
                        Icon(Icons.Filled.Add, null)
                        Spacer(Modifier.width(4.dp))
                        Text(stringResource(R.string.action_add_deposit))
                        if (atLimit) {
                            Spacer(Modifier.width(6.dp))
                            ProBadge()
                        }
                    }
                }
                if (model.deposits.isEmpty()) {
                    EmptyState(
                        Icons.Filled.Savings,
                        stringResource(R.string.empty_deposits_title),
                        description = stringResource(R.string.empty_deposits_description),
                    )
                } else {
                    model.deposits.forEach { deposit ->
                        DepositRow(
                            deposit,
                            Modifier
                                .clickable {
                                    env.analytics.logExchange(AnalyticsEvent.DEPOSIT_SELECTED, exchange.rawValue)
                                    onSelect(deposit.id)
                                    onDismiss()
                                }
                                .padding(horizontal = 20.dp, vertical = 12.dp),
                            selected = deposit.id == selectedID,
                        )
                    }
                }
            }
        }
    }
    if (showPaywall) PaywallSheet { showPaywall = false }
}
