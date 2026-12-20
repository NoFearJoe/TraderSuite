import type { SeoContent } from './types.ts'

/** German: informal "du", "Depot" for the trading account, "Festgeld" for the bank deposit. */
export const de: SeoContent = {
  aboutHeading: 'So funktioniert’s',
  faqHeading: 'Häufige Fragen',
  pages: {
    futures: {
      title: 'Positionsgrößenrechner Futures mit Aufstocken — TraderSuite',
      description:
        'Kostenloser Positionsgrößenrechner für Futures an MOEX, CME, Eurex, SGX: Kontrakte nach Stop-Loss und Risiko in %, mit Margin und Börsengebühr, plus Aufstocken.',
      heading: 'Positionsgrößenrechner und Aufstocken für Futures',
      intro:
        'Gib dein Depot, das Risiko pro Trade, den Einstiegskurs und den Stop-Loss ein: Der Rechner sagt dir, wie viele Kontrakte du handeln kannst, damit du beim Auslösen des Stops nicht mehr als den gewählten Anteil deines Depots verlierst. Preisschritt, Schrittwert, Initial Margin und Börsengebühr kommen automatisch von der Börse.',
      blocks: [
        {
          heading: 'Positionsgröße nach Risiko berechnen',
          paragraphs: [
            'Leg zuerst fest, wie viel Geld du verlieren willst, falls der Trade nicht aufgeht: dein Depot mal dein Risiko in Prozent. Dann berechnet der Rechner den Verlust pro Kontrakt: die Zahl der Preisschritte vom Einstieg bis zum Stop mal den Schrittwert, plus die Börsengebühr für Ein- und Ausstieg. Die Kontraktzahl ist dein Risiko in Geld geteilt durch den Verlust pro Kontrakt, abgerundet.',
            'Beispiel: Depot 20.000 USD, Risiko 1 % sind 200 USD. CME Micro E-mini S&P 500 (MES), Einstieg 6000, Stop 5990: 40 Schritte zu 0,25 mit je 1,25 USD ergeben 50 USD, dazu 0,35 USD Börsengebühr beim Einstieg und 0,35 USD beim Ausstieg, zusammen 50,70 USD pro Kontrakt. 200 ÷ 50,70 ergibt 3 Kontrakte, und der Verlust am Stop beträgt 152,10 USD, weniger als geplant.',
            'Der Rechner prüft auch die Margin: Ist die Initial Margin für alle Kontrakte höher als dein Depot, senkt er die Zahl und warnt dich.',
          ],
        },
        {
          heading: 'Die 1–2-%-Regel für das Risiko pro Trade',
          paragraphs: [
            'Erfahrene Trader riskieren selten mehr als 1–2 % ihres Depots in einem Trade. So bleibt das Konto selbst nach fünf bis zehn Verlusten in Folge fast unversehrt, und die Strategie hat Zeit, sich zu erholen. Im Rechner wählst du 1, 2, 3 oder 5 % oder gibst deinen eigenen Prozentsatz ein.',
          ],
        },
        {
          heading: 'Rechner zum Aufstocken einer Position',
          paragraphs: [
            'Aufstocken heißt, eine bereits offene Position zu vergrößern. Alle Teile der Position haben einen gemeinsamen Stop, und das Risikobudget wächst mit jedem Nachkauf: Depot × Risiko in Prozent × Zahl der Positionen, die neue eingeschlossen. Der Rechner zeigt, wie viele Kontrakte du dazunehmen kannst, den neuen Durchschnittskurs und den Gesamtverlust am Stop.',
            'Liegt ein früher eröffneter Teil an diesem Stop noch im Gewinn, macht er Budget frei, und du kannst mehr nachkaufen. Haben die offenen Positionen das ganze Budget schon aufgebraucht, warnt dich der Rechner, dass nichts mehr für einen Nachkauf übrig ist.',
          ],
        },
        {
          heading: 'Welche Börsen und Kontrakte',
          paragraphs: [
            'Futures der Moskauer Börse (MOEX), etwa US-Dollar/Rubel (Si), RTS-Index (RTS), Brent-Öl (BR), Gold (GOLD), MOEX-Index (MIX) und die übrigen, mit Daten aus dem MOEX ISS: Preisschritt, Schrittwert, Initial Margin und Börsengebühr. Dazu Futures von CME, Eurex und SGX, auch Micro-Kontrakte, mit Daten aus einem Kontraktkatalog.',
            'Leg Kontrakte in deine Favoriten: Läuft ein Kontrakt aus, wechselt die Seite von selbst zum nächsten. Das Verfallsdatum wird in der Zeitzone der Börse angezeigt.',
          ],
        },
      ],
      faq: [
        {
          question: 'Was ist die Initial Margin bei Futures?',
          answer:
            'Die Initial Margin ist der Betrag, den die Börse pro offenem Kontrakt auf deinem Konto sperrt. Sie ist weder der Preis des Kontrakts noch ein Verlust: Das Geld wird wieder frei, sobald die Position geschlossen ist. Die Margin begrenzt, wie viele Kontrakte du mit deinem Depot eröffnen kannst.',
        },
        {
          question: 'Was sind Preisschritt (Tick) und Schrittwert?',
          answer:
            'Der Preisschritt ist die kleinste mögliche Kursänderung eines Kontrakts, zum Beispiel 0,25 Punkte beim MES. Der Schrittwert ist der Betrag, den eine Bewegung um einen Schritt bei einem Kontrakt bringt oder kostet. Damit rechnet der Rechner den Abstand zum Stop in Geld um.',
        },
        {
          question: 'Werden Gebühren berücksichtigt?',
          answer:
            'Ja, die Börsengebühr für Ein- und Ausstieg steckt im Verlust pro Kontrakt. Die Provision deines Brokers kennt der Rechner nicht, sie ist überall anders: Fällt sie ins Gewicht, wähl ein etwas kleineres Risiko.',
        },
        {
          question: 'Funktioniert der Rechner auch für Short-Trades?',
          answer: 'Ja. Stell die Trade-Art auf „Verkauf“: Der Stop liegt dann über dem Einstiegskurs, die Rechnung bleibt dieselbe.',
        },
        {
          question: 'Muss ich mich registrieren?',
          answer:
            'Nein. Die Seite ist kostenlos, und alle Berechnungen, Favoriten und Entwürfe bleiben nur in deinem Browser. Dieselben Rechner gibt es in der App TraderSuite für iPhone, iPad und Android.',
        },
      ],
    },
    bonds: {
      title: 'Anleihenrechner: Rendite, Kupons, Anleihen-Leiter — TraderSuite',
      description:
        'Portfolio aus MOEX-Anleihen, Bunds und US-Treasuries: Kuponkalender, Rendite bis Fälligkeit, Stückzinsen, Duration, Leiter-, Bullet- und Barbell-Strategie.',
      heading: 'Anleihenportfolio und Renditerechner',
      intro:
        'Stell ein Portfolio aus den Anleihen zusammen, die du hast oder kaufen willst. Die Seite zeigt dir, wie viel Geld wann fließt, also Kupons und Tilgungen nach Monaten, was das Portfolio wert ist und welche Rendite es bringt.',
      blocks: [
        {
          heading: 'Kupon- und Tilgungskalender',
          paragraphs: [
            'Der Kalender verteilt die Zahlungen des ganzen Portfolios auf die Monate: Kupons, Teiltilgungen und die Rückzahlung zum Nennwert. Ist ein variabler Kupon noch nicht festgelegt, schätzt die Seite ihn anhand des letzten bekannten Kupons und markiert ihn mit „≈“. Zahlungen, die auf ein Wochenende fallen, rücken auf den nächsten Werktag.',
          ],
        },
        {
          heading: 'Rendite bis Fälligkeit, Stückzinsen und Duration',
          paragraphs: [
            'Die Anleihenkarte zeigt den Kurs in Prozent vom Nennwert, die Stückzinsen und den vollen Kaufpreis. Aus dem Kurs berechnet sie die Rendite bis Fälligkeit, also was die Anleihe pro Jahr bringt, wenn du sie bis zum Ende hältst, und die laufende Rendite. Die Duration zeigt, wie empfindlich der Kurs auf Zinsänderungen reagiert.',
            'Außerdem vergleicht die Karte die Anleihe nach Steuern mit Festgeld: Du siehst, ob sie mehr bringt als Festgeld zum gewählten Zins.',
          ],
        },
        {
          heading: 'Strategien: Leiter, Bullet, Barbell, monatliches Einkommen',
          paragraphs: [
            'Eine Leiter besteht aus Anleihen mit Fälligkeiten in gleichen Abständen: Dein Geld kommt in Teilen zurück und lässt sich zu neuen Zinsen wieder anlegen. Bullet bündelt die Fälligkeiten um ein Datum, für ein bestimmtes Ziel. Barbell kombiniert kurze und lange Anleihen ohne mittlere Laufzeiten. Monatliches Einkommen ist eine Auswahl von Anleihen, deren Kupons jeden Monat eingehen.',
            'Leg Budget und Laufzeit fest, und die Seite wählt passende Anleihen für die Strategie und verteilt das Budget. Ein von einer Strategie erstelltes Portfolio ändert sich nur über diese Strategie.',
          ],
        },
        {
          heading: 'Welche Anleihen',
          paragraphs: [
            'Russische Staatsanleihen (OFZ), Regional-, Kommunal- und Unternehmensanleihen der Moskauer Börse mit Kursen, Kupons und Zahlungsplänen aus dem ISS. Bundeswertpapiere (Bund, Bobl, Schatz) mit Kursen der Bundesbank. US-Treasuries (Notes und Bonds): Für sie gibt es keine frei verfügbaren Marktkurse, den Kaufkurs gibst du selbst ein.',
          ],
        },
      ],
      faq: [
        {
          question: 'Was sind Stückzinsen?',
          answer:
            'Stückzinsen sind der Teil des nächsten Kupons, der seit der letzten Zahlung bereits aufgelaufen ist. Der Käufer zahlt sie dem Verkäufer zusätzlich zum Kurs und erhält dann den vollen Kupon.',
        },
        {
          question: 'Wie wird die Rendite bis Fälligkeit berechnet?',
          answer:
            'Das ist der Zinssatz, bei dem alle künftigen Kupons und die Tilgung, auf heute abgezinst, genau dem vollen Kaufpreis entsprechen. Er berücksichtigt die Kupons und den Unterschied zwischen Kaufkurs und Nennwert. Es ist eine Schätzung: Sie unterstellt, dass du die Anleihe bis zur Fälligkeit hältst.',
        },
        {
          question: 'Was ist eine Anleihen-Leiter?',
          answer:
            'Ein Portfolio, in dem die Anleihen nacheinander fällig werden, zum Beispiel alle sechs Monate über drei Jahre. So sinkt das Risiko, alles am Hoch- oder Tiefpunkt der Zinsen zu kaufen, und das Geld fließt regelmäßig zurück.',
        },
        {
          question: 'Wie erfahre ich, wann ein Kupon gezahlt wird?',
          answer: 'Füg die Anleihen einem Portfolio hinzu und öffne den Zahlungskalender: Dort siehst du jede Zahlung mit Datum und die Summe pro Monat.',
        },
        {
          question: 'Kostet der Dienst etwas?',
          answer: 'Nein, die Seite ist kostenlos und funktioniert ohne Registrierung; Portfolios bleiben nur in deinem Browser.',
        },
      ],
    },
    options: {
      title: 'Optionsrechner: Optionskette, Griechen, Strategien — TraderSuite',
      description:
        'Optionsketten von MOEX und Cboe mit dem Black-Modell: implizite Volatilität, Griechen, Break-even, Was-wäre-wenn, Positionsgröße nach Risiko, Strategieprofile.',
      heading: 'Optionsrechner und Strategie-Baukasten',
      intro:
        'Öffne die Optionskette für den gewünschten Basiswert, wähl einen Strike und sieh, was das Modell über die Option sagt: implizite Volatilität, Griechen, Break-even und das Ergebnis bei einer Kursbewegung. Kombiniere mehrere Optionen zu einer Strategie und sieh dir ihr Profil bei Verfall an.',
      blocks: [
        {
          heading: 'Optionskette',
          paragraphs: [
            'Eine Tabelle „Calls | Strike | Puts“ für die gewählte Serie: Optionen der Moskauer Börse auf Futures und Aktien sowie amerikanische Optionen der Cboe auf die Indizes SPX und XSP, die Fonds SPY, QQQ, IWM und GLD und große Aktien. Der mittlere Strike, der dem Kurs des Basiswerts am nächsten liegt, ist hervorgehoben. Bei MOEX-Optionen zeigen die Zellen die Käufer-Margin, bei Cboe die Prämie aus Kursen mit rund 15 Minuten Verzögerung.',
          ],
        },
        {
          heading: 'Optionskarte: Volatilität und Griechen',
          paragraphs: [
            'Aus dem Kurs des Basiswerts und der Prämie berechnet das Black-Modell die implizite Volatilität, Delta, Theta (den Wertverlust pro Tag), Vega und den Break-even-Punkt. Das Szenario „Was wäre wenn“ zeigt das Ergebnis, wenn sich der Kurs des Basiswerts nach einer gewählten Zahl von Tagen ändert.',
            'Das sind Modellschätzungen, keine Garantie: Der echte Optionspreis hängt vom Markt ab. Amerikanische Optionen bildet das Modell nur näherungsweise ab.',
          ],
        },
        {
          heading: 'Wie viele Optionen kaufen',
          paragraphs: [
            'Die Positionsgröße funktioniert wie bei Futures: Gib Depot und Risiko ein. Beim Kauf steht die ganze Prämie plus Gebühren im Risiko; beim Verkauf der Verlust bis zum Stop auf die Prämie, und du brauchst die Verkäufer-Margin. Der Rechner zeigt die Kontraktzahl, das Risiko in Geld und die Margin.',
          ],
        },
        {
          heading: 'Optionsstrategien',
          paragraphs: [
            'Bau eine Strategie aus Legs, also Käufen und Verkäufen von Calls, Puts und dem Basiswert selbst, oder starte mit einer Vorlage: Bull Spread, Straddle, Strangle, Iron Condor, Covered Call. Das Auszahlungsdiagramm bei Verfall zeigt die Break-even-Punkte, den maximalen Gewinn und den maximalen Verlust, das Szenario „Was wäre wenn“ das Ergebnis vor dem Verfall.',
          ],
        },
      ],
      faq: [
        {
          question: 'Was sind die Griechen einer Option?',
          answer:
            'Kennzahlen dafür, wie empfindlich der Optionspreis reagiert. Delta: wie stark sich der Optionspreis ändert, wenn der Basiswert um einen Punkt steigt oder fällt. Theta: wie viel die Option pro Tag verliert, wenn sonst alles gleich bleibt. Vega: wie der Preis auf eine Änderung der Volatilität um einen Prozentpunkt reagiert.',
        },
        {
          question: 'Wie unterscheiden sich MOEX-Optionen von US-Optionen?',
          answer:
            'Die meisten MOEX-Optionen sind mit Margin abgerechnet: Die Prämie wird nicht sofort belastet, stattdessen hinterlegt der Käufer eine Margin. Cboe-Optionen sind Prämienoptionen: Die Prämie zahlst du beim Kauf, und ausüben lassen sie sich schon vor dem Verfall (amerikanischer Typ).',
        },
        {
          question: 'Was ist implizite Volatilität?',
          answer:
            'Die Volatilität, die der Markt „einpreist“: Sie wird so gewählt, dass das Modell die aktuelle Prämie ergibt. Je höher sie ist, desto teurer sind die Optionen.',
        },
        {
          question: 'Woher kommen die Daten?',
          answer:
            'MOEX-Optionen aus dem ISS der Moskauer Börse, US-Optionen aus den kostenlosen Cboe-Kursen mit rund 15 Minuten Verzögerung.',
        },
        {
          question: 'Ist das kostenlos?',
          answer: 'Ja, die Seite ist kostenlos und braucht keine Registrierung. Strategien werden nur in deinem Browser gespeichert.',
        },
      ],
    },
  },
}
