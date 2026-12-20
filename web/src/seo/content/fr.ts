import type { SeoContent } from './types.ts'

/** French: informal "tu". */
export const fr: SeoContent = {
  aboutHeading: 'Comment ça marche',
  faqHeading: 'Questions fréquentes',
  pages: {
    futures: {
      title: 'Taille de position et moyennage pour futures — TraderSuite',
      description:
        'Calculateur de taille de position gratuit, futures MOEX, CME, Eurex et SGX : nombre de contrats selon stop et risque en %, marge et frais compris, moyennage.',
      heading: 'Calculateur de taille de position et de moyennage pour les futures',
      intro:
        'Saisis ton dépôt, ton risque par trade, ton prix d’entrée et ton stop-loss : le calculateur t’indique combien de contrats prendre pour ne pas perdre plus que la part du compte choisie si le stop est touché. Le pas de cotation, la valeur du pas, la marge initiale et les frais de bourse sont repris automatiquement de la bourse.',
      blocks: [
        {
          heading: 'Calculer le nombre de contrats selon le risque',
          paragraphs: [
            'Décide d’abord combien tu es prêt à perdre si le trade ne fonctionne pas : ton dépôt multiplié par ton pourcentage de risque. Le calculateur calcule ensuite la perte par contrat : le nombre de pas entre l’entrée et le stop multiplié par la valeur du pas, plus les frais de bourse à l’entrée et à la sortie. Le nombre de contrats correspond au risque en argent divisé par la perte par contrat, arrondi à l’inférieur.',
            'Exemple : un dépôt de 20 000 USD avec un risque de 1 % représente 200 USD. Micro E-mini S&P 500 du CME (MES), entrée à 6000, stop à 5990 : 40 pas de 0,25 à 1,25 USD chacun font 50 USD, plus 0,35 USD de frais de bourse à l’entrée et 0,35 USD à la sortie, soit 50,70 USD par contrat. 200 ÷ 50,70 donne 3 contrats, et la perte au stop est de 152,10 USD, moins que prévu.',
            'Le calculateur vérifie aussi la marge : si la marge initiale de tous les contrats dépasse ton dépôt, il réduit le nombre de contrats et te prévient.',
          ],
        },
        {
          heading: 'La règle des 1–2 % de risque par trade',
          paragraphs: [
            'Les traders expérimentés risquent rarement plus de 1–2 % de leur capital sur un seul trade. Ainsi, même une série de cinq à dix pertes d’affilée laisse le compte presque intact, et la stratégie a le temps de se refaire. Le calculateur te permet de choisir 1, 2, 3 ou 5 % ou de saisir ton propre pourcentage.',
          ],
        },
        {
          heading: 'Calculateur de moyennage de position',
          paragraphs: [
            'Moyenner, c’est renforcer une position déjà ouverte. Toutes les parties de la position partagent un stop commun, et le budget de risque augmente à chaque renfort : dépôt × pourcentage de risque × nombre de positions, la nouvelle comprise. Le calculateur affiche combien de contrats tu peux ajouter, le nouveau prix moyen et la perte totale au stop.',
            'Si une partie ouverte plus tôt reste en gain à ce stop, elle libère du budget et tu peux en ajouter davantage. Si les positions ouvertes ont déjà consommé tout le budget, le calculateur te prévient qu’il ne reste rien pour renforcer.',
          ],
        },
        {
          heading: 'Quelles bourses et quels contrats',
          paragraphs: [
            'Les futures de la Bourse de Moscou (MOEX), comme le dollar/rouble (Si), l’indice RTS (RTS), le pétrole Brent (BR), l’or (GOLD), l’indice MOEX (MIX) et les autres, avec les paramètres de l’ISS de la MOEX : pas de cotation, valeur du pas, marge initiale et frais de bourse. Ainsi que les futures du CME, d’Eurex et de SGX, micro-contrats compris, avec les paramètres d’un catalogue de référence.',
            'Ajoute des contrats à tes favoris : quand un contrat arrive à échéance, le site passe tout seul au suivant. La date d’échéance s’affiche à l’heure de la bourse.',
          ],
        },
      ],
      faq: [
        {
          question: 'Qu’est-ce que la marge initiale d’un future ?',
          answer:
            'La marge initiale est le montant que la bourse bloque sur ton compte pour chaque contrat ouvert. Ce n’est ni le prix du contrat ni une perte : l’argent est libéré quand la position est clôturée. La marge limite le nombre de contrats que tu peux ouvrir avec ton dépôt.',
        },
        {
          question: 'Que sont le pas de cotation et la valeur du pas ?',
          answer:
            'Le pas de cotation (tick) est la plus petite variation de prix d’un contrat, par exemple 0,25 point sur le MES. La valeur du pas est le montant gagné ou perdu sur un contrat quand le prix bouge d’un pas. Grâce à eux, le calculateur convertit la distance jusqu’au stop en argent.',
        },
        {
          question: 'Les frais sont-ils pris en compte ?',
          answer:
            'Oui, les frais de bourse à l’entrée et à la sortie sont inclus dans la perte par contrat. La commission du courtier varie d’un courtier à l’autre et le calculateur ne la connaît pas : si elle pèse, prends un risque un peu plus faible.',
        },
        {
          question: 'Le calculateur fonctionne-t-il pour la vente à découvert ?',
          answer: 'Oui. Passe le type de trade sur « Vente » : le stop se place alors au-dessus du prix d’entrée, et le calcul reste le même.',
        },
        {
          question: 'Faut-il créer un compte ?',
          answer:
            'Non. Le site est gratuit, et tous les calculs, favoris et brouillons restent uniquement dans ton navigateur. Les mêmes calculateurs existent dans l’app TraderSuite pour iPhone, iPad et Android.',
        },
      ],
    },
    bonds: {
      title: 'Calcul obligataire : rendement, coupons, échelle — TraderSuite',
      description:
        'Portefeuille d’obligations MOEX, Bunds et Treasuries : calendrier des coupons, rendement à l’échéance, coupon couru, duration, stratégies échelle, bullet, barbell.',
      heading: 'Portefeuille obligataire et calculateur de rendement',
      intro:
        'Constitue un portefeuille avec les obligations que tu détiens ou que tu comptes acheter. Le site te montre combien d’argent tu vas recevoir et quand, coupons et remboursements mois par mois, ce que vaut le portefeuille et quel rendement il dégage.',
      blocks: [
        {
          heading: 'Calendrier des coupons et des remboursements',
          paragraphs: [
            'Le calendrier répartit les versements de tout le portefeuille par mois : coupons, amortissements et remboursement du nominal. Si un coupon variable n’est pas encore annoncé, le site l’estime à partir du dernier coupon connu et le marque du signe « ≈ ». Les versements qui tombent un week-end sont reportés au jour ouvré suivant.',
          ],
        },
        {
          heading: 'Rendement à l’échéance, coupon couru et duration',
          paragraphs: [
            'La fiche obligation affiche le prix en pourcentage du nominal, le coupon couru et le prix d’achat complet. À partir du prix, elle calcule le rendement à l’échéance, c’est-à-dire ce que rapporte l’obligation par an si tu la gardes jusqu’au bout, ainsi que le rendement courant. La duration indique à quel point le prix est sensible aux variations des taux.',
            'La fiche compare aussi l’obligation à un dépôt bancaire, impôts compris : tu vois si elle rapporte plus qu’un dépôt au taux choisi.',
          ],
        },
        {
          heading: 'Stratégies : échelle, bullet, barbell, revenu mensuel',
          paragraphs: [
            'L’échelle regroupe des obligations dont les échéances s’étalent à intervalles réguliers : ton argent revient par tranches et peut être replacé aux nouveaux taux. Le bullet concentre les échéances autour d’une date, pour un objectif précis. Le barbell combine obligations courtes et longues, sans rien au milieu. Le revenu mensuel est un ensemble d’obligations dont les coupons tombent chaque mois.',
            'Fixe un budget et une durée : le site choisit les obligations selon la stratégie et répartit le budget. Un portefeuille créé par une stratégie ne change que par cette stratégie.',
          ],
        },
        {
          heading: 'Quelles obligations',
          paragraphs: [
            'Les obligations d’État russes (OFZ), régionales, municipales et d’entreprise de la Bourse de Moscou, avec prix, coupons et échéanciers issus de l’ISS. Les obligations fédérales allemandes (Bund, Bobl, Schatz) avec les prix de la Bundesbank. Les Treasuries américains (Notes et Bonds) : aucun prix de marché n’est disponible librement pour eux, tu saisis donc toi-même le prix d’achat.',
          ],
        },
      ],
      faq: [
        {
          question: 'Qu’est-ce que le coupon couru ?',
          answer:
            'Le coupon couru est la part du prochain coupon déjà accumulée depuis le dernier versement. L’acheteur la paie au vendeur en plus du prix, puis touche le coupon entier.',
        },
        {
          question: 'Comment se calcule le rendement à l’échéance ?',
          answer:
            'C’est le taux auquel tous les coupons futurs et le remboursement, actualisés à aujourd’hui, égalent le prix d’achat complet. Il tient compte des coupons et de l’écart entre le prix d’achat et le nominal. C’est une estimation : elle suppose que tu gardes l’obligation jusqu’à l’échéance.',
        },
        {
          question: 'Qu’est-ce qu’une échelle d’obligations ?',
          answer:
            'Un portefeuille dont les obligations arrivent à échéance l’une après l’autre, par exemple tous les six mois sur trois ans. Cela réduit le risque de tout acheter au plus haut ou au plus bas des taux, et l’argent revient régulièrement.',
        },
        {
          question: 'Comment savoir quand un coupon sera versé ?',
          answer: 'Ajoute les obligations à un portefeuille et ouvre le calendrier des paiements : tu y vois chaque versement par date et le total du mois.',
        },
        {
          question: 'Le service est-il payant ?',
          answer: 'Non, le site est gratuit et fonctionne sans inscription ; les portefeuilles restent uniquement dans ton navigateur.',
        },
      ],
    },
    options: {
      title: 'Calculateur d’options : chaîne, grecques, stratégies — TraderSuite',
      description:
        'Chaînes d’options MOEX et Cboe, modèle de Black : volatilité implicite, grecques, point mort, scénario « et si », taille selon le risque, profils de stratégies.',
      heading: 'Calculateur d’options et constructeur de stratégies',
      intro:
        'Ouvre la chaîne d’options du sous-jacent qui t’intéresse, choisis un strike et regarde ce que le modèle dit de l’option : volatilité implicite, grecques, point mort et résultat si le prix bouge. Assemble plusieurs options en une stratégie et vois son profil à l’échéance.',
      blocks: [
        {
          heading: 'Chaîne d’options',
          paragraphs: [
            'Un tableau « calls | strike | puts » pour la série choisie : options de la Bourse de Moscou sur futures et actions, et options américaines du Cboe sur les indices SPX et XSP, les fonds SPY, QQQ, IWM, GLD et les grandes actions. Le strike central, le plus proche du prix du sous-jacent, est mis en évidence. Pour les options MOEX, les cellules affichent la marge acheteur ; pour le Cboe, la prime issue de cotations différées d’environ 15 minutes.',
          ],
        },
        {
          heading: 'Fiche option : volatilité et grecques',
          paragraphs: [
            'À partir du prix du sous-jacent et de la prime, le modèle de Black calcule la volatilité implicite, le delta, le thêta (la perte de valeur par jour), le véga et le point mort. Le scénario « Et si ? » montre le résultat si le prix du sous-jacent change au bout du nombre de jours choisi.',
            'Ce sont des estimations du modèle, pas une garantie : le prix réel d’une option dépend du marché. Le modèle n’évalue les options américaines que de façon approchée.',
          ],
        },
        {
          heading: 'Combien d’options acheter',
          paragraphs: [
            'La taille de position se calcule comme pour les futures : saisis ton dépôt et ton risque. À l’achat, toute la prime plus les frais est en risque ; à la vente, c’est la perte jusqu’au stop sur la prime, et la marge vendeur est exigée. Le calculateur affiche le nombre de contrats, le risque en argent et la marge.',
          ],
        },
        {
          heading: 'Stratégies d’options',
          paragraphs: [
            'Construis une stratégie à partir de jambes, achats et ventes de calls, de puts et du sous-jacent lui-même, ou pars d’un modèle : Spread haussier, Straddle, Strangle, Iron Condor, Call couvert. Le graphique de payoff à l’échéance montre les points morts, le gain maximal et la perte maximale, et le scénario « Et si ? » le résultat avant l’échéance.',
          ],
        },
      ],
      faq: [
        {
          question: 'Que sont les grecques d’une option ?',
          answer:
            'Des indicateurs de sensibilité du prix de l’option. Le delta indique de combien varie le prix de l’option quand le sous-jacent bouge d’un point. Le thêta, combien l’option perd par jour, toutes choses égales par ailleurs. Le véga, comment le prix réagit à une variation de la volatilité d’un point de pourcentage.',
        },
        {
          question: 'En quoi les options MOEX diffèrent-elles des options américaines ?',
          answer:
            'La plupart des options MOEX sont à appels de marge : la prime n’est pas débitée tout de suite, l’acheteur dépose une marge. Les options du Cboe sont à prime payée : la prime se règle à l’achat, et elles peuvent être exercées avant l’échéance (type américain).',
        },
        {
          question: 'Qu’est-ce que la volatilité implicite ?',
          answer:
            'La volatilité que le marché « intègre » dans le prix : on la choisit pour que le modèle retrouve la prime actuelle. Plus elle est élevée, plus les options sont chères.',
        },
        {
          question: 'D’où viennent les données ?',
          answer:
            'Les options MOEX viennent de l’ISS de la Bourse de Moscou, les options américaines des cotations gratuites du Cboe, différées d’environ 15 minutes.',
        },
        {
          question: 'C’est gratuit ?',
          answer: 'Oui, le site est gratuit et ne demande aucune inscription. Les stratégies sont enregistrées uniquement dans ton navigateur.',
        },
      ],
    },
  },
}
