package com.mesterra.tradersuite.features.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.PanTool
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import com.mesterra.tradersuite.features.log
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsSource
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.AnalyticsEvent
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.R

/** Also linked from the paywall; must stay in sync with the stores' listings. */
internal const val PRIVACY_POLICY_URL = "https://nofearjoe.github.io/TraderSuite/privacy.html"
private const val SUPPORT_EMAIL = "mesterra.co@gmail.com"

/**
 * App settings: subscription (only where one is sold), sharing, rating, support and the privacy policy.
 * No terms-of-use row: iOS links Apple's standard EULA, which doesn't apply here.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen() {
    val env = LocalAppEnvironment.current
    val context = LocalContext.current
    var showPaywall by remember { mutableStateOf(false) }
    TrackScreen(AnalyticsScreen.SETTINGS)

    Scaffold(topBar = { TopAppBar(title = { Text(stringResource(R.string.settings_title)) }) }) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState())) {
            if (env.billing != null) {
                SettingsRow(Icons.Filled.WorkspacePremium, stringResource(R.string.section_subscription), iconTint = ProGold, onClick = { showPaywall = true }) {
                    Text(
                        stringResource(if (env.subscriptions.isSubscribed()) R.string.pro_subscription_title_short else R.string.no_subscribtion_title),
                        fontWeight = FontWeight.Bold,
                    )
                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null)
                }
                HorizontalDivider()
            }
            SettingsRow(Icons.Filled.Share, stringResource(R.string.action_share_app), onClick = {
                env.analytics.log(AnalyticsEvent.APP_SHARED)
                share(context, env.storeUrl)
            })
            SettingsRow(Icons.Filled.Star, stringResource(R.string.action_rate_app), onClick = {
                env.analytics.log(AnalyticsEvent.APP_RATED)
                openUrl(context, env.storeUrl)
            })
            SettingsRow(Icons.Filled.Email, stringResource(R.string.action_contact_support), onClick = {
                env.analytics.log(AnalyticsEvent.SUPPORT_CONTACTED)
                open(context, Intent(Intent.ACTION_SENDTO, "mailto:$SUPPORT_EMAIL".toUri()))
            })
            HorizontalDivider()
            SettingsRow(Icons.Filled.PanTool, stringResource(R.string.action_privacy_policy), onClick = { openUrl(context, PRIVACY_POLICY_URL) })
            FooterText("${stringResource(R.string.field_version)} ${env.appVersion}", Modifier.fillMaxWidth().padding(16.dp), textAlign = TextAlign.Center)
        }
    }
    if (showPaywall) PaywallSheet(AnalyticsSource.SETTINGS) { showPaywall = false }
}

internal fun openUrl(context: Context, url: String) = open(context, Intent(Intent.ACTION_VIEW, url.toUri()))

private fun share(context: Context, url: String) {
    open(context, Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url), null))
}

private fun open(context: Context, intent: Intent) {
    try {
        context.startActivity(intent)
    } catch (_: ActivityNotFoundException) {
        // Nothing on this device handles it (no mail app, say): the row just does nothing.
    }
}

@Composable
private fun SettingsRow(
    icon: ImageVector,
    title: String,
    iconTint: Color = MaterialTheme.colorScheme.primary,
    onClick: () -> Unit,
    trailing: @Composable () -> Unit = {},
) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = iconTint)
        Spacer(Modifier.width(16.dp))
        Text(title, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
        trailing()
    }
}
