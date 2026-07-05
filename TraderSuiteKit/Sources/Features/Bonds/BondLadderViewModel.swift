import Foundation
import Observation
import Core
import ExchangeKit
import Persistence

// MARK: - Rung payload

/// One bond placed on a rung of a saved ladder.
struct RungBond: Codable, Hashable {
    var symbol: String
    var displayName: String
    var maturityDate: Date?
    /// Dirty price per bond as a canonical string (the stored-Decimal round
    /// trip is lossy; strings are exact).
    var priceString: String

    var price: Decimal? { Decimal(string: priceString) }
}

/// The feature-owned shape of `BondLadderEntity.rungsJSON`: bonds per rung.
typealias LadderRungs = [[RungBond]]

/// Rung-grid date math shared by the list (creation) and the editor.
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
    /// used to pre-fill a ladder from portfolio positions.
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

// MARK: - Saved-ladder list

/// Drives the ladder list: saved ladders plus the two creation flows
/// (pre-filled from the portfolio or blank). SwiftUI-free for unit testing.
@MainActor
@Observable
public final class LadderListViewModel {
    private let store: LadderStore
    private let bondStore: BondStore
    private let portfolioStore: PortfolioStore
    public let exchange: ExchangeID

    public private(set) var ladders: [BondLadderEntity] = []
    public var errorMessage: String?

    public init(
        store: LadderStore,
        bondStore: BondStore,
        portfolioStore: PortfolioStore,
        exchange: ExchangeID = .moex
    ) {
        self.store = store
        self.bondStore = bondStore
        self.portfolioStore = portfolioStore
        self.exchange = exchange
        reload()
    }

    public func reload() {
        do {
            ladders = try store.all(forExchange: exchange.rawValue)
        } catch {
            errorMessage = String(localized: "error_load_bonds")
        }
    }

    /// Create a ladder with a rung grid of `termYears` / `stepMonths`.
    /// `fromPortfolio: true` seats every position onto its nearest rung
    /// (within half a step); positions maturing outside the grid are skipped.
    @discardableResult
    public func createLadder(
        termYears: Int,
        stepMonths: Int,
        fromPortfolio: Bool,
        now: Date = Date()
    ) -> BondLadderEntity? {
        let rungCount = max(1, termYears * 12 / max(1, stepMonths))
        var rungs = LadderRungs(repeating: [], count: rungCount)

        if fromPortfolio {
            let targets = LadderGrid.targetDates(
                start: now, stepMonths: stepMonths, rungCount: rungCount
            )
            let tolerance = TimeInterval(stepMonths) * 30 * 86_400 / 2
            // Positions across ALL portfolios, one entry per bond.
            let positions = (try? portfolioStore.allPositions(forExchange: exchange.rawValue)) ?? []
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
        }

        do {
            // localizedStringWithFormat resolves the .stringsdict plural rules
            // ("1 год / 2 года / 5 лет") — plain String(format:) would not.
            let name = String.localizedStringWithFormat(
                NSLocalizedString("ladder_name_format", comment: ""), termYears, stepMonths
            )
            let ladder = try store.create(
                exchangeIDRaw: exchange.rawValue,
                name: name,
                startDate: now,
                stepMonths: stepMonths,
                rungCount: rungCount,
                rungsJSON: (try? JSONEncoder().encode(rungs)) ?? Data(),
                now: now
            )
            reload()
            return ladder
        } catch {
            errorMessage = String(localized: "error_save_ladder")
            return nil
        }
    }

    public func delete(_ ladder: BondLadderEntity) {
        do {
            try store.delete(ladder)
            reload()
        } catch {
            errorMessage = String(localized: "error_save_ladder")
        }
    }
}

// MARK: - Ladder editor

/// Drives one ladder: the budget, the rung grid with its bonds, the rung
/// picker's candidate filter and the per-rung allocation.
@MainActor
@Observable
public final class LadderEditorViewModel {
    private let store: LadderStore
    private let registry: ExchangeRegistry
    public let ladder: BondLadderEntity
    public let exchange: ExchangeID

    public var budgetText: String
    private(set) var rungs: LadderRungs
    public var errorMessage: String?

    /// Full market list for the rung picker, fetched once.
    private var marketList: [BondSummary]?
    public private(set) var isLoadingMarket = false

    public init(ladder: BondLadderEntity, store: LadderStore, registry: ExchangeRegistry) {
        self.ladder = ladder
        self.store = store
        self.registry = registry
        self.exchange = ExchangeID(rawValue: ladder.exchangeIDRaw) ?? .moex
        self.budgetText = ladder.budget > 0
            ? NSDecimalNumber(decimal: ladder.budget).stringValue
            : ""
        var decoded = (try? JSONDecoder().decode(LadderRungs.self, from: ladder.rungsJSON)) ?? []
        // The payload always matches the grid, even if the entity was edited elsewhere.
        if decoded.count < ladder.rungCount {
            decoded.append(contentsOf: LadderRungs(repeating: [], count: ladder.rungCount - decoded.count))
        } else if decoded.count > ladder.rungCount {
            decoded = Array(decoded.prefix(ladder.rungCount))
        }
        self.rungs = decoded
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

    // MARK: Mutations (all persisted immediately)

    public func setBudget(_ text: String) {
        budgetText = text
        ladder.budget = parseDecimal(text).map { max(0, $0) } ?? 0
        persist()
    }

    public func addBond(_ summary: BondSummary, toRung index: Int) {
        guard rungs.indices.contains(index) else { return }
        guard !rungs[index].contains(where: { $0.symbol == summary.symbol }) else { return }
        rungs[index].append(RungBond(
            symbol: summary.symbol,
            displayName: summary.displayName,
            maturityDate: summary.maturityDate,
            priceString: NSDecimalNumber(decimal: summary.faceValue).stringValue
        ))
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
        persist()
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
