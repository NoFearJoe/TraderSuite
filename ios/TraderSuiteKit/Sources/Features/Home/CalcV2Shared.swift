import SwiftUI

// MARK: - Shared building blocks of the redesigned (V2) calculator screens
//
// The lot-sizing and averaging calculators share one visual language: a big
// trailing result readout, trailing detail rows, rounded input cards and
// compact chips that show only the selected option.

/// A labeled price/quantity input card: caption on top, a big text field
/// beneath, on the rounded-card background.
struct CalcV2PriceField: View {
    let label: String
    @Binding var text: String
    let accessibilityID: String
    /// Whole-number input (lot counts) gets the number pad.
    var wholeNumbers = false
    /// Optional focus binding (the lot screen autofocuses its entry field).
    var focus: FocusState<Bool>.Binding?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            field
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity)
        .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    @ViewBuilder
    private var field: some View {
        let base = TextField("0", text: $text)
            .font(.title2.weight(.medium))
            .monospacedDigit()
            #if os(iOS)
            .keyboardType(wholeNumbers ? .numberPad : .decimalPad)
            #endif
            .accessibilityIdentifier(accessibilityID)
        if let focus {
            base.focused(focus)
        } else {
            base
        }
    }
}

/// A control's collapsed face: caption + the SELECTED value only. The
/// trailing icon hints the interaction: menus get the picker chevrons, a
/// tap-to-toggle control gets a swap icon.
struct CalcV2ChipLabel: View {
    let caption: LocalizedStringKey
    let value: String
    var icon = "chevron.up.chevron.down"
    var valueColor: Color = .primary

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(caption)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            HStack(spacing: 3) {
                Text(value)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(valueColor)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                Spacer(minLength: 0)
                Image(systemName: icon)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

/// One trailing detail row under the big result: secondary label, value right.
struct CalcV2DetailRow: View {
    let label: String
    let value: String

    init(_ label: String, _ value: String) {
        self.label = label
        self.value = value
    }

    var body: some View {
        HStack {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value).monospacedDigit()
        }
        .font(.subheadline)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
    }
}

/// An orange inline warning row (margin-limited, budget exhausted…).
struct CalcV2WarningRow: View {
    let text: LocalizedStringKey

    init(_ text: LocalizedStringKey) {
        self.text = text
    }

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "exclamationmark.triangle.fill")
            Text(text)
            Spacer(minLength: 0)
        }
        .font(.footnote)
        .foregroundStyle(.orange)
    }
}
