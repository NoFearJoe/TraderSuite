import SwiftUI

/// A right-aligned labeled numeric text field, used across the calc/averaging
/// forms. Decimal keypad on iOS.
struct DecimalField: View {
    let title: String
    @Binding var text: String
    /// Placeholder shown in the empty field — use it to hint the expected
    /// value/unit (e.g. "0 пт"). Falls back to the title.
    var prompt: String?
    /// Stable identifier for UI tests (the localized title isn't reliable across
    /// languages). Falls back to the title when unset.
    var accessibilityID: String?

    init(_ title: String, text: Binding<String>, prompt: String? = nil, accessibilityID: String? = nil) {
        self.title = title
        self._text = text
        self.prompt = prompt
        self.accessibilityID = accessibilityID
    }

    var body: some View {
        HStack {
            Text(title)
            Spacer()
            TextField(prompt ?? title, text: $text)
                .multilineTextAlignment(.trailing)
                #if os(iOS)
                .keyboardType(.decimalPad)
                #endif
                .accessibilityIdentifier(accessibilityID ?? title)
        }
    }
}

extension View {
    /// Dismiss the software keyboard when the user taps a non-interactive area
    /// of this view (form background, plain rows). Interactive controls keep
    /// receiving their taps. No-op on macOS, which has no software keyboard.
    @ViewBuilder
    func dismissKeyboardOnTap() -> some View {
        #if os(iOS)
        onTapGesture {
            UIApplication.shared.sendAction(
                #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil
            )
        }
        #else
        self
        #endif
    }
}

/// A label/value row for result sections.
struct ResultRow: View {
    let title: String
    let value: String

    init(_ title: String, _ value: String) {
        self.title = title
        self.value = value
    }

    var body: some View {
        HStack {
            Text(title)
            Spacer()
            Text(value)
                .foregroundStyle(.secondary)
                // Long values wrap (e.g. "date · amount" in summaries) — keep
                // the whole block glued to the trailing edge.
                .multilineTextAlignment(.trailing)
        }
    }
}
