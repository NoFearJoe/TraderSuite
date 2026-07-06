import SwiftUI
import Core
import ExchangeKit

/// One family's option chain: a series (expiration) picker, an optional
/// futures price to center the chain, and the strike table — call | strike |
/// put. Tapping a side opens that option's card with the futures price
/// carried over.
struct OptionChainView: View {
    @Environment(AppEnvironment.self) private var env
    let family: String
    let exchange: ExchangeID
    @Binding var path: NavigationPath

    @State private var model: OptionChainViewModel

    init(family: String, exchange: ExchangeID, chain: [OptionSummary], path: Binding<NavigationPath>) {
        self.family = family
        self.exchange = exchange
        self._path = path
        self._model = State(initialValue: OptionChainViewModel(
            family: family, exchange: exchange, chain: chain
        ))
    }

    var body: some View {
        List {
            controlsSection
            strikesSection
        }
        .navigationTitle(Text(InstrumentArtwork.displayName(forFamily: family)))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .dismissKeyboardOnTap()
        .trackScreen(.optionChain)
        .task { await autoFillFuturesPrice() }
        // Another series may sit on another contract — refill (if still empty).
        .onChange(of: model.selectedExpiration) {
            Task { await autoFillFuturesPrice() }
        }
    }

    private func autoFillFuturesPrice() async {
        guard let provider = await env.registry.optionChainProvider(for: exchange) else { return }
        await model.autoFillFuturesPrice(using: provider)
    }

    // MARK: Series & futures price

    private var controlsSection: some View {
        Section {
            // Menu, not Picker: a Picker row next to a TextField only gets
            // long presses (the project's list gesture gotcha).
            HStack {
                Text("option_chain_series")
                Spacer()
                Menu {
                    ForEach(model.expirations, id: \.self) { date in
                        Button {
                            model.selectedExpiration = date
                        } label: {
                            if date == model.selectedExpiration {
                                Label(formatDate(date), systemImage: "checkmark")
                            } else {
                                Text(formatDate(date))
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(model.selectedExpiration.map(formatDate) ?? "—")
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.caption2)
                    }
                }
                .accessibilityIdentifier("optionChain.series")
            }
            DecimalField(
                String(localized: "option_chain_futures_price"),
                text: Bindable(model).futuresPriceText,
                prompt: String(localized: "option_placeholder_points"),
                accessibilityID: "optionChain.futuresPrice"
            )
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if let underlying = model.underlyingSymbol {
                    Text(String(
                        format: String(localized: "option_chain_underlying_format"),
                        underlying
                    ))
                }
                Text("option_chain_futures_footer")
            }
        }
    }

    // MARK: Strike table

    @ViewBuilder
    private var strikesSection: some View {
        let rows = model.rows
        if rows.isEmpty {
            Section {
                Text("option_chain_empty")
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
            }
        } else {
            Section {
                ForEach(rows) { row in
                    strikeRow(row)
                }
            } header: {
                HStack {
                    Text("option_chain_call")
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text("option_chain_strike")
                        .frame(maxWidth: .infinity, alignment: .center)
                    Text("option_chain_put")
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
            } footer: {
                Text("option_chain_margin_footer")
            }
        }
    }

    /// call | strike | put. The side cells show the buyer's margin (ГО) — the
    /// cash the exchange takes to hold that option; premiums are not quoted
    /// here (the app works from manually-entered prices on the card).
    private func strikeRow(_ row: OptionChainViewModel.StrikeRow) -> some View {
        let isATM = row.strike == model.atmStrike
        return HStack(spacing: 8) {
            sideCell(row.call, tint: .green)
            Text(formatDecimal(row.strike))
                .font(.subheadline.weight(isATM ? .bold : .semibold))
                .frame(maxWidth: .infinity, alignment: .center)
            sideCell(row.put, tint: .red)
        }
        .listRowBackground(isATM ? Color.accentColor.opacity(0.12) : nil)
        .accessibilityIdentifier("optionStrike.\(NSDecimalNumber(decimal: row.strike).stringValue)")
    }

    /// A tappable chip: tinted background + colored text so it reads as a
    /// button, not as plain table data (user feedback: the cells did not look
    /// pressable). Trader-conventional tints: calls green, puts red.
    @ViewBuilder
    private func sideCell(_ option: OptionSummary?, tint: Color) -> some View {
        if let option {
            Button {
                path.append(OptionCardInput(
                    option: option,
                    futuresPriceText: model.futuresPriceText
                ))
            } label: {
                Text(option.marginBuy.map {
                    formatMoney($0, currencyCode: exchange.currencyCode)
                } ?? "—")
                .font(.footnote.weight(.medium))
                .foregroundStyle(tint)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 7)
                .background(
                    tint.opacity(0.12),
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityIdentifier("optionCell.\(option.symbol)")
        } else {
            Text("—")
                .font(.footnote)
                .foregroundStyle(.tertiary)
                .frame(maxWidth: .infinity, alignment: .center)
        }
    }
}
