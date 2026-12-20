import type { SeoContent } from './types.ts'

/** Italian: informal "tu". */
export const it: SeoContent = {
  aboutHeading: 'Come funziona',
  faqHeading: 'Domande frequenti',
  pages: {
    futures: {
      title: 'Calcolo size di posizione e mediazione futures — TraderSuite',
      description:
        'Calcolatore gratuito della size per futures MOEX, CME, Eurex e SGX: contratti in base a stop loss e rischio %, con margine e commissioni di borsa, più mediazione.',
      heading: 'Calcolatore di size di posizione e mediazione per i futures',
      intro:
        'Inserisci deposito, rischio per trade, prezzo di entrata e stop loss: il calcolatore ti dice quanti contratti aprire per non perdere più della quota del conto che hai scelto se scatta lo stop. Passo di prezzo, valore del passo, margine iniziale e commissione di borsa arrivano in automatico dalla borsa.',
      blocks: [
        {
          heading: 'Come calcolare il numero di contratti in base al rischio',
          paragraphs: [
            'Prima decidi quanto sei disposto a perdere se il trade va male: il deposito moltiplicato per la percentuale di rischio. Poi il calcolatore ricava la perdita per contratto: il numero di passi di prezzo dall’entrata allo stop per il valore del passo, più la commissione di borsa in entrata e in uscita. Il numero di contratti è il rischio in denaro diviso per la perdita per contratto, arrotondato per difetto.',
            'Esempio: deposito di 20.000 USD, rischio dell’1% pari a 200 USD. Micro E-mini S&P 500 del CME (MES), entrata a 6000, stop a 5990: 40 passi da 0,25 a 1,25 USD l’uno fanno 50 USD, più 0,35 USD di commissione di borsa in entrata e 0,35 USD in uscita, per un totale di 50,70 USD a contratto. 200 ÷ 50,70 dà 3 contratti, e la perdita allo stop è di 152,10 USD, meno di quanto previsto.',
            'Il calcolatore controlla anche il margine: se il margine iniziale di tutti i contratti supera il deposito, riduce il numero e ti avvisa.',
          ],
        },
        {
          heading: 'La regola dell’1–2% di rischio per trade',
          paragraphs: [
            'I trader esperti raramente rischiano più dell’1–2% del capitale su una singola operazione. Così anche una serie di cinque-dieci perdite di fila lascia il conto quasi intatto, e la strategia ha il tempo di recuperare. Il calcolatore ti fa scegliere 1, 2, 3 o 5% oppure inserire la tua percentuale.',
          ],
        },
        {
          heading: 'Calcolatore di mediazione della posizione',
          paragraphs: [
            'Mediare significa aggiungere contratti a una posizione già aperta. Tutte le parti della posizione hanno uno stop comune, e il budget di rischio cresce a ogni aggiunta: deposito × percentuale di rischio × numero di posizioni, compresa la nuova. Il calcolatore mostra quanti contratti puoi aggiungere, il nuovo prezzo medio e la perdita totale allo stop.',
            'Se una parte aperta in precedenza resta in utile a quello stop, libera budget e puoi aggiungere di più. Se le posizioni aperte hanno già consumato tutto il budget, il calcolatore ti avvisa che non resta nulla per mediare.',
          ],
        },
        {
          heading: 'Quali borse e contratti',
          paragraphs: [
            'I futures della Borsa di Mosca (MOEX), come dollaro/rublo (Si), indice RTS (RTS), petrolio Brent (BR), oro (GOLD), indice MOEX (MIX) e gli altri, con i parametri dell’ISS della MOEX: passo di prezzo, valore del passo, margine iniziale e commissione di borsa. Inoltre i futures di CME, Eurex e SGX, micro contratti compresi, con i parametri di un catalogo di riferimento.',
            'Aggiungi i contratti ai preferiti: quando un contratto scade, il sito passa da solo al successivo. La data di scadenza è mostrata nel fuso orario della borsa.',
          ],
        },
      ],
      faq: [
        {
          question: 'Che cos’è il margine iniziale di un future?',
          answer:
            'Il margine iniziale è la somma che la borsa blocca sul tuo conto per ogni contratto aperto. Non è il prezzo del contratto né una perdita: i soldi tornano disponibili quando chiudi la posizione. Il margine limita quanti contratti puoi aprire con il tuo deposito.',
        },
        {
          question: 'Che cosa sono il passo di prezzo e il valore del passo?',
          answer:
            'Il passo di prezzo (tick) è la variazione minima del prezzo di un contratto, per esempio 0,25 punti per il MES. Il valore del passo è quanto guadagni o perdi su un contratto quando il prezzo si muove di un passo. Con questi dati il calcolatore converte la distanza dallo stop in denaro.',
        },
        {
          question: 'Le commissioni sono incluse?',
          answer:
            'Sì, la commissione di borsa in entrata e in uscita è compresa nella perdita per contratto. La commissione del broker cambia da broker a broker e il calcolatore non la conosce: se è rilevante, scegli un rischio un po’ più basso.',
        },
        {
          question: 'Il calcolatore va bene anche per le vendite allo scoperto?',
          answer: 'Sì. Imposta il tipo di operazione su «Vendita»: lo stop va sopra il prezzo di entrata, il calcolo è lo stesso.',
        },
        {
          question: 'Serve registrarsi?',
          answer:
            'No. Il sito è gratuito, e tutti i calcoli, i preferiti e le bozze restano solo nel tuo browser. Gli stessi calcolatori ci sono nell’app TraderSuite per iPhone, iPad e Android.',
        },
      ],
    },
    bonds: {
      title: 'Calcolo obbligazioni: rendimento, cedole, scala — TraderSuite',
      description:
        'Portafoglio di obbligazioni MOEX, Bund e Treasury USA: calendario delle cedole, rendimento a scadenza, rateo, duration e strategie a scala, bullet e barbell.',
      heading: 'Portafoglio obbligazionario e calcolatore di rendimento',
      intro:
        'Crea un portafoglio con le obbligazioni che hai o che pensi di comprare. Il sito ti mostra quanto denaro arriva e quando, con cedole e rimborsi mese per mese, quanto vale il portafoglio e che rendimento offre.',
      blocks: [
        {
          heading: 'Calendario di cedole e rimborsi',
          paragraphs: [
            'Il calendario distribuisce per mese i pagamenti dell’intero portafoglio: cedole, ammortamenti e rimborso del nominale. Se una cedola variabile non è ancora stata annunciata, il sito la stima in base all’ultima nota e la segna con «≈». I pagamenti che cadono nel fine settimana slittano al primo giorno lavorativo successivo.',
          ],
        },
        {
          heading: 'Rendimento a scadenza, rateo e duration',
          paragraphs: [
            'La scheda dell’obbligazione mostra il prezzo in percentuale del nominale, il rateo di interessi e il prezzo di acquisto pieno. Dal prezzo calcola il rendimento a scadenza, cioè quanto rende l’obbligazione all’anno se la tieni fino alla fine, e il rendimento corrente. La duration indica quanto il prezzo è sensibile alle variazioni dei tassi.',
            'La scheda confronta anche l’obbligazione con un deposito bancario al netto delle tasse: vedi se rende più di un deposito al tasso che scegli.',
          ],
        },
        {
          heading: 'Strategie: scala, bullet, barbell, reddito mensile',
          paragraphs: [
            'La scala è fatta di obbligazioni con scadenze a intervalli regolari: il denaro torna a rate e puoi reinvestirlo ai nuovi tassi. Il bullet concentra le scadenze intorno a una data, per un obiettivo preciso. Il barbell unisce obbligazioni brevi e lunghe, senza nulla nel mezzo. Il reddito mensile è un insieme di obbligazioni le cui cedole arrivano ogni mese.',
            'Imposta budget e orizzonte, e il sito sceglie le obbligazioni secondo la strategia e ripartisce il budget. Un portafoglio creato da una strategia cambia solo tramite quella strategia.',
          ],
        },
        {
          heading: 'Quali obbligazioni',
          paragraphs: [
            'Titoli di Stato russi (OFZ), obbligazioni regionali, municipali e societarie della Borsa di Mosca, con prezzi, cedole e piani di pagamento dall’ISS. Titoli federali tedeschi (Bund, Bobl, Schatz) con i prezzi della Bundesbank. Treasury USA (Notes e Bonds): per questi non esistono prezzi di mercato liberamente disponibili, quindi il prezzo di acquisto lo inserisci tu.',
          ],
        },
      ],
      faq: [
        {
          question: 'Che cos’è il rateo?',
          answer:
            'Il rateo di interessi è la parte della prossima cedola già maturata dall’ultimo pagamento. Chi compra la paga a chi vende in aggiunta al prezzo e poi incassa la cedola intera.',
        },
        {
          question: 'Come si calcola il rendimento a scadenza?',
          answer:
            'È il tasso al quale tutte le cedole future e il rimborso, attualizzati a oggi, sono pari al prezzo di acquisto pieno. Tiene conto sia delle cedole sia della differenza tra prezzo di acquisto e nominale. È una stima: presuppone che tu tenga l’obbligazione fino alla scadenza.',
        },
        {
          question: 'Che cos’è una scala di obbligazioni?',
          answer:
            'Un portafoglio in cui le obbligazioni scadono una dopo l’altra, per esempio ogni sei mesi per tre anni. Così si riduce il rischio di comprare tutto al massimo o al minimo dei tassi, e il denaro torna con regolarità.',
        },
        {
          question: 'Come faccio a sapere quando arriva una cedola?',
          answer: 'Aggiungi le obbligazioni a un portafoglio e apri il calendario dei pagamenti: lì vedi ogni pagamento per data e il totale del mese.',
        },
        {
          question: 'Il servizio è a pagamento?',
          answer: 'No, il sito è gratuito e funziona senza registrazione; i portafogli restano solo nel tuo browser.',
        },
      ],
    },
    options: {
      title: 'Calcolatore opzioni: catena, greche, strategie — TraderSuite',
      description:
        'Catene di opzioni MOEX e Cboe con il modello di Black: volatilità implicita, greche, pareggio, scenario «cosa succede se», size per rischio e strategie.',
      heading: 'Calcolatore di opzioni e costruttore di strategie',
      intro:
        'Apri la catena di opzioni del sottostante che ti interessa, scegli uno strike e guarda cosa dice il modello sull’opzione: volatilità implicita, greche, punto di pareggio e risultato se il prezzo si muove. Combina più opzioni in una strategia e guarda il suo profilo a scadenza.',
      blocks: [
        {
          heading: 'Catena di opzioni',
          paragraphs: [
            'Una tabella «call | strike | put» per la serie scelta: opzioni della Borsa di Mosca su futures e azioni e opzioni americane del Cboe sugli indici SPX e XSP, sui fondi SPY, QQQ, IWM, GLD e sulle grandi azioni. Lo strike centrale, il più vicino al prezzo del sottostante, è evidenziato. Per le opzioni MOEX le celle mostrano il margine del compratore, per il Cboe il premio dalle quotazioni con un ritardo di circa 15 minuti.',
          ],
        },
        {
          heading: 'Scheda dell’opzione: volatilità e greche',
          paragraphs: [
            'Dal prezzo del sottostante e dal premio il modello di Black calcola volatilità implicita, delta, theta (la perdita di valore al giorno), vega e punto di pareggio. Lo scenario «Cosa succede se» mostra il risultato se il prezzo del sottostante cambia dopo il numero di giorni che scegli.',
            'Sono stime del modello, non una garanzia: il prezzo reale di un’opzione dipende dal mercato. Le opzioni americane il modello le valuta solo in modo approssimato.',
          ],
        },
        {
          heading: 'Quante opzioni comprare',
          paragraphs: [
            'Il dimensionamento funziona come per i futures: inserisci deposito e rischio. In acquisto è a rischio l’intero premio più le commissioni; in vendita la perdita fino allo stop sul premio, e serve il margine del venditore. Il calcolatore mostra il numero di contratti, il rischio in denaro e il margine.',
          ],
        },
        {
          heading: 'Strategie in opzioni',
          paragraphs: [
            'Costruisci una strategia con le gambe, acquisti e vendite di call, put e del sottostante stesso, oppure parti da un modello: Bull spread, Straddle, Strangle, Iron condor, Covered call. Il grafico del payoff a scadenza mostra i punti di pareggio, il profitto massimo e la perdita massima, e lo scenario «Cosa succede se» il risultato prima della scadenza.',
          ],
        },
      ],
      faq: [
        {
          question: 'Che cosa sono le greche di un’opzione?',
          answer:
            'Indicatori di quanto è sensibile il prezzo dell’opzione. Il delta indica di quanto cambia il prezzo dell’opzione quando il sottostante si muove di un punto. Il theta, quanto perde l’opzione al giorno a parità di altre condizioni. Il vega, come reagisce il prezzo a una variazione della volatilità di un punto percentuale.',
        },
        {
          question: 'In cosa le opzioni MOEX differiscono da quelle americane?',
          answer:
            'La maggior parte delle opzioni MOEX è marginata: il premio non viene addebitato subito e il compratore versa un margine. Le opzioni del Cboe sono a premio: il premio si paga all’acquisto, e si possono esercitare prima della scadenza (stile americano).',
        },
        {
          question: 'Che cos’è la volatilità implicita?',
          answer:
            'La volatilità che il mercato «incorpora» nel prezzo: la si ricava in modo che il modello restituisca il premio attuale. Più è alta, più le opzioni costano.',
        },
        {
          question: 'Da dove arrivano i dati?',
          answer:
            'Le opzioni MOEX dall’ISS della Borsa di Mosca, le opzioni americane dalle quotazioni gratuite del Cboe con un ritardo di circa 15 minuti.',
        },
        {
          question: 'È gratis?',
          answer: 'Sì, il sito è gratuito e non richiede registrazione. Le strategie vengono salvate solo nel tuo browser.',
        },
      ],
    },
  },
}
