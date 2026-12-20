import type { SeoContent } from './types.ts'

/** English. */
export const en: SeoContent = {
  aboutHeading: 'How it works',
  faqHeading: 'FAQ',
  pages: {
    futures: {
      title: 'Futures Position Size & Averaging Calculator — TraderSuite',
      description:
        'Free futures position size calculator for MOEX, CME, Eurex and SGX: contracts from your stop-loss and risk %, with margin and exchange fees, plus averaging.',
      heading: 'Futures position size and averaging calculator',
      intro:
        'Enter your deposit, risk per trade, entry price and stop-loss, and the calculator tells you how many contracts to trade so that a stopped-out trade costs you no more than the share of your account you chose. Tick size, tick value, initial margin and exchange fees are filled in from the exchange automatically.',
      blocks: [
        {
          heading: 'How to size a position by risk',
          paragraphs: [
            'First decide how much money you are prepared to lose if the trade fails: your deposit multiplied by your risk percentage. The calculator then works out the loss per contract: the number of ticks from entry to stop times the tick value, plus the exchange fee on entry and on exit. The number of contracts is your money at risk divided by the loss per contract, rounded down.',
            'Example: a 20,000 USD deposit at 1% risk means 200 USD. CME Micro E-mini S&P 500 (MES), entry 6000, stop 5990: 40 ticks of 0.25 at 1.25 USD each is 50 USD, plus a 0.35 USD exchange fee on entry and 0.35 USD on exit, for 50.70 USD per contract. 200 ÷ 50.70 gives 3 contracts, and the loss at the stop is 152.10 USD, below the planned amount.',
            'The calculator also checks the margin: if the initial margin for all the contracts exceeds your deposit, it reduces the number and warns you.',
          ],
        },
        {
          heading: 'The 1–2% risk-per-trade rule',
          paragraphs: [
            'Experienced traders rarely risk more than 1–2% of their account on a single trade. That way even a streak of five to ten losses in a row leaves the account nearly intact and gives the strategy time to recover. The calculator lets you pick 1, 2, 3 or 5% or enter your own percentage.',
          ],
        },
        {
          heading: 'Position averaging calculator',
          paragraphs: [
            'Averaging means adding to a position you already hold. All parts of the position share one stop, and the risk budget grows with each addition: deposit × risk percentage × number of positions, including the new one. The calculator shows how many contracts you can add, the new average price and the total loss at the stop.',
            'If an earlier part of the position is still in profit at that stop, it frees up budget and you can add more. If your open positions have already used up the whole budget, the calculator warns you that there is nothing left to add with.',
          ],
        },
        {
          heading: 'Which exchanges and contracts',
          paragraphs: [
            'Moscow Exchange (MOEX) futures, such as USD/RUB (Si), the RTS index (RTS), Brent crude (BR), gold (GOLD), the MOEX index (MIX) and the rest, with parameters from the MOEX ISS: tick size, tick value, initial margin and exchange fee. Also CME, Eurex and SGX futures, micro contracts included, with parameters from a reference catalogue.',
            'Add contracts to your favorites: when a contract expires, the site switches to the next one by itself. Expiration dates are shown in the exchange’s time zone.',
          ],
        },
      ],
      faq: [
        {
          question: 'What is futures initial margin?',
          answer:
            'Initial margin is the amount the exchange blocks in your account for each open contract. It is neither the contract’s price nor a loss: you get the money back when the position is closed. Margin limits how many contracts you can open with your deposit.',
        },
        {
          question: 'What are tick size and tick value?',
          answer:
            'Tick size is the smallest price change of a contract, for example 0.25 points for MES. Tick value is how much money a one-tick move makes or loses on one contract. The calculator uses them to turn the distance to your stop into money.',
        },
        {
          question: 'Are commissions included?',
          answer:
            'Yes, the exchange fee on entry and on exit is part of the loss per contract. Broker commissions differ from broker to broker and the calculator doesn’t know yours: if yours is significant, set your risk slightly lower.',
        },
        {
          question: 'Does the calculator work for short trades?',
          answer: 'Yes. Switch the trade type to “Sell”: the stop then goes above the entry price, and the calculation is the same.',
        },
        {
          question: 'Do I need to sign up?',
          answer:
            'No. The site is free, and all calculations, favorites and drafts are stored only in your browser. The same calculators are available in the TraderSuite app for iPhone, iPad and Android.',
        },
      ],
    },
    bonds: {
      title: 'Bond Calculator: Yield, Coupons, Bond Ladder — TraderSuite',
      description:
        'Build a portfolio of MOEX bonds, Bunds and US Treasuries: coupon calendar, yield to maturity, accrued interest, duration, ladder, bullet and barbell strategies.',
      heading: 'Bond portfolio and yield calculator',
      intro:
        'Build a portfolio from the bonds you own or plan to buy. The site shows how much money comes in and when, with coupons and redemptions month by month, what the portfolio is worth and what yield it earns.',
      blocks: [
        {
          heading: 'Coupon and maturity calendar',
          paragraphs: [
            'The calendar lays out the payments of the whole portfolio month by month: coupons, amortization and redemption at face value. If a floating coupon has not been announced yet, the site estimates it from the last known one and marks it with “≈”. Payments that fall on a weekend move to the next business day.',
          ],
        },
        {
          heading: 'Yield to maturity, accrued interest and duration',
          paragraphs: [
            'The bond card shows the price as a percentage of face value, the accrued interest and the full purchase price. From the price it calculates the yield to maturity, meaning what the bond earns per year if you hold it to the end, and the current yield. Duration shows how sensitive the price is to changes in interest rates.',
            'The card also compares the bond with a bank deposit after tax, so you can see whether it beats a deposit at the rate you choose.',
          ],
        },
        {
          heading: 'Strategies: ladder, bullet, barbell, monthly income',
          paragraphs: [
            'A ladder holds bonds that mature at equal intervals: your money comes back in parts and can be reinvested at new rates. A bullet bunches the maturities around one date, for a specific goal. A barbell holds short and long bonds with nothing in the middle. Monthly income is a set of bonds whose coupons arrive every month.',
            'Set a budget and a time frame, and the site picks bonds for the strategy and allocates the budget. A portfolio created by a strategy changes only through that strategy.',
          ],
        },
        {
          heading: 'Which bonds',
          paragraphs: [
            'Russian government bonds (OFZ), regional, municipal and corporate bonds on the Moscow Exchange, with prices, coupons and payment schedules from the ISS. German federal bonds (Bund, Bobl, Schatz) with Bundesbank prices. US Treasuries (Notes and Bonds): no market prices are publicly available for them, so you enter the purchase price yourself.',
          ],
        },
      ],
      faq: [
        {
          question: 'What is accrued interest?',
          answer:
            'Accrued interest is the part of the next coupon that has built up since the last payment. The buyer pays it to the seller on top of the price and then receives the full coupon.',
        },
        {
          question: 'How is yield to maturity calculated?',
          answer:
            'It is the rate at which all future coupons and the redemption, discounted to today, equal the full purchase price. It accounts for both the coupons and the difference between the purchase price and face value. It is an estimate: it assumes you hold the bond until maturity.',
        },
        {
          question: 'What is a bond ladder?',
          answer:
            'A portfolio in which bonds mature one after another, for example every six months over three years. This lowers the risk of buying everything at a peak or a low in rates, and your money comes back regularly.',
        },
        {
          question: 'How do I know when a coupon will be paid?',
          answer: 'Add bonds to a portfolio and open the payment calendar: it shows every payment by date and the total for each month.',
        },
        {
          question: 'Is it a paid service?',
          answer: 'No, the site is free and works without signing up; portfolios are stored only in your browser.',
        },
      ],
    },
    options: {
      title: 'Options Calculator: Chain, Greeks, Strategies — TraderSuite',
      description:
        'MOEX and Cboe option chains with the Black model: implied volatility, Greeks, breakeven, what-if scenarios, sizing by risk and strategy payoff profiles.',
      heading: 'Options calculator and strategy builder',
      intro:
        'Open the option chain for the underlying you want, pick a strike and see what the model says about the option: implied volatility, the Greeks, breakeven and the result if the price moves. Combine several options into a strategy and see its payoff profile at expiration.',
      blocks: [
        {
          heading: 'Option chain',
          paragraphs: [
            'A calls | strike | puts table for the selected series: Moscow Exchange options on futures and shares, and American-style Cboe options on the SPX and XSP indices, the SPY, QQQ, IWM and GLD funds and large-cap stocks. The at-the-money strike, the one closest to the underlying price, is highlighted. For MOEX options the cells show the buyer’s margin; for Cboe options, the premium from quotes delayed by about 15 minutes.',
          ],
        },
        {
          heading: 'Option card: volatility and Greeks',
          paragraphs: [
            'From the underlying price and the premium, the Black model calculates implied volatility, delta, theta (the value lost per day), vega and the breakeven point. The “What If” scenario shows the result if the underlying price changes after a number of days you choose.',
            'These are model estimates, not guarantees: the real option price depends on the market. American-style options are only approximated by the model.',
          ],
        },
        {
          heading: 'How many options to buy',
          paragraphs: [
            'Position sizing works the same way as for futures: enter your deposit and risk. When buying, the whole premium plus fees is at risk; when selling, it is the loss up to your stop on the premium, and seller’s margin is required. The calculator shows the number of contracts, the money at risk and the margin.',
          ],
        },
        {
          heading: 'Option strategies',
          paragraphs: [
            'Build a strategy from legs, buying and selling calls, puts and the underlying itself, or start from a template: Bull Spread, Straddle, Strangle, Iron Condor, Covered Call. The payoff chart at expiration shows the breakeven points, maximum profit and maximum loss, and the “What If” scenario shows the result before expiration.',
          ],
        },
      ],
      faq: [
        {
          question: 'What are the option Greeks?',
          answer:
            'Measures of how sensitive an option’s price is. Delta is how much the option price changes when the underlying moves one point. Theta is how much the option loses per day, all else being equal. Vega is how the price reacts to a one-percentage-point change in volatility.',
        },
        {
          question: 'How do MOEX options differ from US options?',
          answer:
            'Most MOEX options are margined: the premium is not debited up front, and the buyer posts margin instead. Cboe options are premium-style: you pay the premium when you buy, and they can be exercised before expiration (American style).',
        },
        {
          question: 'What is implied volatility?',
          answer:
            'The volatility the market “prices in”: it is chosen so that the model returns the current premium. The higher it is, the more expensive the options.',
        },
        {
          question: 'Where does the data come from?',
          answer:
            'MOEX options come from the Moscow Exchange ISS, US options from Cboe’s free quotes, delayed by about 15 minutes.',
        },
        {
          question: 'Is it free?',
          answer: 'Yes, the site is free and requires no sign-up. Strategies are saved only in your browser.',
        },
      ],
    },
  },
}
