import SwiftUI
import Core
import ExchangeKit
import Persistence

// MARK: - Portfolio list (root)

/// The portfolios of the bonds tab: any number of named portfolios, each with
/// its own positions and payment calendar. "+" creates one; tapping opens it.
struct BondPortfolioView: View {
    @Environment(AppEnvironment.self) private var env
    @State private var model: PortfolioListViewModel?
    @State private var showCreateAlert = false
    @State private var newName = ""
    @State private var presentedPortfolio: BondPortfolioEntity?

    var body: some View {
        Group {
            if let model {
                portfolioList(model)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text("portfolios_title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    newName = ""
                    showCreateAlert = true
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel(Text("portfolios_create_title"))
                .accessibilityIdentifier("portfolios.add")
            }
        }
        .alert(Text("portfolios_create_title"), isPresented: $showCreateAlert) {
            TextField(String(localized: "portfolios_name_placeholder"), text: $newName)
            Button(String(localized: "ladder_setup_create")) {
                if let created = model?.create(name: newName) {
                    presentedPortfolio = created
                }
            }
            Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
        }
        .navigationDestination(item: $presentedPortfolio) { portfolio in
            PortfolioDetailView(portfolio: portfolio)
        }
        .trackScreen(.bondPortfolios)
        .task {
            if model == nil {
                model = PortfolioListViewModel(store: env.portfolios)
            }
        }
        .onAppear { model?.reload() }
    }

    @ViewBuilder
    private func portfolioList(_ model: PortfolioListViewModel) -> some View {
        if model.portfolios.isEmpty {
            ContentUnavailableView {
                Label(String(localized: "portfolios_empty_title"), systemImage: "briefcase")
            } description: {
                Text("portfolios_empty_description")
            }
        } else {
            List {
                if let error = model.errorMessage {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
                ForEach(model.portfolios, id: \.id) { portfolio in
                    Button {
                        presentedPortfolio = portfolio
                    } label: {
                        portfolioRow(model, portfolio)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("portfolios.row.\(portfolio.id.uuidString)")
                }
                .onDelete { offsets in
                    let items = model.portfolios
                    for index in offsets where items.indices.contains(index) {
                        model.delete(items[index])
                    }
                }
            }
        }
    }

    private func portfolioRow(
        _ model: PortfolioListViewModel,
        _ portfolio: BondPortfolioEntity
    ) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(portfolio.name).font(.headline)
                Text(String(
                    format: String(localized: "portfolios_positions_format"),
                    model.positionCount(portfolio)
                ))
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer()
            let cost = model.totalCost(portfolio)
            if cost > 0 {
                Text(formatMoney(cost, currencyCode: model.exchange.currencyCode))
                    .foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
    }
}

// MARK: - Portfolio detail

/// Screens pushed from the tool buttons under the summary.
private enum PortfolioTool: String, Hashable {
    case calendar
}

/// One portfolio: summary, the payment-calendar tool, and the positions
/// (quantity + purchase price per bond).
private struct PortfolioDetailView: View {
    @Environment(AppEnvironment.self) private var env
    let portfolio: BondPortfolioEntity
    @State private var model: BondPortfolioViewModel?
    @State private var showAddBond = false

    var body: some View {
        Group {
            if let model {
                PortfolioContent(model: model)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(portfolio.name)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    showAddBond = true
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel(Text("portfolio_add_title"))
                .accessibilityIdentifier("portfolio.add")
            }
        }
        .sheet(isPresented: $showAddBond) {
            if let model {
                PortfolioAddBondView(model: model)
            }
        }
        .trackScreen(.bondPortfolio)
        .task {
            if model == nil {
                let created = BondPortfolioViewModel(
                    portfolio: portfolio,
                    store: env.portfolios,
                    bondStore: env.bonds,
                    registry: env.registry
                )
                model = created
                await created.loadMissingSchedules()
            }
        }
    }
}

/// How the payment calendar is rendered. The calendar grid is the default.
private enum PortfolioDisplayMode: String, CaseIterable {
    case calendar
    case list
}

private struct PortfolioContent: View {
    @Bindable var model: BondPortfolioViewModel
    /// Programmatic pushes: `NavigationLink`s inside rows with text fields
    /// lose plain taps to the gesture system (only long presses land), so
    /// rows are plain `Button`s driving these.
    @State private var presentedDetail: BondDetail?
    @State private var presentedTool: PortfolioTool?

    var body: some View {
        if model.positions.isEmpty {
            ContentUnavailableView {
                Label(String(localized: "portfolio_empty_title"), systemImage: "chart.pie")
            } description: {
                Text("portfolio_empty_description")
            }
        } else {
            Form {
                if let error = model.errorMessage {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
                summarySection
                toolButtons
                holdingsSection
            }
            .dismissKeyboardOnTap()
            #if os(macOS)
            .formStyle(.grouped)
            #endif
            .navigationDestination(item: $presentedDetail) { detail in
                BondDetailView(detail: detail)
            }
            .navigationDestination(item: $presentedTool) { tool in
                switch tool {
                case .calendar: PortfolioCalendarView(model: model)
                }
            }
        }
    }

    /// Standalone action under the summary — a button, not a list cell.
    private var toolButtons: some View {
        Section {
            toolButton(
                "portfolio_payment_calendar",
                icon: "calendar",
                identifier: "portfolio.calendar"
            ) { presentedTool = .calendar }
            .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
            .listRowBackground(Color.clear)
        }
        .compactSectionBottom()
    }

    private func toolButton(
        _ titleKey: LocalizedStringKey,
        icon: String,
        identifier: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Label(titleKey, systemImage: icon)
                .font(.subheadline)
                .foregroundStyle(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
        }
        .buttonStyle(.borderedProminent)
        .accessibilityIdentifier(identifier)
    }

    // MARK: Holdings (positions)

    private var holdingsSection: some View {
        Section {
            ForEach(model.positions, id: \.symbol) { position in
                holdingRow(position)
            }
            .onDelete { offsets in
                let items = model.positions
                for index in offsets where items.indices.contains(index) {
                    model.removePosition(items[index])
                }
            }
        } header: {
            Text("portfolio_section_holdings")
        }
    }

    /// One position: icon + name + position cost on the left (tappable —
    /// opens the bond card); the editable quantity and purchase price on
    /// the right.
    private func holdingRow(_ position: BondPositionEntity) -> some View {
        HStack(spacing: 12) {
            openCardLink(position) {
                HStack(spacing: 12) {
                    BondIcon(
                        category: model.cachedBond(position.symbol)
                            .flatMap { BondCategory(rawValue: $0.categoryRaw) },
                        displayName: position.displayName,
                        symbol: position.symbol,
                        size: 32
                    )
                    VStack(alignment: .leading, spacing: 2) {
                        Text(position.displayName)
                        let cost = model.positionCost(position)
                        if cost > 0 {
                            Text(money(cost))
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .contentShape(Rectangle())
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 4) {
                HStack(spacing: 4) {
                    TextField(
                        String(localized: "portfolio_quantity_placeholder"),
                        text: quantityBinding(position.symbol)
                    )
                    .multilineTextAlignment(.trailing)
                    #if os(iOS)
                    .keyboardType(.numberPad)
                    #endif
                    .accessibilityIdentifier("portfolio.quantity.\(position.symbol)")
                    Text("portfolio_pieces_suffix").foregroundStyle(.secondary)
                }
                HStack(spacing: 4) {
                    TextField(
                        String(localized: "portfolio_price_placeholder"),
                        text: priceBinding(position.symbol)
                    )
                    .multilineTextAlignment(.trailing)
                    #if os(iOS)
                    .keyboardType(.decimalPad)
                    #endif
                    .accessibilityIdentifier("portfolio.price.\(position.symbol)")
                    Text(model.exchange.currencyCode).foregroundStyle(.secondary)
                }
                .font(.footnote)
            }
            .frame(maxWidth: 140)
        }
    }

    /// Wraps the row's identity area in a tap that pushes the bond card
    /// (programmatically — see `presentedDetail`); plain content when the
    /// bond's cache row is gone.
    @ViewBuilder
    private func openCardLink(
        _ position: BondPositionEntity,
        @ViewBuilder content: () -> some View
    ) -> some View {
        if let bond = model.cachedBond(position.symbol), let detail = BondDetail(entity: bond) {
            Button {
                presentedDetail = detail
            } label: {
                content()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("portfolio.open.\(position.symbol)")
        } else {
            content()
        }
    }

    private func quantityBinding(_ symbol: String) -> Binding<String> {
        Binding(
            get: { model.quantityTexts[symbol] ?? "" },
            set: { model.setQuantityText($0, for: symbol) }
        )
    }

    private func priceBinding(_ symbol: String) -> Binding<String> {
        Binding(
            get: { model.priceTexts[symbol] ?? "" },
            set: { model.setPriceText($0, for: symbol) }
        )
    }

    // MARK: Summary

    private var summarySection: some View {
        Section("portfolio_section_summary") {
            if let next = model.nextPayment() {
                ResultRow(
                    String(localized: "portfolio_next_payment"),
                    "\(formatDate(next.date)) · \(next.isEstimated ? "≈ " : "")\(money(next.amount))"
                )
            }
            ResultRow(
                String(localized: "portfolio_total_income"),
                (model.totalIncomeIsEstimated() ? "≈ " : "") + money(model.totalIncome())
            )
            let totalCost = model.totalCost()
            if totalCost > 0 {
                ResultRow(String(localized: "portfolio_total_cost"), money(totalCost))
            }
        }
    }

    private func money(_ amount: Decimal) -> String {
        formatMoney(amount, currencyCode: model.exchange.currencyCode)
    }
}

// MARK: - Add-bond screen

/// The "+" screen: its own search over the exchange's bonds. Tapping a row
/// asks for the quantity (required) and purchase price (optional) in a
/// popup, then adds the position and closes the screen; an already-held
/// bond shows a "−" button that clears its position instead.
private struct PortfolioAddBondView: View {
    @Environment(\.dismiss) private var dismiss
    let model: BondPortfolioViewModel
    @State private var query = ""
    /// The bond awaiting quantity/price input in the popup.
    @State private var pendingSummary: BondSummary?
    @State private var quantityText = ""
    @State private var priceText = ""

    var body: some View {
        NavigationStack {
            Group {
                if query.trimmingCharacters(in: .whitespaces).isEmpty {
                    ContentUnavailableView(
                        String(localized: "bonds_search_empty_prompt"),
                        systemImage: "magnifyingglass"
                    )
                } else {
                    PortfolioSearchResults(model: model) { summary in
                        quantityText = ""
                        priceText = ""
                        pendingSummary = summary
                    }
                }
            }
            .alert(
                Text("portfolio_add_alert_title"),
                isPresented: Binding(
                    get: { pendingSummary != nil },
                    set: { if !$0 { pendingSummary = nil } }
                ),
                presenting: pendingSummary
            ) { summary in
                TextField(String(localized: "portfolio_alert_quantity"), text: $quantityText)
                    #if os(iOS)
                    .keyboardType(.numberPad)
                    #endif
                TextField(String(localized: "portfolio_alert_price"), text: $priceText)
                    #if os(iOS)
                    .keyboardType(.decimalPad)
                    #endif
                Button(String(localized: "portfolio_alert_add")) { confirmAdd(summary) }
                Button(String(localized: "portfolio_alert_cancel"), role: .cancel) {}
            } message: { summary in
                Text(summary.displayName)
            }
            .navigationTitle(Text("portfolio_add_title"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .searchable(
                text: $query,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: Text("bonds_search_prompt")
            )
            #else
            .searchable(text: $query, prompt: Text("bonds_search_prompt"))
            #endif
            .onChange(of: query) { _, newValue in
                Task { await model.search(newValue) }
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "action_done")) { dismiss() }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 520)
        #endif
    }

    /// The popup's "Добавить": quantity is mandatory — invalid input is a
    /// no-op (the alert closes, nothing is added); price is optional.
    private func confirmAdd(_ summary: BondSummary) {
        guard let quantityDecimal = parseDecimal(quantityText),
              quantityDecimal >= 1 else { return }
        let quantity = NSDecimalNumber(decimal: quantityDecimal).intValue
        let price = parseDecimal(priceText).flatMap { $0 > 0 ? $0 : nil }
        if model.addPosition(summary, quantity: quantity, price: price) {
            // The calendar needs the newcomer's schedule; the model outlives
            // this sheet, so the fetch survives the dismissal.
            Task { await model.loadMissingSchedules() }
            dismiss()
        }
    }
}

/// Search hits of the add-bond screen.
private struct PortfolioSearchResults: View {
    let model: BondPortfolioViewModel
    /// Row tap on a not-yet-held bond.
    let onAdd: (BondSummary) -> Void

    var body: some View {
        Group {
            if model.isSearchingList {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.searchResults.isEmpty {
                ContentUnavailableView.search
            } else {
                List(model.searchResults, id: \.symbol) { summary in
                    row(summary)
                }
            }
        }
    }

    @ViewBuilder
    private func row(_ summary: BondSummary) -> some View {
        if model.isHeld(symbol: summary.symbol) {
            HStack(spacing: 12) {
                rowContent(summary)
                Spacer()
                Button {
                    model.removePosition(symbol: summary.symbol)
                } label: {
                    Image(systemName: "minus.circle.fill")
                        .resizable()
                        .frame(width: 24, height: 24)
                        .foregroundStyle(.red)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(Text("portfolio_remove_position"))
                .accessibilityIdentifier("portfolioSearchRemove.\(summary.symbol)")
            }
        } else {
            Button {
                onAdd(summary)
            } label: {
                rowContent(summary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("portfolioSearchAdd.\(summary.symbol)")
        }
    }

    private func rowContent(_ summary: BondSummary) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(summary.displayName).font(.body)
            HStack(spacing: 8) {
                if let isin = summary.isin {
                    Text(isin)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                if let stars = BondReliability.stars(forListingLevel: summary.listingLevel) {
                    ReliabilityStars(stars: stars, size: 9)
                }
            }
        }
    }
}

// MARK: - Payment calendar screen

/// The portfolio's payment calendar: month sections as a grid (default) or a
/// plain list, with per-month totals.
struct PortfolioCalendarView: View {
    @Bindable var model: BondPortfolioViewModel
    /// Persisted so the screen reopens in the user's preferred view.
    @AppStorage("bonds.portfolio.displayMode") private var displayModeRaw = PortfolioDisplayMode.calendar.rawValue
    /// The payment picked in the grid; its details show under that month.
    @State private var selectedPayment: LadderPayment?

    private var displayMode: PortfolioDisplayMode {
        PortfolioDisplayMode(rawValue: displayModeRaw) ?? .calendar
    }

    var body: some View {
        Form {
            calendarSections
        }
        #if os(macOS)
        .formStyle(.grouped)
        #endif
        .navigationTitle(Text("portfolio_payment_calendar"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .trackScreen(.bondCalendar)
    }

    @ViewBuilder
    private var calendarSections: some View {
        let months = model.monthSections()
        if model.isLoading {
            Section {
                HStack {
                    ProgressView()
                    Text("portfolio_loading").foregroundStyle(.secondary)
                }
            }
        } else if months.isEmpty {
            Section {
                Text("portfolio_calendar_hint")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        } else {
            Section {
                Picker(String(localized: "portfolio_view_mode"), selection: $displayModeRaw) {
                    Text("portfolio_view_calendar").tag(PortfolioDisplayMode.calendar.rawValue)
                    Text("portfolio_view_list").tag(PortfolioDisplayMode.list.rawValue)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("portfolio.viewMode")
            }

            ForEach(months) { month in
                Section {
                    switch displayMode {
                    case .list:
                        ForEach(month.payments, id: \.date) { payment in
                            paymentRow(payment)
                        }
                    case .calendar:
                        MonthGrid(
                            month: month.id,
                            payments: month.payments,
                            selected: $selectedPayment
                        )
                        if let selected = selectedPayment,
                           month.payments.contains(selected) {
                            paymentRow(selected)
                        }
                    }
                } header: {
                    Text(formatMonthYear(month.id))
                } footer: {
                    Text(String(
                        format: String(localized: "portfolio_month_total"),
                        (month.isEstimated ? "≈ " : "") + money(month.total)
                    ))
                }
            }
        }
    }

    /// A payment row: date + payers, the coupon/principal breakdown when the
    /// date returns principal (amortizing bonds / maturities — the principal
    /// line is tertiary: it's a capital return, not income), and "≈" on
    /// estimated amounts.
    private func paymentRow(_ payment: LadderPayment) -> some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(formatDate(payment.date))
                Text(payment.sources.joined(separator: ", "))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                if payment.principalAmount > 0 {
                    if payment.couponAmount > 0 {
                        Text(String(
                            format: String(localized: "portfolio_payment_coupons"),
                            money(payment.couponAmount)
                        ))
                        .font(.footnote)
                        .foregroundStyle(.tertiary)
                    }
                    Text(String(
                        format: String(localized: "portfolio_payment_principal"),
                        money(payment.principalAmount)
                    ))
                    .font(.footnote)
                    .foregroundStyle(.tertiary)
                }
            }
            Spacer()
            Text((payment.isEstimated ? "≈ " : "") + money(payment.amount))
                .foregroundStyle(.secondary)
        }
    }

    private func money(_ amount: Decimal) -> String {
        formatMoney(amount, currencyCode: model.exchange.currencyCode)
    }
}

// MARK: - Month grid

/// One month as a weekday-aligned grid. Days with payments are filled with the
/// accent color and show the compact amount beneath; tapping one selects it
/// (the details render under the grid).
struct MonthGrid: View {
    let month: Date
    let payments: [LadderPayment]
    @Binding var selected: LadderPayment?

    /// The user's calendar (locale-correct first weekday) pinned to Moscow
    /// time, matching how ISS payment dates are parsed.
    private static var calendar: Calendar {
        var calendar = Calendar.current
        if let moscow = TimeZone(identifier: "Europe/Moscow") {
            calendar.timeZone = moscow
        }
        return calendar
    }

    /// Grid cells for a month: leading `nil`s pad the first week so day 1
    /// lands on its weekday column. Extracted for unit testing.
    static func monthCells(for month: Date, calendar: Calendar) -> [Int?] {
        guard let dayCount = calendar.range(of: .day, in: .month, for: month)?.count else {
            return []
        }
        let firstWeekday = calendar.component(.weekday, from: month)
        let leading = (firstWeekday - calendar.firstWeekday + 7) % 7
        return Array(repeating: nil, count: leading) + (1...dayCount).map { $0 }
    }

    /// Weekday symbols starting from the calendar's first weekday.
    static func weekdaySymbols(calendar: Calendar) -> [String] {
        let symbols = calendar.veryShortWeekdaySymbols
        let start = calendar.firstWeekday - 1
        return Array(symbols[start...] + symbols[..<start])
    }

    var body: some View {
        let calendar = Self.calendar
        let paymentsByDay = Dictionary(
            payments.map { (calendar.component(.day, from: $0.date), $0) },
            uniquingKeysWith: { first, _ in first }
        )
        VStack(spacing: 6) {
            weekdayHeader(calendar)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 7), spacing: 4) {
                ForEach(Array(Self.monthCells(for: month, calendar: calendar).enumerated()),
                        id: \.offset) { _, day in
                    if let day {
                        dayCell(day, payment: paymentsByDay[day])
                    } else {
                        Color.clear.frame(height: Self.cellHeight)
                    }
                }
            }
        }
        .padding(.vertical, 4)
    }

    private func weekdayHeader(_ calendar: Calendar) -> some View {
        HStack {
            ForEach(Self.weekdaySymbols(calendar: calendar), id: \.self) { symbol in
                Text(symbol)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity)
            }
        }
    }

    /// Number circle + the compact amount line beneath it.
    static let cellHeight: CGFloat = 45

    @ViewBuilder
    private func dayCell(_ day: Int, payment: LadderPayment?) -> some View {
        if let payment {
            Button {
                selected = selected == payment ? nil : payment
            } label: {
                VStack(spacing: 2) {
                    Text("\(day)")
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(width: 32, height: 32)
                        .background(Circle().fill(Color.accentColor))
                        .overlay {
                            if selected == payment {
                                Circle().strokeBorder(Color.accentColor.opacity(0.35), lineWidth: 4)
                                    .frame(width: 40, height: 40)
                            }
                        }
                    Text((payment.isEstimated ? "≈" : "") + formatCompactMoney(payment.amount))
                        .font(.system(size: 9, weight: .medium))
                        .foregroundStyle(Color.accentColor)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                }
                .frame(height: Self.cellHeight)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(day): \(payment.sources.joined(separator: ", "))")
        } else {
            VStack(spacing: 2) {
                Text("\(day)")
                    .font(.callout)
                    .frame(width: 32, height: 32)
                Color.clear.frame(width: 32, height: 11)
            }
            .frame(height: Self.cellHeight)
        }
    }
}

private extension View {
    /// Tightens the gap under a section. iOS-only API — a no-op on macOS,
    /// where `listSectionMargins` is unavailable.
    @ViewBuilder
    func compactSectionBottom() -> some View {
        #if os(iOS)
        listSectionMargins(.bottom, 0)
        #else
        self
        #endif
    }
}

#Preview {
    NavigationStack { BondPortfolioView() }
        .environment(AppEnvironment.inMemory())
}
