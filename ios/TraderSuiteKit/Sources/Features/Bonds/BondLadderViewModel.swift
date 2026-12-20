import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

// MARK: - Rung payload

/// One bond placed on a rung of a portfolio's ladder.
struct RungBond: Codable, Hashable {
    var symbol: String
    var displayName: String
    var maturityDate: Date?
    /// Dirty price per bond as a canonical string (the stored-Decimal round
    /// trip is lossy; strings are exact).
    var priceString: String
    /// True when the market price failed to load and `priceString` was seeded
    /// with the FACE VALUE instead — the editors mark such rows with a
    /// warning. Cleared once the user types a price. Optional so payloads
    /// saved before the field existed keep decoding (missing key -> nil).
    var isPriceFallback: Bool? = nil

    var price: Decimal? { Decimal(string: priceString) }
}

/// The feature-owned shape of `BondLadderEntity.rungsJSON`: bonds per rung.
typealias LadderRungs = [[RungBond]]

extension BondSummary {
    /// The CURRENT market price a strategy pre-fills for a bond picked from
    /// the market (percent of face -> money, plus the published НКД — what a
    /// buyer actually pays); nil when the price didn't load / the bond
    /// hasn't traded — the caller falls back to the face value and MARKS the
    /// row (`RungBond.isPriceFallback`).
    var strategyMarketPrice: Decimal? {
        guard let percent = lastPricePercent, percent > 0 else { return nil }
        return faceValue * percent / 100 + (accruedInterest ?? 0)
    }

    /// The rung/bucket seed for a picked bond, fallback-marked.
    var strategySeedBondPrice: (priceString: String, isFallback: Bool) {
        if let market = strategyMarketPrice {
            return (NSDecimalNumber(decimal: market).stringValue, false)
        }
        return (NSDecimalNumber(decimal: faceValue).stringValue, true)
    }
}

extension BondLadderEntity {
    /// Decoded rung payload, padded/trimmed to the grid size.
    func decodedRungs() -> LadderRungs {
        var decoded = (try? JSONDecoder().decode(LadderRungs.self, from: rungsJSON)) ?? []
        if decoded.count < rungCount {
            decoded.append(contentsOf: LadderRungs(repeating: [], count: rungCount - decoded.count))
        } else if decoded.count > rungCount {
            decoded = Array(decoded.prefix(rungCount))
        }
        return decoded
    }

    /// Every bond symbol seated on any rung — these cache rows must survive
    /// orphan purges even before the ladder is applied to the portfolio.
    var rungSymbols: Set<String> {
        Set(decodedRungs().flatMap { $0.map(\.symbol) })
    }
}

/// Rung-grid date math shared by creation and the editor.
enum LadderGrid {
    /// Moscow calendar, matching how ISS maturity dates are parsed.
    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        if let moscow = TimeZone(identifier: "Europe/Moscow") { calendar.timeZone = moscow }
        return calendar
    }

    /// Rung target dates: start + step·(i+1) months for i in 0..<count.
    static func targetDates(start: Date, stepMonths: Int, rungCount: Int) -> [Date] {
        (1...max(1, rungCount)).map { index in
            calendar.date(byAdding: .month, value: stepMonths * index, to: start) ?? start
        }
    }

    /// The rung whose target is closest to `date`, if within `tolerance` —
    /// used to seed a ladder from portfolio positions.
    static func nearestRung(
        for date: Date,
        targets: [Date],
        tolerance: TimeInterval
    ) -> Int? {
        let distances = targets.enumerated().map { ($0.offset, abs($0.element.timeIntervalSince(date))) }
        guard let best = distances.min(by: { $0.1 < $1.1 }), best.1 <= tolerance else {
            return nil
        }
        return best.0
    }
}

// MARK: - Strategy factory

/// Portfolio-building strategies. Each creates a derived plan from the
/// portfolio's positions; the ladder is the first one.
@MainActor
enum LadderStrategy {

    /// Rungs seeded from portfolio positions: each position lands on the rung
    /// nearest to its maturity (within half a step); positions maturing
    /// outside the grid stay unassigned. Prices seed from the position's
    /// purchase price, else the face value from the bond cache.
    static func seededRungs(
        positions: [BondPositionEntity],
        bondStore: BondStore,
        exchange: ExchangeID,
        start: Date,
        stepMonths: Int,
        rungCount: Int
    ) -> LadderRungs {
        var rungs = LadderRungs(repeating: [], count: rungCount)
        let targets = LadderGrid.targetDates(
            start: start, stepMonths: stepMonths, rungCount: rungCount
        )
        let tolerance = TimeInterval(stepMonths) * 30 * 86_400 / 2
        var seen: Set<String> = []
        for position in positions where position.quantity > 0 {
            guard seen.insert(position.symbol).inserted,
                  let bond = try? bondStore.bond(
                      symbol: position.symbol, exchangeIDRaw: exchange.rawValue
                  ),
                  let maturity = bond.maturityDate,
                  let rung = LadderGrid.nearestRung(
                      for: maturity, targets: targets, tolerance: tolerance
                  ) else { continue }
            let price = position.purchasePricePerBond > 0
                ? position.purchasePricePerBond
                : bond.faceValue
            rungs[rung].append(RungBond(
                symbol: position.symbol,
                displayName: position.displayName,
                maturityDate: maturity,
                priceString: NSDecimalNumber(decimal: price).stringValue
            ))
        }
        return rungs
    }

    /// Create THE ladder of a portfolio (one per portfolio), seeded from its
    /// positions.
    static func createLadder(
        for portfolio: BondPortfolioEntity,
        termYears: Int,
        stepMonths: Int,
        ladderStore: LadderStore,
        portfolioStore: PortfolioStore,
        bondStore: BondStore,
        now: Date = Date()
    ) -> BondLadderEntity? {
        let exchange = ExchangeID(rawValue: portfolio.exchangeIDRaw) ?? .moex
        let rungCount = max(1, termYears * 12 / max(1, stepMonths))
        let positions = (try? portfolioStore.positions(in: portfolio.id)) ?? []
        let rungs = seededRungs(
            positions: positions,
            bondStore: bondStore,
            exchange: exchange,
            start: now,
            stepMonths: stepMonths,
            rungCount: rungCount
        )
        let name = String.localizedStringWithFormat(
            NSLocalizedString("ladder_name_format", comment: ""), termYears, stepMonths
        )
        return try? ladderStore.create(
            exchangeIDRaw: portfolio.exchangeIDRaw,
            portfolioID: portfolio.id,
            name: name,
            startDate: now,
            stepMonths: stepMonths,
            rungCount: rungCount,
            rungsJSON: (try? JSONEncoder().encode(rungs)) ?? Data(),
            now: now
        )
    }
}

// MARK: - Ladder editor

/// Drives a portfolio's ladder: the budget, the rung grid with its bonds, the
/// rung picker's candidate filter and the per-rung allocation. The ladder is
/// a DRAFT — editing it never touches the portfolio until "apply".
@MainActor
@Observable
public final class LadderEditorViewModel {
    private let store: LadderStore
    private let portfolioStore: PortfolioStore
    private let bondStore: BondStore
    private let registry: ExchangeRegistry
    public let ladder: BondLadderEntity
    public let exchange: ExchangeID

    public var budgetText: String
    private(set) var rungs: LadderRungs
    public var errorMessage: String?

    /// Full market list for the rung picker, fetched once.
    private var marketList: [BondSummary]?
    public private(set) var isLoadingMarket = false

    public init(
        ladder: BondLadderEntity,
        store: LadderStore,
        portfolioStore: PortfolioStore,
        bondStore: BondStore,
        registry: ExchangeRegistry
    ) {
        self.ladder = ladder
        self.store = store
        self.portfolioStore = portfolioStore
        self.bondStore = bondStore
        self.registry = registry
        self.exchange = ExchangeID(rawValue: ladder.exchangeIDRaw) ?? .moex
        self.budgetText = ladder.budget > 0
            ? NSDecimalNumber(decimal: ladder.budget).stringValue
            : ""
        self.rungs = ladder.decodedRungs()
    }

    /// Target maturity date of every rung.
    public var targetDates: [Date] {
        LadderGrid.targetDates(
            start: ladder.startDate,
            stepMonths: ladder.stepMonths,
            rungCount: ladder.rungCount
        )
    }

    func bonds(inRung index: Int) -> [RungBond] {
        rungs.indices.contains(index) ? rungs[index] : []
    }

    /// Portfolio positions that landed on no rung — the user must SEE what
    /// the plan leaves out.
    public var unassignedPositions: [BondPositionEntity] {
        guard let portfolioID = ladder.portfolioID else { return [] }
        let seated = Set(rungs.flatMap { $0.map(\.symbol) })
        let positions = (try? portfolioStore.positions(in: portfolioID)) ?? []
        return positions.filter { $0.quantity > 0 && !seated.contains($0.symbol) }
    }

    // MARK: Mutations (all persisted immediately)

    public func setBudget(_ text: String) {
        budgetText = text
        ladder.budget = parseDecimal(text).map { max(0, $0) } ?? 0
        persist()
    }

    public func addBond(_ summary: BondSummary, toRung index: Int) {
        guard rungs.indices.contains(index) else { return }
        guard !rungs[index].contains(where: { $0.symbol == summary.symbol }) else { return }
        let seed = summary.strategySeedBondPrice
        rungs[index].append(RungBond(
            symbol: summary.symbol,
            displayName: summary.displayName,
            maturityDate: summary.maturityDate,
            priceString: seed.priceString,
            isPriceFallback: seed.isFallback ? true : nil
        ))
        // The cache row makes the bond's schedule fetchable once the ladder
        // is applied (holding-only: NOT a favorite).
        if (try? bondStore.bond(
            symbol: summary.symbol, exchangeIDRaw: exchange.rawValue
        )) == nil {
            _ = try? bondStore.add(
                exchangeIDRaw: exchange.rawValue,
                symbol: summary.symbol,
                isin: summary.isin ?? "",
                displayName: summary.displayName,
                currencyCode: summary.currencyCode,
                faceValue: summary.faceValue,
                couponValue: summary.couponValue,
                couponPercent: summary.couponPercent,
                couponPeriodDays: summary.couponPeriodDays ?? 0,
                nextCouponDate: summary.nextCouponDate,
                maturityDate: summary.maturityDate,
                offerDate: summary.offerDate,
                buybackPrice: summary.buybackPrice,
                accruedInterest: summary.accruedInterest,
                listingLevel: summary.listingLevel ?? 0,
                categoryRaw: summary.category?.rawValue ?? "",
                couponTypeRaw: summary.couponType?.rawValue,
                isFavorite: false
            )
        }
        persist()
    }

    public func removeBond(at bondIndex: Int, inRung rungIndex: Int) {
        guard rungs.indices.contains(rungIndex),
              rungs[rungIndex].indices.contains(bondIndex) else { return }
        rungs[rungIndex].remove(at: bondIndex)
        persist()
    }

    public func setPrice(_ text: String, bondIndex: Int, rungIndex: Int) {
        guard rungs.indices.contains(rungIndex),
              rungs[rungIndex].indices.contains(bondIndex) else { return }
        rungs[rungIndex][bondIndex].priceString = text
        // The user typed their own price — the fallback warning is stale.
        rungs[rungIndex][bondIndex].isPriceFallback = nil
        persist()
    }

    /// True when any seated bond still carries the face-value fallback price
    /// (market price failed to load) — the rungs section shows a warning.
    public var hasFallbackPrices: Bool {
        rungs.contains { $0.contains { $0.isPriceFallback == true } }
    }

    /// "Сбросить состояние": re-seed the rungs from the portfolio's CURRENT
    /// positions, discarding the draft's edits.
    public func resetToPortfolio() {
        guard let portfolioID = ladder.portfolioID else { return }
        let positions = (try? portfolioStore.positions(in: portfolioID)) ?? []
        rungs = LadderStrategy.seededRungs(
            positions: positions,
            bondStore: bondStore,
            exchange: exchange,
            start: ladder.startDate,
            stepMonths: ladder.stepMonths,
            rungCount: ladder.rungCount
        )
        persist()
    }

    /// Rungs with no bonds — their budget slice stays uninvested, which the
    /// apply confirmation must warn about.
    public var emptyRungCount: Int {
        rungs.filter(\.isEmpty).count
    }

    /// "Применить к портфелю": replace the portfolio's positions with the
    /// ladder's allocation — every seated bond gets its allocated quantity
    /// and rung price. Positions absent from the ladder are removed unless
    /// `keepingUnassigned` — the user chooses their fate in the confirmation.
    /// Requires a valid allocation (budget + prices).
    @discardableResult
    public func applyToPortfolio(keepingUnassigned: Bool = false, now: Date = Date()) -> Bool {
        guard let portfolioID = ladder.portfolioID, let output else { return false }
        do {
            var laddered: Set<String> = []
            for rung in output.rungAllocations {
                for (bond, quantity, _) in rung.entries {
                    laddered.insert(bond.symbol)
                    if quantity > 0 {
                        try portfolioStore.upsertPosition(
                            portfolioID: portfolioID,
                            exchangeIDRaw: exchange.rawValue,
                            symbol: bond.symbol,
                            displayName: bond.displayName,
                            quantity: quantity,
                            price: bond.price,
                            now: now
                        )
                    } else if let position = try portfolioStore.position(
                        symbol: bond.symbol, portfolioID: portfolioID
                    ) {
                        try portfolioStore.deletePosition(position)
                    }
                }
            }
            if !keepingUnassigned {
                for position in try portfolioStore.positions(in: portfolioID)
                where !laddered.contains(position.symbol) {
                    try portfolioStore.deletePosition(position)
                }
            }
            return true
        } catch {
            errorMessage = String(localized: "error_save_ladder")
            return false
        }
    }

    /// Remove the strategy. The positions stay; a strategy-managed portfolio
    /// converts to manual — without its strategy it would have no way to
    /// change its positions.
    @discardableResult
    public func deleteStrategy() -> Bool {
        do {
            try store.delete(ladder)
            if let portfolioID = ladder.portfolioID,
               let portfolio = try? portfolioStore.portfolio(id: portfolioID),
               portfolio.isStrategyManaged {
                try? portfolioStore.setStrategyManaged(portfolio, false)
            }
            return true
        } catch {
            errorMessage = String(localized: "error_save_ladder")
            return false
        }
    }

    private func persist() {
        ladder.rungsJSON = (try? JSONEncoder().encode(rungs)) ?? Data()
        do {
            try store.saveChanges()
        } catch {
            errorMessage = String(localized: "error_save_ladder")
        }
    }

    // MARK: Rung picker

    /// The rung picker's window: the strategy wants a bond maturing AT the
    /// rung, so candidates are pre-filtered to ±1 week around the target.
    static let pickerWindow: TimeInterval = 7 * 86_400

    /// Candidates for a rung: maturity within ±1 week of `target`, optionally
    /// narrowed by a text query, nearest to the target first.
    static func candidates(
        in bonds: [BondSummary],
        target: Date,
        query: String
    ) -> [BondSummary] {
        let trimmed = query.trimmingCharacters(in: .whitespaces).lowercased()
        return bonds
            .filter { bond in
                guard let maturity = bond.maturityDate,
                      abs(maturity.timeIntervalSince(target)) <= pickerWindow else {
                    return false
                }
                guard !trimmed.isEmpty else { return true }
                return bond.displayName.lowercased().contains(trimmed)
                    || bond.symbol.lowercased().contains(trimmed)
                    || (bond.isin?.lowercased().contains(trimmed) ?? false)
            }
            .sorted { lhs, rhs in
                let l = abs((lhs.maturityDate ?? .distantPast).timeIntervalSince(target))
                let r = abs((rhs.maturityDate ?? .distantPast).timeIntervalSince(target))
                return l == r ? lhs.displayName < rhs.displayName : l < r
            }
    }

    /// Candidates for the rung at `index` (see `candidates(in:target:query:)`).
    public func candidates(forRung index: Int, query: String) async -> [BondSummary] {
        let list = await loadMarketList()
        let targets = targetDates
        guard targets.indices.contains(index) else { return [] }
        return Self.candidates(in: list, target: targets[index], query: query)
    }

    private func loadMarketList() async -> [BondSummary] {
        if let marketList { return marketList }
        guard let provider = await registry.bondProvider(for: exchange) else {
            errorMessage = String(localized: "error_bonds_unavailable")
            return []
        }
        isLoadingMarket = true
        defer { isLoadingMarket = false }
        do {
            let list = try await provider.fetchBonds()
            marketList = list
            return list
        } catch {
            errorMessage = String(localized: "error_load_bonds")
            return []
        }
    }

    // MARK: Allocation

    public struct RungAllocation: Hashable {
        public let index: Int
        public let targetDate: Date
        /// (bond, quantity to buy, quantity × price).
        let entries: [(RungBond, Int, Decimal)]
        public let cost: Decimal

        public static func == (lhs: RungAllocation, rhs: RungAllocation) -> Bool {
            lhs.index == rhs.index && lhs.cost == rhs.cost
                && lhs.entries.map(\.0) == rhs.entries.map(\.0)
        }

        public func hash(into hasher: inout Hasher) {
            hasher.combine(index)
        }
    }

    public struct Output {
        public let rungAllocations: [RungAllocation]
        /// budget / rungCount — every rung's slice, including empty rungs.
        public let perRungBudget: Decimal
        public let totalCost: Decimal
        public let remainder: Decimal
    }

    /// nil until the budget parses, at least one rung holds a bond, and every
    /// placed bond has a valid price. The budget splits evenly across ALL
    /// rungs (an empty rung is an unfilled part of the plan, not a bonus for
    /// the others); within a rung its slice splits across the rung's bonds.
    public var output: Output? {
        guard let budget = parseDecimal(budgetText), budget > 0 else { return nil }
        guard rungs.contains(where: { !$0.isEmpty }) else { return nil }

        let perRung = budget / Decimal(ladder.rungCount)
        let targets = targetDates
        var allocations: [RungAllocation] = []
        var totalCost: Decimal = 0

        for (index, rungBonds) in rungs.enumerated() {
            guard !rungBonds.isEmpty else { continue }
            var unitCosts: [Decimal] = []
            for bond in rungBonds {
                guard let price = bond.price, price > 0 else { return nil }
                unitCosts.append(price)
            }
            guard let quantities = try? BondLadder.evenAllocation(
                budget: perRung, unitCosts: unitCosts
            ) else { return nil }
            let entries = zip(rungBonds, zip(quantities, unitCosts)).map { bond, pair in
                (bond, pair.0, Decimal(pair.0) * pair.1)
            }
            let cost = entries.reduce(Decimal(0)) { $0 + $1.2 }
            totalCost += cost
            allocations.append(RungAllocation(
                index: index,
                targetDate: targets.indices.contains(index) ? targets[index] : ladder.startDate,
                entries: entries,
                cost: cost
            ))
        }

        return Output(
            rungAllocations: allocations,
            perRungBudget: perRung,
            totalCost: totalCost,
            remainder: budget - totalCost
        )
    }
}
