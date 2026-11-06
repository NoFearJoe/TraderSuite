package com.mesterra.tradersuite.features.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Apartment
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.filled.Work
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.mesterra.tradersuite.exchange.BondCategory
import com.mesterra.tradersuite.features.BondReliability
import com.mesterra.tradersuite.features.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

/**
 * Runs up to the first suspension right here, on the caller's stack. A text field's state must change
 * before the frame ends, or typing fast loses characters and the cursor jumps; the write after it can
 * finish later.
 */
fun CoroutineScope.launchNow(block: suspend CoroutineScope.() -> Unit) {
    launch(start = CoroutineStart.UNDISPATCHED, block = block)
}

/** Locally-generated bond icon: no exchange publishes issuer artwork. */
@Composable
fun BondIcon(category: BondCategory?, displayName: String, symbol: String, modifier: Modifier = Modifier, size: Dp = 40.dp) {
    // Rows without a category: ОФЗ are recognizable by name or SECID prefix.
    val resolved = category ?: BondCategory.GOVERNMENT.takeIf { displayName.startsWith("ОФЗ") || symbol.startsWith("SU") }
    val (icon: ImageVector?, tint: Color) = when (resolved) {
        BondCategory.GOVERNMENT -> Icons.Filled.AccountBalance to Color(0xFF3F51B5)
        BondCategory.REGIONAL -> Icons.Filled.Apartment to Color(0xFF795548)
        BondCategory.CORPORATE -> Icons.Filled.Work to Color(0xFF009688)
        null -> null to Color(0xFF009688)
    }
    Box(modifier.size(size).clip(RoundedCornerShape(size * 0.25f)).background(tint), contentAlignment = Alignment.Center) {
        if (icon != null) {
            Icon(icon, null, tint = Color.White, modifier = Modifier.size(size * 0.55f))
        } else {
            Text(displayName.take(1).uppercase(), color = Color.White, fontWeight = FontWeight.SemiBold)
        }
    }
}

/** A row of three stars: [stars] are filled yellow, the rest stay dimmed. */
@Composable
fun ReliabilityStars(stars: Int, size: Dp = 12.dp) {
    val description = stringResource(R.string.bond_reliability_accessibility, stars, BondReliability.MAX_STARS)
    Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        repeat(BondReliability.MAX_STARS) { index ->
            Icon(
                Icons.Filled.Star,
                if (index == 0) description else null,
                tint = if (index < stars) Color(0xFFFBC02D) else MaterialTheme.colorScheme.outlineVariant,
                modifier = Modifier.size(size),
            )
        }
    }
}

/** A section title in a scrolling form. */
@Composable
fun SectionTitle(title: String, modifier: Modifier = Modifier) {
    Text(
        title,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = modifier.padding(top = 16.dp, bottom = 4.dp),
    )
}

/** Small explanatory text under a section. */
@Composable
fun FooterText(text: String, modifier: Modifier = Modifier, textAlign: TextAlign? = null) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = textAlign, modifier = modifier.padding(top = 4.dp))
}

@Composable
fun ErrorText(text: String, modifier: Modifier = Modifier) {
    Text(text, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = modifier.padding(vertical = 4.dp))
}

@Composable
fun WarningLabel(text: String, modifier: Modifier = Modifier) {
    Row(modifier.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Filled.Warning, null, tint = WarningOrange, modifier = Modifier.size(16.dp).padding(end = 2.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = WarningOrange, modifier = Modifier.padding(start = 4.dp))
    }
}

/** A labeled field for a number. */
@Composable
fun NumberField(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    keyboardType: KeyboardType = KeyboardType.Decimal,
    suffix: String? = null,
    placeholder: String? = null,
    onChange: (String) -> Unit,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        // In the label, not as a placeholder: it's the value a blank field means, and a placeholder
        // only shows once the field has focus.
        label = { Text(if (placeholder != null && value.isEmpty()) "$label: $placeholder" else label, maxLines = 1) },
        suffix = suffix?.let { { Text(it) } },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
        modifier = modifier.fillMaxWidth(),
    )
}

/** A value with − and + around it, like iOS's Stepper. */
@Composable
fun StepperRow(title: String, value: Int, range: IntRange, step: Int = 1, onChange: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        IconButton(onClick = { onChange((value - step).coerceIn(range)) }, enabled = value > range.first) {
            Icon(Icons.Filled.Remove, null)
        }
        IconButton(onClick = { onChange((value + step).coerceIn(range)) }, enabled = value < range.last) {
            Icon(Icons.Filled.Add, null)
        }
    }
}

/** Asks for one line of text, e.g. a portfolio's name. */
@Composable
fun TextInputDialog(
    title: String,
    initial: String,
    placeholder: String,
    confirm: String,
    message: String? = null,
    onDismiss: () -> Unit,
    onConfirm: (String) -> Unit,
) {
    var text by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (message != null) Text(message, style = MaterialTheme.typography.bodyMedium)
                OutlinedTextField(value = text, onValueChange = { text = it }, placeholder = { Text(placeholder) }, singleLine = true)
            }
        },
        confirmButton = {
            TextButton(onClick = {
                onConfirm(text)
                onDismiss()
            }) { Text(confirm) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.portfolio_alert_cancel)) } },
    )
}

/** A confirmation with a destructive action. */
@Composable
fun ConfirmDialog(title: String, message: String, confirm: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(message) },
        confirmButton = {
            TextButton(onClick = {
                onDismiss()
                onConfirm()
            }) { Text(confirm, color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.portfolio_alert_cancel)) } },
    )
}

/** A strategy's description, which can run long. */
@Composable
fun InfoDialog(title: String, paragraphs: List<String>, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                paragraphs.forEach { Text(it, style = MaterialTheme.typography.bodyMedium) }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.action_done)) } },
    )
}

/** Fills the width with a little side margin: the forms' common column. */
val FormModifier: Modifier get() = Modifier.fillMaxWidth().padding(horizontal = 16.dp)
