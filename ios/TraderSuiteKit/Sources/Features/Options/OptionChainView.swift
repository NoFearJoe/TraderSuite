import SwiftUI
import Core
import ExchangeKit

/// One underlying's option chain: a series (expiration) picker, an optional
/// underlying price to center the chain, and the strike table — call |
/// strike | put. The chain loads on demand (Cboe serves one heavy document
/// per underlying; MOEX slices its cached board). Tapping a side opens that
/// option's card with the price carried over.
struct OptionChainView: View {
    @Environment(AppEnvironment.self) private var env
    let underlying: OptionUnderlying
    let exchange: ExchangeID
    let optionsModel: OptionsViewModel
    @Binding var path: NavigationPath

    @State private var model: OptionChainViewModel?

    var body: some View {
        Group {
            if let model {
                ChainContent(model: model, exchange: exchange, path: $path)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text(chainTitle))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .trackScreen(.optionChain)
        .task {
            if model == nil {
                let chain = await optionsModel.loadChain(
                    family: underlying.family, exchange: exchange
                )
                let created = OptionChainViewModel(
                    family: underlying.family, exchange: exchange, chain: chain
                )
                model = created
                if let provider = await env.registry.optionChainProvider(for: exchange) {
                    await created.autoFillFuturesPrice(using: provider)
                }
            }
        }
    }

    private var chainTitle: String {
        let artwork = InstrumentArtwork.forFamily(underlying.family)
        return artwork.isFallback ? underlying.displayName : (artwork.title ?? underlying.displayName)
    }
}

// MARK: - Content

private struct ChainContent: View {
    @Environment(AppEnvironment.self) private var env
    @Bindable var model: OptionChainViewModel
    let exchange: ExchangeID
    @Binding var path: NavigationPath

    var body: some View {
        List {
            controlsSection
            strikesSection
        }
        .dismissKeyboardOnTap()
        // Another series may sit on another contract — refill (if still empty).
        .onChange(of: model.selectedExpiration) {
            Task {
                if let provider = await env.registry.optionChainProvider(for: exchange) {
                    await model.autoFillFuturesPrice(using: provider)
                }
            }
        }
    }

    // MARK: Series & underlying price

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
                                Label(formatDate(date, in: exchange.timeZone), systemImage: "checkmark")
                            } else {
                                Text(formatDate(date, in: exchange.timeZone))
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(model.selectedExpiration.map { formatDate($0, in: exchange.timeZone) } ?? "—")
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.caption2)
                    }
                }
                .accessibilityIdentifier("optionChain.series")
            }
            DecimalField(
                String(localized: "option_chain_futures_price"),
                text: $model.futuresPriceText,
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
                // MOEX cells show the buyer's margin; Cboe cells show the
                // delayed reference premium — say which.
                Text(exchange == .moex
                    ? "option_chain_margin_footer"
                    : "option_chain_premium_footer")
            }
        }
    }

    /// call | strike | put. MOEX cells show the buyer's margin (ГО), Cboe
    /// cells the delayed premium; premiums on the card stay typed manually.
    private func strikeRow(_ row: OptionChainViewModel.StrikeRow) -> some View {
        let isATM = row.strike == model.atmStrike
        return HStack(spacing: 8) {
            sideCell(row.call, tint: .green)
            Text(formatStrike(row.strike))
                .font(.subheadline.weight(isATM ? .bold : .semibold))
                .frame(maxWidth: .infinity, alignment: .center)
                // On the strike text, NOT the row: a row-level identifier
                // propagates to the cell buttons and hides their own.
                .accessibilityIdentifier("optionStrike.\(NSDecimalNumber(decimal: row.strike).stringValue)")
            sideCell(row.put, tint: .red)
        }
        .listRowBackground(isATM ? Color.accentColor.opacity(0.12) : nil)
    }

    /// A tappable chip: tinted background + colored text so it reads as a
    /// button, not as plain table data. Trader-conventional tints: calls
    /// green, puts red.
    @ViewBuilder
    private func sideCell(_ option: OptionSummary?, tint: Color) -> some View {
        if let option {
            Button {
                path.append(OptionCardInput(
                    option: option,
                    futuresPriceText: model.typedFuturesPriceText
                ))
            } label: {
                Text(cellText(option))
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

    private func cellText(_ option: OptionSummary) -> String {
        if let margin = option.marginBuy {
            return formatMoney(margin, currencyCode: exchange.currencyCode)
        }
        if let premium = option.referencePremium {
            return formatDecimal(premium)
        }
        return "—"
    }
}
