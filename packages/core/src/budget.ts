import { clampPositif, round, somme, type Cents } from './money.ts';
import { comparerPeriodes, jourSemaine, type DateISO, type Periode } from './periode.ts';
import {
  ajouterJours,
  bornesCycle,
  cycleDe,
  dansBornes,
  joursRestantsCycle,
  joursRestantsSemaineCycle,
  type BornesCycle,
} from './cycle.ts';
import { actifSansDate, nombreCharge, nombreRevenu } from './occurrences.ts';
import { repartitionRevenus, type RepartitionRevenus } from './revenus.ts';
import type {
  Categorie,
  ChargeRecurrente,
  Configuration,
  RevenuRecurrent,
  Transaction,
} from './types.ts';

/* ------------------------------------------------------------------ */
/* Revenus et charges prévus                                           */
/* ------------------------------------------------------------------ */

/** Revenus attendus dans le cycle, à leurs dates réelles. */
export function revenusPrevus(config: Configuration, p: Periode): Cents {
  return somme(config.revenus.map((r) => r.montant * nombreRevenu(r, config, p)));
}

/**
 * Charges fixes qui tombent RÉELLEMENT dans le cycle. Un prélèvement proche
 * de la date de paie peut y tomber deux fois, ou pas du tout.
 */
export function chargesFixesPrevues(config: Configuration, p: Periode): Cents {
  return somme(config.charges.map((c) => c.montant * nombreCharge(c, config, p)));
}

/**
 * Revenus et charges d'un mois TYPE, chaque élément compté une fois. Sert de
 * base au fonds d'urgence, dont la cible ne doit pas varier au gré des
 * prélèvements qui tombent juste avant ou juste après la paie.
 */
export function revenusMensuels(config: Configuration, p: Periode): Cents {
  return somme(config.revenus.filter((r) => actifSansDate(r, p)).map((r) => r.montant));
}

export function chargesFixesMensuelles(config: Configuration, p: Periode): Cents {
  return somme(config.charges.filter((c) => actifSansDate(c, p)).map((c) => c.montant));
}

export function dotationsProvisions(config: Configuration): Cents {
  return somme(config.provisions.map((pr) => pr.dotationMensuelle));
}

export function budgetVariableTotal(config: Configuration): Cents {
  return somme(config.budgetVariable.map((l) => l.montantPrevu));
}

/**
 * Objectif d'épargne THÉORIQUE de la période. Constant : il n'est jamais
 * rabaissé automatiquement au niveau de la capacité réelle.
 */
export function objectifEpargne(config: Configuration): Cents {
  return config.reglageEpargne.objectif;
}

export interface SituationEpargne {
  /** Ce que l'on vise : 200 €. Constant. */
  objectifEpargne: Cents;
  /** Ce que la STRUCTURE du budget dégage. N'est pas une autorisation de virement. */
  capaciteEpargneBudgetaire: Cents;
  /** Négatif quand l'objectif n'est pas atteignable (ex. −189,21 €). */
  ecartObjectif: Cents;
  atteignable: boolean;
  /** Plafond saisi manuellement par l'utilisateur, s'il y en a un. */
  plafondManuel: Cents | null;
  /**
   * Versement que le budget autorise, hors considération de trésorerie.
   * Ne jamais présenter ce montant comme virable : voir `situationVirement`.
   */
  versementBudgetaire: Cents;
}

/**
 * Sépare explicitement l'objectif, la capacité et l'écart.
 * L'application doit annoncer « objectif 200 € non atteignable, il manque
 * 189,21 € » plutôt que de transformer silencieusement l'objectif en 10 €.
 */
export function situationEpargne(config: Configuration, p: Periode): SituationEpargne {
  const objectif = objectifEpargne(config);
  const capacite = capaciteEpargne(config, p);

  const plafond =
    config.reglageEpargne.plafondsManuels.find(
      (e) => comparerPeriodes(p, e.debut) >= 0 && comparerPeriodes(p, e.fin) <= 0,
    )?.montant ?? null;

  let versement = Math.min(objectif, Math.max(0, capacite));
  if (plafond !== null) versement = Math.min(versement, plafond);

  return {
    objectifEpargne: objectif,
    capaciteEpargneBudgetaire: capacite,
    ecartObjectif: capacite - objectif,
    atteignable: capacite >= objectif,
    plafondManuel: plafond,
    versementBudgetaire: versement,
  };
}

/**
 * Capacité d'épargne théorique du mois :
 * ce qui reste une fois les charges fixes, les provisions
 * et l'intégralité des enveloppes variables financées.
 */
export function capaciteEpargne(config: Configuration, p: Periode): Cents {
  return (
    revenusPrevus(config, p) -
    chargesFixesPrevues(config, p) -
    dotationsProvisions(config) -
    budgetVariableTotal(config)
  );
}

/* ------------------------------------------------------------------ */
/* Réalisé (à partir des transactions)                                 */
/* ------------------------------------------------------------------ */

export interface Realise {
  revenus: Cents;
  remboursements: Cents;
  capitalEmprunte: Cents;
  chargesFixes: Cents;
  depensesVariables: Cents;
  provisions: Cents;
  epargneNette: Cents;
  /** Détail des dépenses variables par catégorie. */
  parCategorie: Map<string, Cents>;
}

const natureDe = (categories: Categorie[], id: string | null) =>
  categories.find((c) => c.id === id)?.nature ?? null;

/**
 * Agrège les transactions d'un cycle, selon leur date réelle.
 * Les transactions `pending` sont incluses par défaut : mieux vaut afficher
 * un reste à dépenser pessimiste qu'un reste optimiste.
 */
export function calculerRealise(
  config: Configuration,
  transactions: Transaction[],
  p: Periode,
  options: { inclurePending?: boolean } = {},
): Realise {
  const inclurePending = options.inclurePending ?? true;
  const bornes = bornesCycle(p, config.reglageCycle);
  const lignes = transactions.filter(
    (t) => dansBornes(t.date, bornes) && (inclurePending || t.statut === 'validated'),
  );

  const realise: Realise = {
    revenus: 0,
    remboursements: 0,
    capitalEmprunte: 0,
    chargesFixes: 0,
    depensesVariables: 0,
    provisions: 0,
    epargneNette: 0,
    parCategorie: new Map(),
  };

  for (const t of lignes) {
    const nature = natureDe(config.categories, t.categorieId);

    switch (t.type) {
      case 'capital_emprunte':
        realise.capitalEmprunte += t.montant;
        break;

      case 'revenu':
        realise.revenus += t.montant;
        break;

      case 'epargne':
        realise.epargneNette += t.montant;
        break;

      case 'reprise_epargne':
        realise.epargneNette -= t.montant;
        break;

      case 'depense':
      case 'facture':
        if (nature === 'fixe') {
          realise.chargesFixes += t.montant;
        } else if (nature === 'provision') {
          realise.provisions += t.montant;
        } else {
          realise.depensesVariables += t.montant;
          const cle = t.categorieId ?? 'non_categorise';
          realise.parCategorie.set(cle, (realise.parCategorie.get(cle) ?? 0) + t.montant);
        }
        break;

      case 'remboursement':
        // Un remboursement est un crédit bancaire, jamais un revenu ordinaire.
        realise.remboursements += t.montant;
        // Seule une catégorie variable connue peut recréditer son enveloppe.
        if (nature === 'variable' && t.categorieId !== null) {
          realise.depensesVariables -= t.montant;
          const cle = t.categorieId;
          realise.parCategorie.set(cle, (realise.parCategorie.get(cle) ?? 0) - t.montant);
        }
        break;

      case 'transfert':
        // Un virement vers le compte de provisions est une dotation réelle.
        if (nature === 'provision') realise.provisions += t.montant;
        // Un virement vers un compte d'épargne est un versement.
        else if (nature === 'epargne') realise.epargneNette += t.montant;
        break;
    }
  }

  return realise;
}

/* ------------------------------------------------------------------ */
/* Synthèse du cycle                                                   */
/* ------------------------------------------------------------------ */

export interface LigneCategorie {
  categorieId: string;
  nom: string;
  prevu: Cents;
  depense: Cents;
  restant: Cents;
  pourcentage: number; // 0 -> 1+, non borné pour visualiser les dépassements
}

export interface SyntheseMensuelle {
  periode: Periode;
  /** Dates réelles couvertes, bornes incluses. */
  bornes: BornesCycle;
  revenusPrevus: Cents;
  revenusRealises: Cents;
  remboursements: Cents;
  capitalEmprunte: Cents;
  chargesFixes: Cents;
  provisions: Cents;
  budgetVariable: Cents;
  depensesVariables: Cents;
  /** L'information n°1 de l'écran d'accueil. */
  resteADepenser: Cents;
  /** Objectif théorique, capacité réelle et écart — jamais confondus. */
  epargne: SituationEpargne;
  epargneRealisee: Cents;
  /** Progression par rapport à l'OBJECTIF théorique (0 -> 1). */
  progressionEpargne: number;
  categories: LigneCategorie[];
  /** Répartition des revenus par source, pour l'affichage en anneau. */
  revenus: RepartitionRevenus;
}

export function synthetiserMois(
  config: Configuration,
  transactions: Transaction[],
  p: Periode,
): SyntheseMensuelle {
  const realise = calculerRealise(config, transactions, p);
  const budgetVar = budgetVariableTotal(config);
  const epargne = situationEpargne(config, p);

  const categories: LigneCategorie[] = config.budgetVariable.map((ligne) => {
    const depense = realise.parCategorie.get(ligne.categorieId) ?? 0;
    const nom =
      config.categories.find((c) => c.id === ligne.categorieId)?.nom ?? ligne.categorieId;
    return {
      categorieId: ligne.categorieId,
      nom,
      prevu: ligne.montantPrevu,
      depense,
      restant: ligne.montantPrevu - depense,
      pourcentage: ligne.montantPrevu > 0 ? depense / ligne.montantPrevu : 0,
    };
  });

  return {
    periode: p,
    bornes: bornesCycle(p, config.reglageCycle),
    revenusPrevus: revenusPrevus(config, p),
    revenusRealises: realise.revenus,
    remboursements: realise.remboursements,
    capitalEmprunte: realise.capitalEmprunte,
    chargesFixes: chargesFixesPrevues(config, p),
    provisions: dotationsProvisions(config),
    budgetVariable: budgetVar,
    depensesVariables: realise.depensesVariables,
    resteADepenser: budgetVar - realise.depensesVariables,
    epargne,
    epargneRealisee: realise.epargneNette,
    progressionEpargne:
      epargne.objectifEpargne > 0 ? realise.epargneNette / epargne.objectifEpargne : 1,
    categories,
    revenus: repartitionRevenus(config, transactions, p),
  };
}

/* ------------------------------------------------------------------ */
/* Calendrier du mois                                                  */
/* ------------------------------------------------------------------ */

export interface JourDepenses {
  date: DateISO;
  /** Dépenses variables nettes du jour, exactement comme `calculerRealise`. */
  depensesVariables: Cents;
  /** Catégories touchées ce jour-là, la plus forte d'abord. */
  categories: { categorieId: string; montant: Cents }[];
}

/**
 * Dépenses variables jour par jour, pour un calendrier du mois.
 *
 * Aucune règle nouvelle : chaque jour passe par `calculerRealise`, donc la
 * somme des jours égale toujours `synthetiserMois(...).depensesVariables`.
 * Seuls les jours ayant au moins une opération variable sont renvoyés.
 */
export function depensesVariablesParJour(
  config: Configuration,
  transactions: Transaction[],
  p: Periode,
): JourDepenses[] {
  const bornes = bornesCycle(p, config.reglageCycle);
  const parDate = new Map<DateISO, Transaction[]>();
  for (const t of transactions) {
    if (!dansBornes(t.date, bornes)) continue;
    const liste = parDate.get(t.date) ?? [];
    liste.push(t);
    parDate.set(t.date, liste);
  }

  const jours: JourDepenses[] = [];
  for (const [date, lignes] of parDate) {
    const realise = calculerRealise(config, lignes, p);
    if (realise.parCategorie.size === 0) continue;
    jours.push({
      date,
      depensesVariables: realise.depensesVariables,
      categories: [...realise.parCategorie]
        .map(([categorieId, montant]) => ({ categorieId, montant }))
        .sort((a, b) => b.montant - a.montant),
    });
  }
  return jours.sort((a, b) => (a.date < b.date ? -1 : 1));
}

/* ------------------------------------------------------------------ */
/* Vue hebdomadaire                                                    */
/* ------------------------------------------------------------------ */

export interface SyntheseHebdo {
  /** Jours restants dans le CYCLE, aujourd’hui inclus. */
  joursRestantsMois: number;
  joursRestantsSemaine: number;
  allocationQuotidienne: Cents;
  /** Enveloppe disponible pour la fin de la semaine en cours. */
  disponibleCetteSemaine: Cents;
  depensesDepuisLundi: Cents;
  /** Reste réellement disponible d'ici dimanche (jamais négatif à l'affichage). */
  resteReelSemaine: Cents;
}

export function synthetiserSemaine(
  config: Configuration,
  transactions: Transaction[],
  aujourdhui: DateISO,
): SyntheseHebdo {
  const p = cycleDe(aujourdhui, config.reglageCycle);
  const mois = synthetiserMois(config, transactions, p);

  const jrCycle = joursRestantsCycle(aujourdhui, config.reglageCycle);
  const jrSemaine = joursRestantsSemaineCycle(aujourdhui, config.reglageCycle);

  const reste = mois.resteADepenser;
  const quotidien = jrCycle > 0 ? round(reste / jrCycle) : 0;
  const disponibleSemaine = jrCycle > 0 ? round((reste * jrSemaine) / jrCycle) : 0;

  // Dépenses variables depuis le lundi de la semaine en cours, sans remonter
  // avant la paie : une semaine à cheval sur deux cycles est coupée.
  const lundi = ajouterJours(aujourdhui, 1 - jourSemaine(aujourdhui));
  const dimanche = ajouterJours(lundi, 6);
  const semaine = {
    debut: lundi > mois.bornes.debut ? lundi : mois.bornes.debut,
    fin: dimanche < mois.bornes.fin ? dimanche : mois.bornes.fin,
  };
  const depensesSemaine = somme(
    transactions
      .filter((t) => {
        if (!dansBornes(t.date, semaine)) return false;
        if (t.type !== 'depense' && t.type !== 'facture') return false;
        const nature = config.categories.find((c) => c.id === t.categorieId)?.nature;
        return !nature || nature === 'variable';
      })
      .map((t) => t.montant),
  );

  return {
    joursRestantsMois: jrCycle,
    joursRestantsSemaine: jrSemaine,
    allocationQuotidienne: quotidien,
    disponibleCetteSemaine: disponibleSemaine,
    depensesDepuisLundi: depensesSemaine,
    resteReelSemaine: clampPositif(disponibleSemaine),
  };
}

export type { ChargeRecurrente, RevenuRecurrent };
