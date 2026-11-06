package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ShowChart
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.AttachMoney
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CurrencyBitcoin
import androidx.compose.material.icons.filled.CurrencyPound
import androidx.compose.material.icons.filled.CurrencyYen
import androidx.compose.material.icons.filled.Diamond
import androidx.compose.material.icons.filled.Eco
import androidx.compose.material.icons.filled.Euro
import androidx.compose.material.icons.filled.LocalFireDepartment
import androidx.compose.material.icons.filled.Stars
import androidx.compose.material.icons.filled.ViewInAr
import androidx.compose.material.icons.filled.WaterDrop
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.mesterra.tradersuite.exchange.ExchangeID
import com.mesterra.tradersuite.features.ArtworkGlyph
import com.mesterra.tradersuite.features.CompactScale
import com.mesterra.tradersuite.features.InstrumentArtwork
import com.mesterra.tradersuite.features.R
import com.mesterra.tradersuite.features.UiText
import com.mesterra.tradersuite.features.compactScaled
import com.mesterra.tradersuite.features.formatCompactNumber
import java.math.BigDecimal

val ProfitGreen = Color(0xFF2E9E4F)
val LossRed = Color(0xFFD93A3A)
val WarningOrange = Color(0xFFE08600)
val ProGold = Color(0xFFD4AF37)

@Composable
@ReadOnlyComposable
fun UiText.resolve(): String = stringResource(id, *args.toTypedArray())

/** Green for a gain, red for a loss, the regular text colour at zero. */
@Composable
@ReadOnlyComposable
fun profitColor(value: BigDecimal): Color = when {
    value.signum() > 0 -> ProfitGreen
    value.signum() < 0 -> LossRed
    else -> MaterialTheme.colorScheme.onSurface
}

/** Money squeezed into a chip: no currency code, one decimal at most, К/М past a thousand. */
@Composable
@ReadOnlyComposable
fun compactMoney(amount: BigDecimal): String {
    val (value, scale) = compactScaled(amount)
    val text = formatCompactNumber(value)
    return when (scale) {
        CompactScale.NONE -> text
        CompactScale.THOUSAND -> text + stringResource(R.string.compact_thousands)
        CompactScale.MILLION -> text + stringResource(R.string.compact_millions)
    }
}

private val ArtworkGlyph.icon: ImageVector
    get() = when (this) {
        ArtworkGlyph.OIL -> Icons.Filled.WaterDrop
        ArtworkGlyph.GAS -> Icons.Filled.LocalFireDepartment
        ArtworkGlyph.METAL -> Icons.Filled.Stars
        ArtworkGlyph.BITCOIN -> Icons.Filled.CurrencyBitcoin
        ArtworkGlyph.ETHER -> Icons.Filled.Diamond
        ArtworkGlyph.DOLLAR -> Icons.Filled.AttachMoney
        ArtworkGlyph.EURO -> Icons.Filled.Euro
        ArtworkGlyph.YEN -> Icons.Filled.CurrencyYen
        ArtworkGlyph.POUND -> Icons.Filled.CurrencyPound
        ArtworkGlyph.CHART_LINE -> Icons.AutoMirrored.Filled.ShowChart
        ArtworkGlyph.CHART_BAR -> Icons.Filled.BarChart
        ArtworkGlyph.BANK -> Icons.Filled.AccountBalance
        ArtworkGlyph.ORE -> Icons.Filled.ViewInAr
        ArtworkGlyph.CROP -> Icons.Filled.Eco
    }

/** The instrument's icon: generated from its family, a letter for unknown ones. */
@Composable
fun InstrumentIcon(family: String, modifier: Modifier = Modifier, size: Dp = 40.dp) {
    val artwork = InstrumentArtwork.forFamily(family)
    Box(
        modifier
            .size(size)
            .clip(RoundedCornerShape(size * 0.25f))
            .background(Color(artwork.tint.argb)),
        contentAlignment = Alignment.Center,
    ) {
        if (artwork.isFallback) {
            Text(family.take(1).uppercase(), color = Color.White, fontWeight = FontWeight.SemiBold)
        } else {
            Icon(artwork.glyph.icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(size * 0.55f))
        }
    }
}

/** The name of a family: the friendly one when known, else the code. */
@Composable
@ReadOnlyComposable
fun familyDisplayName(family: String): String =
    InstrumentArtwork.forFamily(family).title?.let { stringResource(it) } ?: family

/** The current exchange's flag + name, tappable to switch among [options]. */
@Composable
fun ExchangeMenu(selected: ExchangeID, options: List<ExchangeID>, onSelect: (ExchangeID) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { expanded = true }, enabled = options.size > 1) {
            Text("${selected.flag} ${selected.displayName}", fontWeight = FontWeight.SemiBold)
            Icon(Icons.Filled.ArrowDropDown, contentDescription = null)
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            options.forEach { exchange ->
                DropdownMenuItem(
                    text = { Text("${exchange.flag} ${exchange.displayName}") },
                    trailingIcon = { if (exchange == selected) Icon(Icons.Filled.Check, null) },
                    onClick = {
                        expanded = false
                        onSelect(exchange)
                    },
                )
            }
        }
    }
}

/** A centered empty-state placeholder: title and an optional description. */
@Composable
fun EmptyState(icon: ImageVector, title: String, modifier: Modifier = Modifier, description: String? = null) {
    Column(
        modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 48.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(48.dp))
        Text(title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        if (description != null) {
            Text(
                description,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/** A compact "PRO" capsule marking a subscription-only entry point while it's locked. */
@Composable
fun ProBadge() {
    Row(
        Modifier
            .clip(RoundedCornerShape(50))
            .background(WarningOrange)
            .padding(horizontal = 7.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Filled.WorkspacePremium, null, tint = Color.White, modifier = Modifier.size(10.dp))
        androidx.compose.foundation.layout.Spacer(Modifier.width(3.dp))
        Text("PRO", color = Color.White, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Black)
    }
}

/** A label with its value on the right. */
@Composable
fun ResultRow(label: String, value: String, modifier: Modifier = Modifier, valueColor: Color = Color.Unspecified) {
    Row(modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        Text(value, style = MaterialTheme.typography.bodyMedium, color = valueColor, textAlign = TextAlign.End)
    }
}
