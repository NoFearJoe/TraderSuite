package com.mesterra.tradersuite.features.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ShowChart
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Savings
import androidx.compose.material.icons.filled.ViewModule
import androidx.compose.material.icons.filled.Work
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.mesterra.tradersuite.features.log
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsSource
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.AnalyticsProperty
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.BillingGateway
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.PaywallViewModel
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.SubscriptionPlan
import com.mesterra.tradersuite.features.trialDays
import kotlinx.coroutines.launch

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

/**
 * The paywall, opened from any locked entry point. Without a store there's nothing to sell and nothing
 * locked (the RuStore build), so it closes itself rather than ask for money it can't take.
 * [source] is what `paywall_shown` reports; the onboarding's promo page reports none, as on iOS.
 */
@Composable
fun PaywallSheet(source: AnalyticsSource? = AnalyticsSource.PRO_GATE, onDismiss: () -> Unit) {
    val env = LocalAppEnvironment.current
    val gateway = env.billing
    if (gateway == null) {
        LaunchedEffect(Unit) { onDismiss() }
        return
    }
    LaunchedEffect(Unit) {
        source?.let { env.analytics.log(AnalyticsEvent.PAYWALL_SHOWN, mapOf(AnalyticsProperty.SOURCE to it.rawValue)) }
    }
    TrackScreen(AnalyticsScreen.PAYWALL)
    PaywallContent(gateway, onDismiss)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PaywallContent(gateway: BillingGateway, onDismiss: () -> Unit) {
    val env = LocalAppEnvironment.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val model = remember(gateway) { PaywallViewModel(gateway) }
    val isSubscribed = env.subscriptions.isSubscribed()

    LaunchedEffect(gateway) { model.load() }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Icon(Icons.Filled.WorkspacePremium, null, tint = ProGold, modifier = Modifier.size(48.dp))
            Text(stringResource(R.string.pro_subscription_title), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text(stringResource(R.string.premium_description), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            Spacer(Modifier.height(16.dp))
            Column(
                Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), RoundedCornerShape(16.dp)).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                FeatureRow(Icons.AutoMirrored.Filled.ShowChart, Color(0xFF8E24AA), R.string.pro_feature_analytics_title, R.string.pro_feature_analytics_desc)
                FeatureRow(Icons.Filled.Savings, Color(0xFF2E7D32), R.string.pro_feature_deposits_title, R.string.pro_feature_deposits_desc)
                FeatureRow(Icons.Filled.Work, Color(0xFF00897B), R.string.pro_feature_portfolios_title, R.string.pro_feature_portfolios_desc)
                FeatureRow(Icons.Filled.Layers, Color(0xFF3949AB), R.string.pro_feature_strategies_title, R.string.pro_feature_strategies_desc)
                FeatureRow(Icons.Filled.ViewModule, Color(0xFFEF6C00), R.string.pro_feature_option_strategies_title, R.string.pro_feature_option_strategies_desc)
            }
            Spacer(Modifier.height(16.dp))
            when {
                model.isLoading -> Box(Modifier.padding(24.dp)) { CircularProgressIndicator() }
                isSubscribed -> {
                    Text(stringResource(R.string.pro_subscription_title_short), fontWeight = FontWeight.Bold, color = ProGold)
                    TextButton(onClick = { openUrl(context, gateway.manageSubscriptionUrl) }) { Text(stringResource(R.string.android_paywall_manage)) }
                }
                model.isUnavailable -> Text(stringResource(R.string.android_paywall_unavailable), style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
                else -> {
                    model.plans.forEach { plan -> PlanRow(plan, plan == model.selectedPlan) { model.selectedPlan = plan } }
                    Spacer(Modifier.height(8.dp))
                    Button(
                        enabled = !model.isBusy && model.selectedPlan != null,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            val activity = context.findActivity() ?: return@Button
                            scope.launch {
                                if (model.subscribe(activity)) {
                                    // Only a real purchase from this sheet, not a restore: a clean signal, as on iOS.
                                    env.analytics.log(AnalyticsEvent.SUBSCRIPTION_ACTIVATED)
                                    onDismiss()
                                }
                            }
                        },
                    ) { Text(stringResource(R.string.onboarding_promo_subscribe)) }
                    Text(
                        stringResource(R.string.android_paywall_disclosure),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
            }
            model.message?.let { Text(it.resolve(), style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 8.dp)) }
            Row(horizontalArrangement = Arrangement.Center) {
                if (!isSubscribed) {
                    TextButton(enabled = !model.isBusy, onClick = { scope.launch { if (model.restore()) onDismiss() } }) {
                        Text(stringResource(R.string.android_paywall_restore))
                    }
                }
                TextButton(onClick = { openUrl(context, PRIVACY_POLICY_URL) }) { Text(stringResource(R.string.action_privacy_policy)) }
            }
        }
    }
}

@Composable
private fun PlanRow(plan: SubscriptionPlan, selected: Boolean, onSelect: () -> Unit) {
    val price = when (plan.billingPeriod) {
        "P1M" -> stringResource(R.string.android_plan_month, plan.formattedPrice)
        "P1Y" -> stringResource(R.string.android_plan_year, plan.formattedPrice)
        else -> plan.formattedPrice
    }
    val trial = plan.freeTrialPeriod?.let(::trialDays)
    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .border(if (selected) 2.dp else 1.dp, if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(12.dp))
            .clickable(onClick = onSelect)
            .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = onSelect)
        Column {
            Text(price, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
            trial?.let { Text(stringResource(R.string.android_plan_trial, it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
}

@Composable
private fun FeatureRow(icon: ImageVector, tint: Color, title: Int, description: Int) {
    Row(verticalAlignment = Alignment.Top) {
        Box(Modifier.size(32.dp).background(tint.copy(alpha = 0.15f), RoundedCornerShape(8.dp)), contentAlignment = Alignment.Center) {
            Icon(icon, null, tint = tint, modifier = Modifier.size(18.dp))
        }
        Spacer(Modifier.width(12.dp))
        Column {
            Text(stringResource(title), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            Text(stringResource(description), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
