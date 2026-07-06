import Foundation
import Observation
import Core
import ExchangeKit

/// Navigation value for the option card: the option plus the futures price
/// already typed on the chain screen (so it carries over).
public struct OptionCardInput: Hashable {
    public let option: OptionSummary
    public let futuresPriceText: String

    public init(option: OptionSummary, futuresPriceText: String = "") {
        self.option = option
        self.futuresPriceText = futuresPriceText
    }
}

/// Drives the option card. The user types the futures price and the option's
/// premium (both in price points, as quoted); the model answers with implied
/// volatility, greeks, the expiration breakeven, a "what if" estimate before
/// expiration, and risk-based position sizing.
///
/// Money conversion: premiums/strikes are in price points; 1 point =
/// stepPrice / minStep of exchange currency. Commissions and margins (ГО)
/// come from the exchange in currency already.
@MainActor
@Observable
public final class OptionCardViewModel {
    public let option: OptionSummary
    public let exchange: ExchangeID
    private let now: () -> Date

    // MARK: Inputs

    public var futuresPriceText = ""
    public var premiumText = ""
    /// `.long` = buy the option, `.short` = write it. Affects "what if" and sizing.
    public var direction: TradeDirection = .long
    /// Short sizing only: close if the premium rises to this level (points).
    public var stopPremiumText = ""
    public var riskChoice: RiskChoice = .preset(1)
    public var customRiskText = ""

    /// "What if" scenario inputs. Volatility defaults to the solved IV when blank.
    public var whatIfFuturesText = ""
    public var whatIfVolText = ""
    public var whatIfDaysText = ""

    public init(
        option: OptionSummary,
        exchange: ExchangeID,
        now: @escaping () -> Date = { .now }
    ) {
        self.option = option
        self.exchange = exchange
        self.now = now
    }

    // MARK: Time & units

    /// Expiry date math uses Europe/Moscow to match ISS dates (project rule).
    private static let moscowCalendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Moscow") ?? .current
        return calendar
    }()

    /// Whole days until the last trade date, or nil when the exchange gave none.
    public var daysToExpiry: Int? {
        guard let expiration = option.expiration else { return nil }
        let calendar = Self.moscowCalendar
        return calendar.dateComponents(
            [.day],
            from: calendar.startOfDay(for: now()),
            to: calendar.startOfDay(for: expiration)
        ).day
    }

    public var isExpired: Bool {
        guard let days = daysToExpiry else { return false }
        return days < 0
    }

    /// Money value of one price point: stepPrice / minStep. Nil on a broken spec.
    public var pointValue: Decimal? {
        guard option.minStep > 0, option.stepPrice > 0 else { return nil }
        return option.stepPrice / option.minStep
    }

    /// Effective risk as a whole percent (e.g. 2 for 2%), or nil if unset/invalid.
    public var riskWholePercent: Decimal? {
        switch riskChoice {
        case .preset(let percent): return percent
        case .custom: return parseDecimal(customRiskText)
        }
    }

    /// Seed the risk control from a deposit's stored fraction: snap to a preset
    /// when it matches one, otherwise switch to a custom value.
    public func applyDepositRisk(_ fraction: Decimal) {
        let whole = fraction * 100
        if LotCalcViewModel.presetRiskPercents.contains(whole) {
            riskChoice = .preset(whole)
        } else {
            riskChoice = .custom
            customRiskText = NSDecimalNumber(decimal: whole).stringValue
        }
    }

    // MARK: Futures price autofill

    /// Fetch the underlying futures quote and fill the price field with it —
    /// but only while the field is empty: a price typed by the user (or carried
    /// from the chain screen / a draft) always wins.
    public func autoFillFuturesPrice(using provider: any OptionChainProviding) async {
        guard futuresPriceText.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        guard let price = try? await provider.fetchUnderlyingPrice(symbol: option.underlyingSymbol),
              price > 0 else { return }
        // Re-check after the await — the user may have started typing.
        if futuresPriceText.trimmingCharacters(in: .whitespaces).isEmpty {
            futuresPriceText = NSDecimalNumber(decimal: price).stringValue
        }
    }

    // MARK: Model outputs (Black-76)

    public struct ModelOutput: Equatable {
        /// Implied volatility as a fraction (0.25 = 25%).
        public let impliedVol: Decimal
        public let greeks: OptionGreeks
        /// Futures price where the position breaks even at expiration.
        public let breakeven: Decimal
        /// The typed premium converted to exchange currency.
        public let premiumMoney: Decimal
    }

    public enum Outcome<Value: Equatable>: Equatable {
        case empty                 // not enough input yet
        case invalid(String)       // a message to show
        case value(Value)
    }

    public var analysis: Outcome<ModelOutput> {
        guard let futures = parseDecimal(futuresPriceText), futures > 0,
              let premium = parseDecimal(premiumText), premium > 0 else { return .empty }
        guard let pointValue else {
            return .invalid(String(localized: "error_invalid_contract_params"))
        }
        guard let days = daysToExpiry, days > 0 else {
            return .invalid(String(localized: "option_error_expired"))
        }
        let years = Decimal(days) / 365
        do {
            let vol = try ImpliedVolatility.solve(
                type: option.type,
                futures: futures,
                strike: option.strike,
                timeToExpiryYears: years,
                optionPrice: premium
            )
            let greeks = try Black76.greeks(
                type: option.type,
                futures: futures,
                strike: option.strike,
                timeToExpiryYears: years,
                volatility: vol
            )
            let breakeven = option.type == .call
                ? option.strike + premium
                : option.strike - premium
            return .value(ModelOutput(
                impliedVol: vol,
                greeks: greeks,
                breakeven: breakeven,
                premiumMoney: premium * pointValue
            ))
        } catch CalculationError.noSolution {
            return .invalid(String(localized: "option_error_premium_bounds"))
        } catch {
            return .invalid(String(localized: "error_calculation_failed"))
        }
    }

    // MARK: What if

    public struct WhatIfOutput: Equatable {
        public let profitPoints: Decimal
        public let profitMoney: Decimal
        /// Days left at the scenario moment; 0 = the expiration payoff.
        public let remainingDays: Int
    }

    /// P/L of one contract if the futures moves to the target, `whatIfDaysText`
    /// days pass, and volatility becomes `whatIfVolText` % (default: solved IV).
    public var whatIf: Outcome<WhatIfOutput> {
        guard case .value(let output) = analysis else { return .empty }
        guard let target = parseDecimal(whatIfFuturesText), target > 0 else { return .empty }
        guard let premium = parseDecimal(premiumText), let pointValue else { return .empty }
        guard let days = daysToExpiry else { return .empty }

        let volText = whatIfVolText.trimmingCharacters(in: .whitespaces)
        let vol: Decimal
        if volText.isEmpty {
            vol = output.impliedVol
        } else if let typed = parseDecimal(volText), typed > 0 {
            vol = typed / 100
        } else {
            return .invalid(String(localized: "option_error_whatif_vol"))
        }

        let elapsedText = whatIfDaysText.trimmingCharacters(in: .whitespaces)
        let elapsed = elapsedText.isEmpty ? 0 : Int(elapsedText)
        guard let elapsed, elapsed >= 0 else {
            return .invalid(String(localized: "option_error_whatif_days"))
        }

        let remaining = max(0, days - elapsed)
        let leg = OptionLeg(
            kind: .option(option.type, strike: option.strike),
            side: direction,
            premium: premium,
            quantity: 1
        )
        do {
            let points = try OptionScenario.profit(
                legs: [leg],
                futures: target,
                timeToExpiryYears: Decimal(remaining) / 365,
                volatility: vol
            )
            return .value(WhatIfOutput(
                profitPoints: points,
                profitMoney: points * pointValue,
                remainingDays: remaining
            ))
        } catch {
            return .invalid(String(localized: "error_calculation_failed"))
        }
    }

    // MARK: Sizing

    public struct SizingOutput: Equatable {
        public let result: PositionSizeResult
        /// Total initial margin (ГО) for the recommended contracts.
        public let totalMargin: Decimal
    }

    /// Risk-based contract count for the selected deposit. Long: the whole
    /// premium is at risk. Short: risk to the premium stop; the seller's ГО
    /// (IMNP) is required.
    public func sizing(depositBalance: Decimal?) -> Outcome<SizingOutput> {
        guard case .value(let output) = analysis, let pointValue else { return .empty }
        guard let depositBalance else {
            return .invalid(String(localized: "error_select_deposit"))
        }
        guard let whole = riskWholePercent, whole > 0 else {
            return .invalid(String(localized: "error_enter_risk"))
        }
        // Round trip: open + close. The exercise fee is not included — the
        // sizing models closing the position, not exercising it.
        let commission = option.exchangeFeePerSide * 2
        do {
            switch direction {
            case .long:
                let margin = option.marginBuy ?? 0
                let result = try OptionPositionSizing.long(
                    deposit: depositBalance,
                    riskPercent: whole / 100,
                    premiumPerContract: output.premiumMoney,
                    commissionRoundTripPerContract: commission,
                    marginPerContract: margin
                )
                let perContract = margin > 0 ? margin : output.premiumMoney
                return .value(SizingOutput(
                    result: result,
                    totalMargin: Decimal(result.recommendedLots) * perContract
                ))
            case .short:
                guard let marginSell = option.marginSell, marginSell > 0 else {
                    return .invalid(String(localized: "option_error_no_sell_margin"))
                }
                guard let stop = parseDecimal(stopPremiumText), stop > 0 else {
                    return .invalid(String(localized: "option_error_enter_stop"))
                }
                let result = try OptionPositionSizing.short(
                    deposit: depositBalance,
                    riskPercent: whole / 100,
                    premiumReceivedPerContract: output.premiumMoney,
                    stopPremiumPerContract: stop * pointValue,
                    commissionRoundTripPerContract: commission,
                    marginPerContract: marginSell
                )
                return .value(SizingOutput(
                    result: result,
                    totalMargin: Decimal(result.recommendedLots) * marginSell
                ))
            }
        } catch CalculationError.stopOnWrongSide {
            return .invalid(String(localized: "option_error_stop_above"))
        } catch CalculationError.nonPositiveDeposit {
            return .invalid(String(localized: "error_deposit_balance_positive"))
        } catch {
            return .invalid(String(localized: "error_calculation_failed"))
        }
    }

    // MARK: Draft persistence

    /// A snapshot of the current inputs, for saving between visits.
    var draft: OptionCalcDraft {
        OptionCalcDraft(
            isLong: direction == .long,
            futuresPriceText: futuresPriceText,
            premiumText: premiumText,
            stopPremiumText: stopPremiumText,
            risk: riskChoice,
            customRiskText: customRiskText,
            whatIfFuturesText: whatIfFuturesText,
            whatIfVolText: whatIfVolText,
            whatIfDaysText: whatIfDaysText
        )
    }

    /// Restore previously-saved inputs. A futures price freshly typed on the
    /// chain screen wins over the drafted one.
    func apply(_ draft: OptionCalcDraft, keepingFuturesPrice: Bool = false) {
        direction = draft.isLong ? .long : .short
        if !keepingFuturesPrice { futuresPriceText = draft.futuresPriceText }
        premiumText = draft.premiumText
        stopPremiumText = draft.stopPremiumText
        riskChoice = draft.risk
        customRiskText = draft.customRiskText
        whatIfFuturesText = draft.whatIfFuturesText
        whatIfVolText = draft.whatIfVolText
        whatIfDaysText = draft.whatIfDaysText
    }
}
