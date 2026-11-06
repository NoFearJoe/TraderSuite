package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.CompareArrows
import androidx.compose.material.icons.automirrored.filled.ListAlt
import androidx.compose.material.icons.automirrored.filled.ShowChart
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Calculate
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Functions
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Percent
import androidx.compose.material.icons.filled.PieChart
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.ScatterPlot
import androidx.compose.material.icons.filled.TableChart
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.mesterra.tradersuite.features.TrackScreen
import com.mesterra.tradersuite.features.AnalyticsScreen
import com.mesterra.tradersuite.features.AppTab
import com.mesterra.tradersuite.features.LocalAppEnvironment
import com.mesterra.tradersuite.features.R
import kotlinx.coroutines.launch

private val FuturesTint = Color(0xFF1E88E5)
private val BondsTint = Color(0xFF43A047)
private val OptionsTint = Color(0xFFFB8C00)

private class Feature(val icon: ImageVector, val title: Int, val description: Int)
private class AssetPage(val icon: ImageVector, val tint: Color, val title: Int, val subtitle: Int, val features: List<Feature>)

private val ASSET_PAGES = listOf(
    AssetPage(
        Icons.AutoMirrored.Filled.ShowChart, FuturesTint, R.string.onboarding_futures_title, R.string.onboarding_futures_subtitle,
        listOf(
            Feature(Icons.Filled.Functions, R.string.onboarding_futures_calc_title, R.string.onboarding_futures_calc_desc),
            Feature(Icons.AutoMirrored.Filled.CompareArrows, R.string.onboarding_futures_avg_title, R.string.onboarding_futures_avg_desc),
            Feature(Icons.AutoMirrored.Filled.ListAlt, R.string.onboarding_futures_journal_title, R.string.onboarding_futures_journal_desc),
        ),
    ),
    AssetPage(
        Icons.Filled.AccountBalance, BondsTint, R.string.onboarding_bonds_title, R.string.onboarding_bonds_subtitle,
        listOf(
            Feature(Icons.Filled.PieChart, R.string.onboarding_bonds_portfolio_title, R.string.onboarding_bonds_portfolio_desc),
            Feature(Icons.Filled.Percent, R.string.onboarding_bonds_yield_title, R.string.onboarding_bonds_yield_desc),
            Feature(Icons.Filled.CalendarMonth, R.string.onboarding_bonds_calendar_title, R.string.onboarding_bonds_calendar_desc),
        ),
    ),
    AssetPage(
        Icons.Filled.ScatterPlot, OptionsTint, R.string.onboarding_options_title, R.string.onboarding_options_subtitle,
        listOf(
            Feature(Icons.Filled.TableChart, R.string.onboarding_options_board_title, R.string.onboarding_options_board_desc),
            Feature(Icons.Filled.Calculate, R.string.onboarding_options_model_title, R.string.onboarding_options_model_desc),
            Feature(Icons.Filled.Layers, R.string.onboarding_options_strategy_title, R.string.onboarding_options_strategy_desc),
        ),
    ),
)

/**
 * First-launch tutorial: intro, one page per asset class, the promo (only where there's something to
 * sell and it isn't bought yet), and a closing question whose answer picks the landing tab. Indices are
 * derived, so a purchase mid-flow, which removes the promo, keeps them valid.
 */
@Composable
fun OnboardingScreen(onFinish: () -> Unit) {
    TrackScreen(AnalyticsScreen.ONBOARDING)
    val env = LocalAppEnvironment.current
    val scope = rememberCoroutineScope()
    val showsPromo = env.billing != null && !env.subscriptions.isSubscribed()
    val promoIndex = 1 + ASSET_PAGES.size
    val questionIndex = promoIndex + if (showsPromo) 1 else 0
    val pageCount = questionIndex + 1
    val pager = rememberPagerState { pageCount }
    var preferred by remember { mutableStateOf<AppTab?>(null) }
    var showPaywall by remember { mutableStateOf(false) }
    val isPromo = showsPromo && pager.currentPage == promoIndex
    val isLast = pager.currentPage == questionIndex
    val goToQuestion: () -> Unit = { scope.launch { pager.animateScrollToPage(questionIndex) } }

    Surface(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().safeDrawingPadding()) {
            Row(Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 8.dp), horizontalArrangement = Arrangement.End) {
                if (!isLast) TextButton(onClick = goToQuestion) { Text(stringResource(R.string.onboarding_skip)) }
            }
            HorizontalPager(pager, Modifier.weight(1f)) { page ->
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    when {
                        page == 0 -> IntroPage()
                        page <= ASSET_PAGES.size -> AssetPageView(ASSET_PAGES[page - 1])
                        showsPromo && page == promoIndex -> PromoPage(goToQuestion)
                        else -> QuestionPage(preferred) { preferred = it }
                    }
                }
            }
            Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    repeat(pageCount) { index ->
                        val color = if (index == pager.currentPage) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
                        Box(Modifier.size(8.dp).clip(CircleShape).background(color))
                    }
                }
                Spacer(Modifier.height(16.dp))
                Button(
                    enabled = !isLast || preferred != null,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        when {
                            isPromo -> showPaywall = true
                            isLast -> {
                                preferred?.let { env.router.selectedTab = it }
                                onFinish()
                            }
                            else -> scope.launch { pager.animateScrollToPage(pager.currentPage + 1) }
                        }
                    },
                ) {
                    Text(
                        stringResource(
                            when {
                                isPromo -> R.string.onboarding_promo_subscribe
                                isLast -> R.string.onboarding_start
                                else -> R.string.onboarding_next
                            },
                        ),
                    )
                }
            }
        }
    }
    if (showPaywall) PaywallSheet(source = null) { showPaywall = false }
}

@Composable
private fun IntroPage() {
    Spacer(Modifier.height(32.dp))
    Image(painterResource(R.drawable.onboarding_appicon), null, Modifier.size(120.dp).clip(RoundedCornerShape(26.dp)))
    Spacer(Modifier.height(24.dp))
    Text(stringResource(R.string.onboarding_intro_title), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
    Spacer(Modifier.height(12.dp))
    Text(stringResource(R.string.onboarding_intro_body), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
}

@Composable
private fun AssetPageView(page: AssetPage) {
    Spacer(Modifier.height(16.dp))
    Icon(page.icon, null, tint = page.tint, modifier = Modifier.size(64.dp))
    Spacer(Modifier.height(16.dp))
    Text(stringResource(page.title), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
    Spacer(Modifier.height(8.dp))
    Text(stringResource(page.subtitle), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    Spacer(Modifier.height(24.dp))
    page.features.forEach { feature ->
        Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(40.dp).background(page.tint.copy(alpha = 0.15f), RoundedCornerShape(10.dp)), contentAlignment = Alignment.Center) {
                Icon(feature.icon, null, tint = page.tint, modifier = Modifier.size(22.dp))
            }
            Spacer(Modifier.width(14.dp))
            Column {
                Text(stringResource(feature.title), style = MaterialTheme.typography.titleSmall)
                Text(stringResource(feature.description), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun PromoPage(onContinueFree: () -> Unit) {
    Spacer(Modifier.height(32.dp))
    Icon(Icons.Filled.WorkspacePremium, null, tint = ProGold, modifier = Modifier.size(72.dp))
    Spacer(Modifier.height(16.dp))
    Text(stringResource(R.string.onboarding_promo_question), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
    Spacer(Modifier.height(8.dp))
    Text(stringResource(R.string.onboarding_promo_subtitle), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    Spacer(Modifier.height(16.dp))
    TextButton(onClick = onContinueFree) { Text(stringResource(R.string.onboarding_promo_continue)) }
}

@Composable
private fun QuestionPage(selected: AppTab?, onSelect: (AppTab) -> Unit) {
    Spacer(Modifier.height(32.dp))
    Text(stringResource(R.string.onboarding_instrument_question), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
    Spacer(Modifier.height(24.dp))
    listOf(
        Triple(AppTab.FUTURES, R.string.tab_futures, FuturesTint),
        Triple(AppTab.BONDS, R.string.tab_bonds, BondsTint),
        Triple(AppTab.OPTIONS, R.string.tab_options, OptionsTint),
    ).forEach { (tab, title, tint) ->
        val isSelected = selected == tab
        Row(
            Modifier
                .fillMaxWidth()
                .padding(vertical = 6.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f))
                .border(2.dp, if (isSelected) MaterialTheme.colorScheme.primary else Color.Transparent, RoundedCornerShape(14.dp))
                .clickable { onSelect(tab) }
                .padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(tab.icon, null, tint = tint)
            Spacer(Modifier.width(14.dp))
            Text(stringResource(title), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
            Icon(
                if (isSelected) Icons.Filled.CheckCircle else Icons.Filled.RadioButtonUnchecked,
                null,
                tint = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
            )
        }
    }
}
