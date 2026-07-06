import SwiftUI

/// A plain-language guide to everything on the option card, for users without
/// an options background: what the contract fields mean, what the Black-76
/// estimates are, how the what-if scenario and the position sizing work.
/// Presented as a sheet from the card's question-mark toolbar button.
struct OptionCardInfoView: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                section("option_info_overview_title", body: "option_info_overview_body", icon: "graduationcap")
                section("section_about_contract", body: "option_info_contract_body", icon: "doc.text")
                section("section_option_inputs", body: "option_info_inputs_body", icon: "square.and.pencil")
                section("section_option_model", body: "option_info_model_body", icon: "function")
                section("section_what_if", body: "option_info_whatif_body", icon: "arrow.triangle.branch")
                section("section_position_sizing", body: "option_info_sizing_body", icon: "scalemass")

                Section {
                    Text("option_info_disclaimer")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .listRowBackground(Color.clear)
                }
            }
            .navigationTitle(Text("option_info_title"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "action_done")) { dismiss() }
                }
            }
        }
        .trackScreen(.optionCardInfo)
        #if os(macOS)
        .frame(minWidth: 480, minHeight: 560)
        #endif
    }

    private func section(
        _ titleKey: String.LocalizationValue,
        body bodyKey: String.LocalizationValue,
        icon: String
    ) -> some View {
        Section {
            Text(String(localized: bodyKey))
                .font(.callout)
        } header: {
            Label(String(localized: titleKey), systemImage: icon)
        }
    }
}

#Preview {
    OptionCardInfoView()
        .environment(AppEnvironment.inMemory())
}
